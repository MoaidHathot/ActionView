using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace ActionView.Core.Services;

public sealed record DeliveryReceipt(Guid SubmissionId, string Status, string PayloadHash, string? EntryId = null,
    int? Revision = null, string? Reason = null, DateTimeOffset? Instance = null);

/// <summary>One immutable input per submission key, shared across CLI/server processes.</summary>
public static class SubmissionQueue
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private static string ReceiptPath(string root, Guid id) => Path.Combine(root, "receipts", $"{id:N}.json");
    internal static string Name(Guid id) => $"submission-{id:N}.json";
    internal static bool TryId(string file, out Guid id)
    {
        var stem = Path.GetFileNameWithoutExtension(file);
        id = default;
        return stem.StartsWith("submission-", StringComparison.Ordinal) && Guid.TryParseExact(stem[11..], "N", out id);
    }

    internal static T Locked<T>(string path, Func<T> operation)
    {
        var full = Path.GetFullPath(path);
        if (OperatingSystem.IsWindows()) full = full.ToUpperInvariant();
        using var mutex = new Mutex(false, "ActionView.Inbox." + Digest(full));
        try { mutex.WaitOne(); } catch (AbandonedMutexException) { }
        try { return operation(); } finally { mutex.ReleaseMutex(); }
    }

    internal static string Digest(string text) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(text)));
    internal static void AtomicWrite(string path, string text, bool overwrite)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var stage = Path.Combine(Path.GetDirectoryName(path)!, $".{Guid.NewGuid():N}.tmp");
        try { File.WriteAllText(stage, text); EntryStore.RetryFileTransition(path, () => File.Move(stage, path, overwrite)); }
        catch
        {
            try { File.Delete(stage); } catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
            throw;
        }
    }

    public static string Drop(string root, string raw)
    {
        var name = $"entry-{Guid.NewGuid():N}.json";
        AtomicWrite(Path.Combine(root, "inbox", name), raw, false);
        return name;
    }

    internal static void Save(string root, DeliveryReceipt receipt) =>
        AtomicWrite(ReceiptPath(root, receipt.SubmissionId), JsonSerializer.Serialize(receipt, Json), true);

    public static DeliveryReceipt? Get(string root, Guid id)
    {
        var current = Read(root, id);
        if (current?.Status != "committing") return current;
        var path = Path.Combine(root, "inbox", Name(id));
        if (File.Exists(path)) return current;
        // A storage error can quarantine the input after the head write but before
        // the final receipt. Never leave a producer waiting forever or replay blindly.
        return Locked(path, () =>
        {
            var actual = Read(root, id);
            if (actual?.Status != "committing") return actual;
            var interrupted = actual with { Status = "unknown", Reason = "Commit acknowledgement was interrupted. Check the entry before resubmitting." };
            Save(root, interrupted); return interrupted;
        });
    }

    private static DeliveryReceipt? Read(string root, Guid id)
    {
        try
        {
            using var stream = new FileStream(ReceiptPath(root, id), FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            return JsonSerializer.Deserialize<DeliveryReceipt>(stream, Json);
        }
        catch (FileNotFoundException) { return null; }
        catch (DirectoryNotFoundException) { return null; }
    }

    public static DeliveryReceipt Enqueue(string root, Guid id, string raw)
    {
        var path = Path.Combine(root, "inbox", Name(id));
        return Locked(path, () =>
        {
            var hash = Digest(raw);
            var receipt = Get(root, id);
            if (receipt is not null && receipt.PayloadHash != hash)
                throw new InvalidOperationException("This submission ID already identifies different input.");
            if (receipt is null) Save(root, receipt = new(id, "queued", hash));
            if (receipt.Status == "queued" && !File.Exists(path)) AtomicWrite(path, raw, false);
            return receipt;
        });
    }
}

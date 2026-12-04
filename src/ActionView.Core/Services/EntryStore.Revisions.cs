using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using ActionView.Core.Models;
using Microsoft.Extensions.Logging;

namespace ActionView.Core.Services;

public sealed record EntryRevisionInfo(int Number, DateTimeOffset SavedAt);

public sealed partial class EntryStore
{
    public const int RetainedPreviousRevisions = 25;

    // The dashboard and stdio MCP server can be different processes sharing a data folder.
    // Serialize read-modify-replace per entry across both, and always edit the on-disk head.
    private T WithEntryLock<T>(string id, Func<T> operation)
    {
        var path = Path.GetFullPath(Path.Combine(ActiveDir, id + ".json"));
        if (OperatingSystem.IsWindows()) path = path.ToUpperInvariant();
        using var mutex = new Mutex(false, "ActionView.Entry." + Hash(path));
        try { mutex.WaitOne(); }
        catch (AbandonedMutexException) { /* Acquired; read the last atomically published file. */ }
        try { return operation(); }
        finally { mutex.ReleaseMutex(); }
    }

    public static bool IsValidId(string id) => !string.IsNullOrWhiteSpace(id) && id is not ("." or "..")
        && id.IndexOfAny(Path.GetInvalidFileNameChars()) < 0 && !id.Contains('/') && !id.Contains('\\');

    private static string Hash(string value) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value)));

    // A producer can reuse an archived ID for a new active entry. The original receipt time
    // distinguishes their histories; permanent deletion of one must not erase the other.
    private string RevisionDir(Entry entry) => Path.Combine(_dataDirectory, "revisions",
        Hash($"{entry.Id}\n{entry.ReceivedAt?.UtcTicks}"));

    private static DateTimeOffset RevisionTime(Entry entry) => entry.RevisedAt ?? entry.ReceivedAt ?? entry.CreatedAt;

    private Entry? ReadActive(string id) => ReadCanonicalActiveFile(Path.Combine(ActiveDir, id + ".json"));

    /// <summary>Active files are addressed by their filename. A sync conflict copy is not a second entry.</summary>
    public static Entry? ReadCanonicalActiveFile(string path)
    {
        var entry = ReadEntryFile(path);
        if (entry is not null && (!IsValidId(entry.Id) || !IdComparer.Equals(Path.GetFileNameWithoutExtension(path), entry.Id)))
            throw new JsonException("Active entry ID does not match its filename. Check for a sync conflict copy; the file was left untouched.");
        return entry;
    }

    private static Entry? ReadEntryFile(string path)
    {
        try
        {
            using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            return JsonSerializer.Deserialize<Entry>(stream, ReadOptions);
        }
        catch (FileNotFoundException) { return null; }
        catch (DirectoryNotFoundException) { return null; }
    }

    // On Windows a sync client or scanner can briefly deny rename/delete even after
    // the staged file has been flushed and closed. Retry just the filesystem operation
    // under the entry lock, never an action, a whole edit, or an entire batch.
    private static readonly int[] FileRetryDelaysMs = [50, 150, 350, 750];

    internal static void RetryFileTransition(string path, Action transition)
    {
        for (var attempt = 0; ; attempt++)
        {
            try { transition(); return; }
            catch (Exception ex) when (attempt < FileRetryDelaysMs.Length && OperatingSystem.IsWindows()
                && (ex is IOException or UnauthorizedAccessException) && (ex.HResult & 0xffff) is 5 or 32 or 33
                && !Directory.Exists(path))
            {
                Thread.Sleep(FileRetryDelaysMs[attempt]);
            }
        }
    }

    private void WriteEntryFile(string path, Entry entry, string? backup = null)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var temp = Path.Combine(Path.GetDirectoryName(path)!, $".{Guid.NewGuid():N}.tmp");
        try
        {
            File.WriteAllText(temp, JsonSerializer.Serialize(entry, WriteOptions));
            if (backup is null) RetryFileTransition(path, () => File.Move(temp, path, overwrite: true));
            else File.Replace(temp, path, backup); // create the before-image and replace the head together
        }
        catch
        {
            // A cleanup error must not hide the original commit failure.
            try { RetryFileTransition(temp, () => File.Delete(temp)); }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            { _logger.LogWarning(ex, "Could not remove staged entry file {TempFile}", temp); }
            throw;
        }
    }

    private Entry SaveEdition(Entry next, Entry? previous)
    {
        var path = Path.Combine(ActiveDir, next.Id + ".json");
        next.Revision = previous?.Revision ?? 1;
        next.RevisedAt = previous?.RevisedAt;
        if (previous is null) WriteEntryFile(path, next);
        else
        {
            if (JsonElement.DeepEquals(JsonSerializer.SerializeToElement(previous.ContentEdition(), WriteOptions),
                JsonSerializer.SerializeToElement(next.ContentEdition(), WriteOptions)))
            {
                _activeCache[next.Id] = previous;
                return previous;
            }
            var dir = Directory.CreateDirectory(RevisionDir(previous)).FullName;
            var backup = Path.Combine(dir, $"{previous.Revision}-{RevisionTime(previous).UtcTicks}.json");
            next.Revision = checked(previous.Revision + 1);
            next.RevisedAt = DateTimeOffset.UtcNow;
            WriteEntryFile(path, next, backup);
            // Pruning is housekeeping; don't report an already committed edit as failed.
            try
            {
                foreach (var old in RevisionFiles(next).Skip(RetainedPreviousRevisions)) File.Delete(old.Path);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            { _logger.LogWarning(ex, "Could not prune revisions for {Id}", next.Id); }
        }
        _activeCache[next.Id] = next;
        return next;
    }

    private IEnumerable<(EntryRevisionInfo Info, string Path)> RevisionFiles(Entry entry)
    {
        var dir = RevisionDir(entry);
        if (!Directory.Exists(dir)) return [];
        var revisions = new List<(EntryRevisionInfo Info, string Path)>();
        foreach (var file in Directory.EnumerateFiles(dir, "*.json"))
        {
            var parts = Path.GetFileNameWithoutExtension(file).Split('-');
            if (parts.Length == 2 && int.TryParse(parts[0], out var n) && n > 0 && n < entry.Revision
                && long.TryParse(parts[1], out var ticks) && ticks >= 0 && ticks <= DateTime.MaxValue.Ticks)
                revisions.Add((new(n, new DateTimeOffset(ticks, TimeSpan.Zero)), file));
        }
        return revisions.OrderByDescending(r => r.Info.Number);
    }

    public List<EntryRevisionInfo>? GetRevisions(string id, bool archived = false, DateTimeOffset? instance = null) => !IsValidId(id) ? null : WithEntryLock(id, () =>
    {
        var entry = archived ? ArchivedInstance(id,instance) : ReadActive(id);
        if (entry is null) return null;
        return RevisionFiles(entry).Select(r => r.Info).Prepend(new(entry.Revision, RevisionTime(entry))).ToList();
    });

    public Entry? GetRevision(string id, int number, bool archived = false, DateTimeOffset? instance = null) => !IsValidId(id) ? null : WithEntryLock(id, () =>
    {
        var entry = archived ? ArchivedInstance(id,instance) : ReadActive(id);
        if (entry is null || number <= 0 || number > entry.Revision) return null;
        if (number == entry.Revision) return entry;
        var path = RevisionFiles(entry).FirstOrDefault(r => r.Info.Number == number).Path;
        return path is null ? null : ReadEntryFile(path);
    });
}

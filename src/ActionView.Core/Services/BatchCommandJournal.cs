using System.Text.Json;

namespace ActionView.Core.Services;

public sealed record BatchCommandItem(string Id, string Status, string? Message = null, bool RetrySafe = false);
public sealed class BatchCommandReceipt
{
    public required Guid BatchId { get; init; }
    public required string Label { get; init; }
    public required string InputHash { get; init; }
    public required List<BatchCommandItem> Items { get; init; }
    public int Total => Items.Count;
    public int Succeeded => Items.Count(i => i.Status == "succeeded");
    public int Failed => Items.Count(i => i.Status == "failed");
}

/// <summary>Reserve once before any external effect. Repeating a batch key returns its receipt, never reruns it.</summary>
public sealed class BatchCommandJournal(string root)
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private string PathFor(Guid id) => Path.Combine(root, "history", "batches", id.ToString("N") + ".json");
    public BatchCommandReceipt? Get(Guid id)
    {
        try
        {
            using var f = new FileStream(PathFor(id), FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            return JsonSerializer.Deserialize<BatchCommandReceipt>(f, Json);
        }
        catch (FileNotFoundException) { return null; }
        catch (DirectoryNotFoundException) { return null; }
    }
    public void Save(BatchCommandReceipt receipt) => SubmissionQueue.AtomicWrite(PathFor(receipt.BatchId), JsonSerializer.Serialize(receipt, Json), true);
    public (BatchCommandReceipt Receipt, bool New) Begin(Guid id, List<string> ids, string label, Dictionary<string, string>? parameters)
    {
        if (ids.Count == 0 || ids.Any(i => !EntryStore.IsValidId(i)) || ids.Distinct(OperatingSystem.IsWindows() ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal).Count() != ids.Count)
            throw new WorkflowException("Select distinct, valid entry IDs.");
        var hash = SubmissionQueue.Digest(JsonSerializer.Serialize(new { ids, label, parameters = parameters?.OrderBy(p => p.Key, StringComparer.Ordinal) }));
        return SubmissionQueue.Locked(PathFor(id), () =>
        {
            if (Get(id) is { } prior) return prior.InputHash == hash ? (prior, false) : throw new WorkflowException("Batch ID already identifies a different selection.", 409);
            var receipt = new BatchCommandReceipt { BatchId = id, InputHash = hash, Label = label, Items = ids.Select(i => new BatchCommandItem(i, "pending")).ToList() };
            Save(receipt); return (receipt, true);
        });
    }
}

using ActionView.Core.Models;

namespace ActionView.Core.Services;

public sealed partial class EntryStore
{
    public Entry? SaveInteraction(string id, WorkInput request) => ChangeQueueState(id, entry =>
    {
        WorkflowEngine.Apply(entry, request); return true;
    });

    // Producer reports address a unique response, not merely an entry ID; an archived
    // instance can receive completion even if the producer reused the card ID since.
    private string WorkflowArchivePath(string id, DateTimeOffset? instance)
    {
        var key = OperatingSystem.IsWindows() ? id.ToUpperInvariant() : id;
        return Path.Combine(_dataDirectory, "workflow-history", Hash(key), $"{instance?.UtcTicks ?? 0}.json");
    }

    public Entry? ArchivedInstance(string id, DateTimeOffset? instance)
    {
        if (!IsValidId(id)) return null;
        var latest = GetArchivedEntry(id);
        return instance is null || latest?.ReceivedAt == instance ? latest : ReadEntryFile(WorkflowArchivePath(id, instance));
    }

    public Entry? ReportResponse(string id, Guid responseId, WorkReport report, DateTimeOffset? instance = null) => !IsValidId(id) ? null : WithEntryLock(id, () =>
    {
        var active = ReadActive(id);
        bool matches(Entry? e) => (instance is null || e?.ReceivedAt == instance) && e?.Workflow?.Responses.Any(r => r.Id == responseId) == true;
        var latest = matches(active) ? null : GetArchivedEntry(id);
        var e = matches(active) ? active : matches(latest) ? latest : instance.HasValue ? ReadEntryFile(WorkflowArchivePath(id, instance)) : null;
        if (!matches(e)) return null;
        if (WorkflowEngine.Report(e!, responseId, report))
        {
            WriteEntryFile(e == active || e == latest ? Path.Combine(e == active ? ActiveDir : ArchiveDir, id + ".json") : WorkflowArchivePath(id, instance), e!);
            if (e == active) _activeCache[id] = e!;
        }
        return e;
    });
    public WorkflowState? ReadWorkflow(string id, bool archived = false, DateTimeOffset? instance = null)
    {
        if (!IsValidId(id)) return null;
        var e = archived ? ArchivedInstance(id, instance) : ReadActive(id);
        if (instance.HasValue && e?.ReceivedAt != instance) e = ArchivedInstance(id, instance);
        return e?.WithCurrentSummary().Workflow;
    }
}

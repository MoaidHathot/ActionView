using System.Collections.Concurrent;
using System.Text.Json;
using System.Text.Json.Serialization;
using ActionView.Core.Models;
using Microsoft.Extensions.Logging;

namespace ActionView.Core.Services;

/// <summary>
/// Manages reading, writing, and moving Entry JSON files across
/// the inbox/active/archive/errors directory structure.
/// </summary>
public sealed partial class EntryStore : IDisposable
{
    private readonly string _dataDirectory;
    private readonly ILogger<EntryStore> _logger;
    private readonly EntryNormalizer? _normalizer;
    private readonly EntryValidator? _validator;
    private readonly bool _strictIngest;
    private static readonly StringComparer IdComparer = OperatingSystem.IsWindows() ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal;
    private readonly ConcurrentDictionary<string, Entry> _activeCache = new(IdComparer);
    private FileSystemWatcher? _activeWatcher;

    /// <summary>Raised when entries are removed from active by an external process.</summary>
    public event Action<List<string>>? EntriesExternallyDeleted;

    /// <summary>Raised when entries are added to active by an external process.</summary>
    public event Action<List<Entry>>? EntriesExternallyAdded;

    public event Action<Entry>? EntryExternallyUpdated;

    private static readonly JsonSerializerOptions ReadOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        ReadCommentHandling = JsonCommentHandling.Skip,
        AllowTrailingCommas = true,
        Converters = { new JsonStringEnumConverter(JsonNamingPolicy.CamelCase) }
    };

    private static readonly JsonSerializerOptions WriteOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        WriteIndented = true,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        Converters = { new JsonStringEnumConverter(JsonNamingPolicy.CamelCase) }
    };

    private string InboxDir => Path.Combine(_dataDirectory, "inbox");
    private string ActiveDir => Path.Combine(_dataDirectory, "active");
    private string ArchiveDir => Path.Combine(_dataDirectory, "archive");
    private string ErrorsDir => Path.Combine(_dataDirectory, "errors");

    public EntryStore(
        string dataDirectory,
        ILogger<EntryStore> logger,
        EntryNormalizer? normalizer = null,
        EntryValidator? validator = null,
        bool strictIngest = false,
        bool loadActiveCache = true)
    {
        _dataDirectory = dataDirectory;
        _logger = logger;
        _normalizer = normalizer;
        _validator = validator;
        _strictIngest = strictIngest;
        if (loadActiveCache) LoadActiveEntries();
    }

    /// <summary>
    /// Starts a FileSystemWatcher on the active directory to detect
    /// external changes (e.g. CLI deletes/dismisses).
    /// </summary>
    public void StartWatchingActive()
    {
        Directory.CreateDirectory(ActiveDir);

        _activeWatcher = new FileSystemWatcher(ActiveDir, "*.json")
        {
            NotifyFilter = NotifyFilters.FileName | NotifyFilters.LastWrite
        };

        _activeWatcher.Deleted += OnActiveFileChanged;
        _activeWatcher.Created += OnActiveFileChanged;
        _activeWatcher.Changed += OnActiveFileChanged;
        _activeWatcher.Renamed += OnActiveFileRenamed;
        _activeWatcher.Error += (_, e) =>
            _logger.LogError(e.GetException(), "Active directory watcher error");

        _activeWatcher.EnableRaisingEvents = true;
        _logger.LogInformation("Watching active directory for external changes: {Path}", ActiveDir);
    }

    private void OnActiveFileRenamed(object sender, RenamedEventArgs e)
    {
        RefreshWatchedFile(e.OldName);
        RefreshWatchedFile(e.Name);
    }

    private void OnActiveFileChanged(object sender, FileSystemEventArgs e) => RefreshWatchedFile(e.Name);

    private void RefreshWatchedFile(string? name)
    {
        if (name is null || !name.EndsWith(".json", StringComparison.OrdinalIgnoreCase)) return;
        var id = Path.GetFileNameWithoutExtension(name);
        if (!IsValidId(id)) return;
        try
        {
            WithEntryLock(id, () =>
            {
                var entry = ReadActive(id);
                if (entry is null)
                {
                    if (_activeCache.TryRemove(id, out var removed)) EntriesExternallyDeleted?.Invoke([removed.Id]);
                }
                else if (_activeCache.TryAdd(id, entry)) EntriesExternallyAdded?.Invoke([entry]);
                else if (_activeCache.TryGetValue(id, out var cached) &&
                    (entry.Revision != cached.Revision || entry.Workflow?.Sequence != cached.Workflow?.Sequence || entry.ReceivedAt != cached.ReceivedAt ||
                     entry.Status != cached.Status || entry.Pinned != cached.Pinned))
                {
                    _activeCache[id] = entry;
                    EntryExternallyUpdated?.Invoke(entry);
                }
                return true;
            });
        }
        catch (Exception ex) when (ex is IOException or JsonException or UnauthorizedAccessException)
        { _logger.LogDebug(ex, "Could not refresh {File}; waiting for the next file event", name); }
    }

    /// <summary>
    /// Loads all active entries from disk into the in-memory cache.
    /// Called on startup and after inbox processing.
    /// </summary>
    private void LoadActiveEntries()
    {
        _activeCache.Clear();

        if (!Directory.Exists(ActiveDir)) return;

        foreach (var file in Directory.EnumerateFiles(ActiveDir, "*.json"))
        {
            try
            {
                var entry = ReadCanonicalActiveFile(file);
                if (entry is not null)
                {
                    _activeCache[entry.Id] = entry;
                }
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Failed to load active entry from {File}", file);
            }
        }

        _logger.LogInformation("Loaded {Count} active entries", _activeCache.Count);
    }

    /// <summary>
    /// Processes all files in the inbox: validates, assigns metadata, moves to active.
    /// Returns the list of newly activated entries.
    /// </summary>
    public List<Entry> ProcessInbox()
    {
        var newEntries = new List<Entry>();

        if (!Directory.Exists(InboxDir)) return newEntries;

        foreach (var file in Directory.EnumerateFiles(InboxDir, "*.json"))
        {
            try
            {
                var entry = PickupInboxFile(file);
                if (entry is not null)
                {
                    newEntries.Add(entry);
                }
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Error processing inbox file {File}", file);
                MoveToErrors(file, ex.Message);
            }
        }

        return newEntries;
    }

    /// <summary>
    /// Picks up a single inbox file: validates, enriches, and moves to active.
    /// </summary>
    public Entry? PickupInboxFile(string filePath)
        => SubmissionQueue.Locked(filePath, () => PickupLocked(filePath));

    private Entry? PickupLocked(string filePath)
    {
        if (!File.Exists(filePath)) return null;
        var json = File.ReadAllText(filePath);
        var receipt = SubmissionQueue.TryId(filePath, out var key) ? SubmissionQueue.Get(_dataDirectory, key) : null;
        if (receipt is { Status: not "queued" })
        {
            if (receipt.Status == "committing") SubmissionQueue.Save(_dataDirectory, receipt with
                { Status = "unknown", Reason = "Delivery was interrupted at commit. Reconcile the entry before resubmitting." });
            if (receipt.Status == "accepted") File.Delete(filePath);
            return null;
        }

        Entry? Reject(string reason)
        {
            if (receipt is not null) SubmissionQueue.Save(_dataDirectory, receipt with { Status = "rejected", Reason = reason });
            MoveToErrors(filePath, reason);
            return null;
        }
        if (receipt is not null && SubmissionQueue.Digest(json) != receipt.PayloadHash) return Reject("Submission payload changed in transit.");

        Entry? entry;
        try
        {
            entry = JsonSerializer.Deserialize<Entry>(json, ReadOptions);
        }
        catch (JsonException ex)
        {
            return Reject(DescribeFailure(json, ex));
        }

        if (entry is null)
        {
            return Reject("Failed to deserialize entry JSON");
        }

        // Validate required fields
        if (string.IsNullOrWhiteSpace(entry.Type) ||
            string.IsNullOrWhiteSpace(entry.Source) ||
            string.IsNullOrWhiteSpace(entry.Title))
        {
            return Reject("Missing required fields: type, source, or title");
        }

        // Validate schema version
        if (entry.SchemaVersion != "1")
        {
            return Reject($"Unsupported schema version: {entry.SchemaVersion}. Expected: 1");
        }

        // Opt-in strict validation (global default or per-type template). Non-strict ingest
        // keeps today's behavior; strict rejects imperfect entries with a precise reason
        // instead of shipping them with only a logged warning.
        if (ShouldStrictlyValidate(entry.Type))
        {
            var validation = _validator!.Validate(json, new EntryValidationOptions { Strict = true });
            if (!validation.Ok)
            {
                return Reject(EntryValidator.FormatDiagnostics(validation));
            }
        }

        if (WorkflowEngine.Check(entry) is { } definitionError) return Reject(definitionError);
        if (receipt is not null) SubmissionQueue.Save(_dataDirectory, receipt with { Status = "committing", EntryId = entry.Id });
        Entry? saved;
        try { saved = Publish(entry); }
        catch (Exception ex) when (receipt is not null && ex is IOException or UnauthorizedAccessException)
        {
            SubmissionQueue.Save(_dataDirectory, receipt with { Status = "unknown", EntryId = entry.Id,
                Reason = "Storage error during commit. Check the entry before retrying." });
            throw;
        }
        if (saved is null)
        {
            return Reject("Invalid entry ID or workflow definition");
        }
        if (receipt is not null) SubmissionQueue.Save(_dataDirectory, receipt with { Status = "accepted", EntryId = saved.Id, Revision = saved.Revision, Instance = saved.ReceivedAt });
        File.Delete(filePath);
        return saved;
    }

    /// <summary>
    /// Ingests an entry directly (from webhook/API), without going through inbox files.
    /// Validates, enriches, normalizes, and persists.
    /// </summary>
    public Entry? IngestEntry(Entry entry)
    {
        // Validate required fields
        if (string.IsNullOrWhiteSpace(entry.Type) ||
            string.IsNullOrWhiteSpace(entry.Source) ||
            string.IsNullOrWhiteSpace(entry.Title))
        {
            return null;
        }

        // Validate schema version
        if (!string.IsNullOrWhiteSpace(entry.SchemaVersion) && entry.SchemaVersion != "1")
        {
            return null;
        }

        entry.SchemaVersion = "1";

        // Opt-in strict validation (global default or per-type template). Surfaces that
        // want to return the structured report (MCP/REST) validate the raw JSON first;
        // this is the backstop for direct/object callers and the file-drop path.
        if (ShouldStrictlyValidate(entry.Type))
        {
            var json = JsonSerializer.Serialize(entry, WriteOptions);
            var validation = _validator!.Validate(json, new EntryValidationOptions { Strict = true });
            if (!validation.Ok)
            {
                _logger.LogWarning("Rejected strict ingest for '{Title}': {Reason}",
                    entry.Title, EntryValidator.FormatDiagnostics(validation));
                return null;
            }
        }

        return Publish(entry);
    }

    private Entry? Publish(Entry entry)
    {
        if (string.IsNullOrWhiteSpace(entry.Id))
            entry.Id = Guid.NewGuid().ToString("N");
        if (!IsValidId(entry.Id)) return null;
        if (WorkflowEngine.Check(entry) is not null) return null;
        _normalizer?.Normalize(entry);
        return WithEntryLock(entry.Id, () =>
        {
            var previous = ReadActive(entry.Id);
            if (previous is not null)
            {
                entry.Id = previous.Id; // preserve canonical casing on case-insensitive file systems
                entry.CreatedAt = previous.CreatedAt;
                entry.Pinned = previous.Pinned; // a producer refresh should not undo the reviewer's pin
            }
            entry.Status = previous?.Status ?? EntryStatus.Pending;
            entry.ViewedAt = previous?.ViewedAt;
            entry.ReceivedAt = previous is null ? DateTimeOffset.UtcNow : previous.ReceivedAt;
            entry.Outcome = null;
            WorkflowEngine.Reconcile(entry, previous);
            var saved = SaveEdition(entry, previous);
            saved.RefreshedExisting = previous is not null;
            return saved;
        });
    }

    /// <summary>
    /// Updates a mutable entry in place. Only active entries can be updated.
    /// </summary>
    public Entry? UpdateEntry(string id, Action<Entry> applyUpdates, bool producerUpdate = false)
    {
        if (!IsValidId(id)) return null;
        return WithEntryLock(id, () =>
        {
            var previous = ReadActive(id);
            if (previous is null) return null;
            // Work on a private copy: a failed callback/write must not leak a partial edit to readers.
            var next = JsonSerializer.Deserialize<Entry>(JsonSerializer.SerializeToElement(previous, WriteOptions), ReadOptions)!;
            applyUpdates(next);
            if (producerUpdate)
            {
                if (WorkflowEngine.Check(next) is { } reason) throw new WorkflowException(reason);
                WorkflowEngine.Reconcile(next, previous);
            }
            return SaveEdition(next, previous);
        });
    }

    /// <summary>
    /// Moves an archived entry back to active (for undo/rollback).
    /// </summary>
    public Entry? UnarchiveEntry(string id)
        => IsValidId(id) ? WithEntryLock(id, () => UnarchiveCore(id)) : null;

    private Entry? UnarchiveCore(string id)
    {
        if (File.Exists(Path.Combine(ActiveDir, id + ".json"))) return null;
        var archivePath = Path.Combine(ArchiveDir, $"{id}.json");
        if (!File.Exists(archivePath)) return null;

        try
        {
            var json = File.ReadAllText(archivePath);
            var entry = JsonSerializer.Deserialize<Entry>(json, ReadOptions);
            if (entry is null) return null;

            // Reset status
            entry.Status = EntryStatus.Viewed;
            entry.Outcome = null;

            // Write to active
            var activePath = Path.Combine(ActiveDir, $"{entry.Id}.json");
            WriteEntryFile(activePath, entry);

            // Remove from archive
            File.Delete(archivePath);

            // Cache it
            _activeCache[entry.Id] = entry;

            _logger.LogInformation("Unarchived entry {Id}: {Title}", id, entry.Title);
            return entry;
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to unarchive entry {Id}", id);
            return null;
        }
    }

    /// <summary>Toggle the pinned state of an entry.</summary>
    public Entry? TogglePin(string id)
    {
        return ChangeQueueState(id, entry => { entry.Pinned = !entry.Pinned; return true; });
    }

    /// <summary>Get all active (non-archived) entries in the canonical order.</summary>
    public IReadOnlyList<Entry> GetActiveEntries() => EntrySorting.Default(_activeCache.Values.Select(e=>e.WithCurrentSummary()));

    /// <summary>Get a single active entry by ID.</summary>
    public Entry? GetEntry(string id)
    {
        return _activeCache.TryGetValue(id, out var entry) ? entry.WithCurrentSummary() : null;
    }

    /// <summary>Mark an entry as viewed.</summary>
    public Entry? MarkViewed(string id, DateTimeOffset? expectedInstance = null)
    {
        return ChangeQueueState(id, entry =>
        {
            if (entry.Status != EntryStatus.Pending) return false;
            entry.Status = EntryStatus.Viewed;
            entry.ViewedAt = DateTimeOffset.UtcNow;
            return true;
        },expectedInstance);
    }

    private Entry? ChangeQueueState(string id, Func<Entry, bool> change, DateTimeOffset? expectedInstance=null) => !IsValidId(id) ? null : WithEntryLock(id, () =>
    {
        var entry = ReadActive(id);
        if (entry is null)
        {
            if (_activeCache.TryRemove(id, out var missing)) EntriesExternallyDeleted?.Invoke([missing.Id]);
            return null;
        }
        if (expectedInstance.HasValue && entry.ReceivedAt!=expectedInstance) return null;
        if (change(entry)) WriteEntryFile(Path.Combine(ActiveDir, id + ".json"), entry);
        _activeCache[id] = entry;
        return entry;
    });

    /// <summary>Archive an entry with an outcome.</summary>
    public Entry? ArchiveEntry(string id, EntryOutcome outcome, int? expectedRevision=null, DateTimeOffset? expectedInstance=null)
        => IsValidId(id) ? WithEntryLock(id, () => ArchiveCore(id, outcome,expectedRevision,expectedInstance)) : null;

    private Entry? ArchiveCore(string id, EntryOutcome outcome,int? expectedRevision, DateTimeOffset? expectedInstance)
    {
        var entry = ReadActive(id);
        if (entry is null || (expectedRevision.HasValue && expectedRevision!=entry.Revision) || (expectedInstance.HasValue && expectedInstance!=entry.ReceivedAt)) return null;

        entry.Status = EntryStatus.Archived;
        entry.Outcome = outcome;

        // Write to archive
        var archiveFilePath = Path.Combine(ArchiveDir, $"{entry.Id}.json");
        var replaced = GetArchivedEntry(id);
        if (replaced?.Workflow is not null && replaced.ReceivedAt != entry.ReceivedAt)
            WriteEntryFile(WorkflowArchivePath(replaced.Id, replaced.ReceivedAt), replaced);
        WriteEntryFile(archiveFilePath, entry);
        if (replaced is { Workflow: null } && replaced.ReceivedAt != entry.ReceivedAt)
        {
            try { ClearRevisions(replaced); }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            { _logger.LogWarning(ex, "Could not remove displaced revisions after archiving {Id}", id); }
        }

        // Keep the entry active and retryable until both filesystem steps have succeeded.
        var activeFilePath = Path.Combine(ActiveDir, $"{entry.Id}.json");
        RetryFileTransition(activeFilePath, () => File.Delete(activeFilePath));
        _activeCache.TryRemove(id, out _);

        _logger.LogInformation("Archived entry {Id}: {Action}", id, outcome.Action);
        return entry;
    }

    /// <summary>Archive explicit IDs independently. A missing entry is skipped; a storage failure is retryable by ID.</summary>
    public async Task<BatchArchiveResult> ArchiveBatchAsync(IReadOnlyCollection<string> ids, EntryOutcome outcome,
        Func<Entry, Task>? onArchived = null)
    {
        var dismissed = 0;
        var failures = new List<BatchArchiveFailure>();
        var skipped = 0;
        foreach (var id in ids)
        {
            Entry? entry;
            try
            {
                entry = ArchiveEntry(id, outcome);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException)
            {
                _logger.LogWarning(ex, "Could not batch archive entry {Id}", id);
                var (code, message) = ex switch
                {
                    UnauthorizedAccessException => ("access_denied", "Access denied. Retry after syncing finishes, or check write permissions on the active and archive folders."),
                    IOException io when OperatingSystem.IsWindows() && (io.HResult & 0xffff) is 32 or 33 => ("file_in_use", "An entry file is in use. Retry after the other process releases it."),
                    JsonException => ("invalid_entry", "Could not read the active entry JSON. Check the server log for details."),
                    _ => ("storage_error", "Could not move the entry files. Check the server log for details."),
                };
                failures.Add(new(id, code, message));
                continue;
            }

            if (entry is null) { skipped++; continue; }
            dismissed++;
            // Audit and notify each committed item before processing the next one,
            // after releasing its file lock. Don't buffer entire entries for large batches.
            if (onArchived is not null) await onArchived(entry);
        }
        return new(dismissed, ids.Count, skipped, failures);
    }

    /// <summary>Permanently delete an entry.</summary>
    public bool DeleteEntry(string id, int? expectedRevision=null, DateTimeOffset? expectedInstance=null)
    {
        return IsValidId(id) && WithEntryLock(id, () =>
        {
            var entry = ReadActive(id);
            if (entry is null || (expectedRevision.HasValue && expectedRevision!=entry.Revision) || (expectedInstance.HasValue && expectedInstance!=entry.ReceivedAt)) return false;
            ClearRevisions(entry);
            File.Delete(Path.Combine(ActiveDir, id + ".json"));
            _activeCache.TryRemove(id, out _);
            return true;
        });
    }

    private void ClearRevisions(Entry entry)
    {
        var dir = RevisionDir(entry);
        if (Directory.Exists(dir)) Directory.Delete(dir, recursive: true);
    }

    /// <summary>Get archived entries matching <paramref name="criteria"/>, sorted and paginated.</summary>
    public List<Entry> GetArchivedEntries(
        FilterCriteria criteria, int limit = 50, int offset = 0,
        EntrySortField? sortField = null, SortDirection sortDir = SortDirection.Descending)
    {
        if (!Directory.Exists(ArchiveDir)) return [];

        var entries = new List<Entry>();
        foreach (var file in Directory.EnumerateFiles(ArchiveDir, "*.json"))
        {
            try
            {
                var entry = ReadEntryFile(file);
                if (entry is not null)
                    entries.Add(entry);
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Failed to read archive file {File}", file);
            }
        }

        // Filter -> sort -> paginate, so filters apply to the entire archive
        // rather than just the first page.
        return EntryQuery.RunHistory(entries, criteria, sortField, sortDir)
            .Skip(offset)
            .Take(limit)
            .ToList();
    }

    /// <summary>Convenience overload: archived entries optionally filtered by type only.</summary>
    public List<Entry> GetArchivedEntries(string? type = null, int limit = 50, int offset = 0)
        => GetArchivedEntries(new FilterCriteria { Type = type }, limit, offset);

    /// <summary>Get a single archived entry by ID.</summary>
    public Entry? GetArchivedEntry(string id)
    {
        if (!IsValidId(id)) return null;
        var filePath = Path.Combine(ArchiveDir, $"{id}.json");
        if (!File.Exists(filePath)) return null;

        try
        {
            return ReadEntryFile(filePath);
        }
        catch
        {
            return null;
        }
    }

    /// <summary>Get dashboard statistics.</summary>
    public DashboardStats GetStats()
    {
        var entries = _activeCache.Values.ToList();
        return new DashboardStats
        {
            TotalPending = entries.Count(e => e.Status == EntryStatus.Pending),
            TotalViewed = entries.Count(e => e.Status == EntryStatus.Viewed),
            CountByType = entries.GroupBy(e => e.Type).ToDictionary(g => g.Key, g => g.Count()),
            CountBySource = entries.GroupBy(e => e.Source).ToDictionary(g => g.Key, g => g.Count()),
            CountBySeverity = entries.GroupBy(e => e.Severity.ToString().ToLowerInvariant()).ToDictionary(g => g.Key, g => g.Count())
        };
    }

    /// <summary>
    /// True when the given entry type should be validated strictly at ingest,
    /// either because of the global default or the type's template opting in.
    /// </summary>
    private bool ShouldStrictlyValidate(string type)
        => _validator is not null && (_strictIngest || (_normalizer?.IsStrictType(type) ?? false));

    /// <summary>
    /// Produces a precise failure reason for an unparseable / unbindable inbox file,
    /// using schema validation when available and falling back to the raw exception.
    /// </summary>
    private string DescribeFailure(string json, JsonException ex)
    {
        if (_validator is not null)
        {
            var validation = _validator.Validate(json, new EntryValidationOptions { Strict = false });
            if (!validation.Ok)
                return EntryValidator.FormatDiagnostics(validation);
        }
        return ex.Message;
    }

    private void MoveToErrors(string filePath, string errorMessage)
    {
        var fileName = Path.GetFileName(filePath);
        var errorFilePath = Path.Combine(ErrorsDir, fileName);
        var errorInfoPath = Path.Combine(ErrorsDir, Path.ChangeExtension(fileName, ".error.txt"));

        try
        {
            if (File.Exists(errorFilePath))
                File.Delete(errorFilePath);

            File.Move(filePath, errorFilePath);
            File.WriteAllText(errorInfoPath, $"[{DateTimeOffset.UtcNow:o}] {errorMessage}");
            _logger.LogWarning("Moved invalid entry to errors: {File} - {Error}", fileName, errorMessage);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to move file to errors directory: {File}", filePath);
        }
    }

    public void Dispose()
    {
        if (_activeWatcher is not null)
        {
            _activeWatcher.EnableRaisingEvents = false;
            _activeWatcher.Dispose();
            _activeWatcher = null;
        }
    }
}

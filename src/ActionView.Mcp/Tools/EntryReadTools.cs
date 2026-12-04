using System.ComponentModel;
using System.Text.Json;
using ActionView.Core.Models;
using ActionView.Core.Services;
using ModelContextProtocol.Server;

namespace ActionView.Mcp.Tools;

[McpServerToolType]
public sealed class EntryReadTools
{
    [McpServerTool(Name = "get_workflow", ReadOnly = true), Description("Read durable reviewer drafts, questions, responses and per-item receipts without marking the entry viewed. Only queued responses authorize a producer to claim work.")]
    public static string GetWorkflow(EntryStore entryStore, JsonSerializerOptions jsonOptions, string id, bool archived = false, DateTimeOffset? instance = null) =>
        JsonSerializer.Serialize(entryStore.ReadWorkflow(id, archived,instance), jsonOptions);

    [McpServerTool(Name = "get_delivery_receipt", ReadOnly = true), Description("Check a specific queued submission, independently of later edits to its entry.")]
    public static string GetDeliveryReceipt(AppConfig config, JsonSerializerOptions jsonOptions, Guid submissionId) =>
        JsonSerializer.Serialize(SubmissionQueue.Get(config.DataDirectory, submissionId), jsonOptions);
    [McpServerTool(Name = "list_entries", ReadOnly = true), Description(
        "List active entries in the ActionView review queue. " +
        "Returns entries sorted by pinned status, priority, severity, and creation date " +
        "unless an explicit sort is given. All parameters are optional.")]
    public static string ListEntries(
        EntryStore entryStore,
        AppConfig config,
        JsonSerializerOptions jsonOptions,
        [Description("Filter by entry type (e.g., 'pr-review', 'deploy', 'incident')")] string? type = null,
        [Description("Filter by severity: low, medium, high, critical")] string? severity = null,
        [Description("Filter by source system name")] string? source = null,
        [Description("Filter by tags (comma-separated)")] string? tags = null,
        [Description("Tag match mode: 'any' (OR) or 'all' (AND). Defaults to the server config.")] string? tagMode = null,
        [Description("Search in title, subtitle, source, type, and tags")] string? search = null,
        [Description("Apply a saved view by id or name (supplies type + tags)")] string? view = null,
        [Description("Sort field: created, priority, severity, title")] string? sort = null,
        [Description("Sort direction: asc or desc")] string? dir = null,
        [Description("Workflow lane: input, ready, waiting, attention or done")] string? lane = null)
    {
        var criteria = EntryFiltering.ResolveCriteria(
            config.Views, config.TagMatchMode, view, type, severity, source, tags, tagMode, search);
        criteria.Lane=lane;

        var entries = EntryQuery.RunActive(
            entryStore.GetActiveEntries(), criteria,
            EntrySorting.TryParseField(sort), EntrySorting.ParseDirection(dir));

        return JsonSerializer.Serialize(new { count = entries.Count, entries }, jsonOptions);
    }

    [McpServerTool(Name = "get_entry", ReadOnly = true), Description(
        "Get a single active entry by its ID. " +
        "Returns the full entry JSON including content blocks and actions. " +
        "Use list_entries first to find entry IDs.")]
    public static string GetEntry(
        EntryStore entryStore,
        JsonSerializerOptions jsonOptions,
        [Description("The entry ID (full or partial prefix match)")] string id)
    {
        var entry = entryStore.GetEntry(id);
        if (entry is not null)
            return JsonSerializer.Serialize(entry, jsonOptions);

        // Try partial match
        var allEntries = entryStore.GetActiveEntries();
        var candidates = allEntries
            .Where(e => e.Id.StartsWith(id, StringComparison.OrdinalIgnoreCase))
            .ToList();

        if (candidates.Count == 1)
            return JsonSerializer.Serialize(candidates[0], jsonOptions);

        if (candidates.Count > 1)
        {
            var ids = candidates.Select(e => e.Id).ToList();
            return JsonSerializer.Serialize(new { error = "Ambiguous ID", matches = ids }, jsonOptions);
        }

        return JsonSerializer.Serialize(new { error = $"Entry not found: {id}" }, jsonOptions);
    }

    [McpServerTool(Name = "validate_entry", ReadOnly = true), Description(
        "Validate a candidate entry JSON against the ActionView schema and its type template " +
        "WITHOUT adding it. Returns { ok, errors[], warnings[] } where each item has a JSON path, " +
        "a stable code (e.g. schema.enum, schema.required, block.missingRequired), and a message. " +
        "Prefer this over reasoning about the full schema: submit best-effort JSON, then fix the " +
        "reported errors and retry. Set strict=true to also treat warnings (e.g. a missing required " +
        "content block) as failures.")]
    public static string ValidateEntry(
        EntryValidator validator,
        JsonSerializerOptions jsonOptions,
        [Description("The candidate entry JSON string to validate")] string entryJson,
        [Description("Treat warnings (e.g. missing required content blocks) as errors. Default false.")] bool strict = false,
        [Description("Include the normalized entry in the response. Default false to keep the response small.")] bool includeNormalized = false)
    {
        var result = validator.Validate(entryJson, new EntryValidationOptions
        {
            Strict = strict,
            IncludeNormalized = includeNormalized
        });

        return JsonSerializer.Serialize(result, jsonOptions);
    }
}

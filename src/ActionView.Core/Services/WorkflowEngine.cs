using System.Text.Json;
using System.Text.RegularExpressions;
using ActionView.Core.Models;

namespace ActionView.Core.Services;

public sealed class WorkflowException(string message, int status = 400) : Exception(message)
{
    public int Status { get; } = status;
}

/// <summary>Producer definitions and reviewer state are separate. No workflow mutation runs a command.</summary>
public static partial class WorkflowEngine
{
    [GeneratedRegex(@"\A[a-zA-Z0-9_-]{1,128}\z")] private static partial Regex Identifier();
    private static bool ValidId(string? s) => s is not null && Identifier().IsMatch(s);
    public static IEnumerable<ContentBlock> Blocks(IEnumerable<ContentBlock>? blocks)
    {
        foreach (var b in blocks ?? [])
        {
            if (b is null) continue;
            yield return b;
            foreach (var nested in Blocks(b.Children)) yield return nested;
            foreach (var tab in b.Tabs ?? []) foreach (var nested in Blocks(tab?.Children)) yield return nested;
        }
    }

    public static string? Check(Entry e)
    {
        var all = Blocks(e.Content).ToList();
        if (e.Content is null || e.Actions is null || e.Content.Any(b => b is null)) return "Content and actions must be arrays of objects.";
        if (e.Actions.Concat(all.SelectMany(b => b.Actions ?? [])).Any(a => a is null || BadStamp(a.Evidence))) return "Invalid action evidence.";
        foreach (var b in all)
        {
            if (BadStamp(b.Evidence)) return "Evidence needs a source, observedAt, and a positive freshness window when required.";
            if (b.Type is not (ContentBlockType.Question or ContentBlockType.ReviewList)) continue;
            if (!ValidId(b.Id) || all.Count(x => x.Id == b.Id) != 1) return "Interactive blocks require a unique stable id (letters, digits, _ or -).";
            if (b.Type == ContentBlockType.ReviewList)
            {
                if (b.Items is null || b.Items.Any(i => i is null || !ValidId(i.Id) || string.IsNullOrWhiteSpace(i.Title) || i.Body is null || BadStamp(i.Evidence)) ||
                    b.Items.Select(i => i.Id).Distinct().Count() != b.Items.Count) return $"Invalid or duplicate review item in {b.Id}.";
            }
            else
            {
                var names = new HashSet<string>();
                if (b.Fields is not { Count: > 0 }) return $"Question {b.Id} requires fields.";
                foreach (var f in b.Fields)
                    if (f is null || !ValidId(f.Name) || string.IsNullOrWhiteSpace(f.Label) || f.Type is not ("text" or "multiline" or "number" or "boolean" or "select" or "multiSelect") ||
                        (f.Type is "select" or "multiSelect" && f.Options is not { Count: > 0 }) ||
                        (f.When is not null && !names.Contains(f.When.Field)) || !names.Add(f.Name)) return $"Invalid question field in {b.Id}; conditions must reference an earlier field.";
            }
        }
        return null;
    }
    private static bool BadStamp(EvidenceStamp? s) => s is not null && (string.IsNullOrWhiteSpace(s.Source) || s.ObservedAt == default ||
        s.FreshForSeconds is <= 0 || (s.RequireFresh && s.FreshForSeconds is null));

    private sealed record Target(string Key, ContentBlock Block, ReviewItem? Item)
    {
        public string Text => Item?.Body ?? Block.GetText();
        public JsonElement Definition => JsonSerializer.SerializeToElement(new { Block.Type, Block.Label, Block.SubmitLabel, Block.Effect, Block.Fields, Block.Evidence, Text, Title=Item?.Title, Detail=Item?.Detail, Diff=Item?.Diff, ItemEvidence=Item?.Evidence, ItemEffect=Item?.Effect });
        public bool Stale => new[] { Block.Evidence, Item?.Evidence }.Any(s => s is { RequireFresh: true } && s.IsStale(DateTimeOffset.UtcNow));
    }
    private static IEnumerable<Target> Targets(Entry e)
    {
        foreach (var b in Blocks(e.Content))
            if (b.Type == ContentBlockType.Question) yield return new(b.Id!, b, null);
            else if (b.Type == ContentBlockType.ReviewList)
                foreach (var i in b.Items ?? []) yield return new($"{b.Id}/{i.Id}", b, i);
    }

    public static void Reconcile(Entry next, Entry? previous)
    {
        // Never accept runtime state from producer input. Only the store can make a decision.
        next.Workflow = previous?.Workflow is { } stored ? JsonSerializer.SerializeToElement(stored).Deserialize<WorkflowState>() : null;
        var targets = Targets(next).ToList();
        if (targets.Count > 0 || Blocks(next.Content).Any(b => b.Type == ContentBlockType.ReviewList)) next.Workflow ??= new();
        if (next.Workflow is { } w)
        {
            var old = previous is null ? [] : Targets(previous).ToDictionary(t => t.Key);
            foreach (var target in targets)
            {
                if (!w.Decisions.TryGetValue(target.Key, out var decision)) continue;
                if (!old.TryGetValue(target.Key, out var before) || !JsonElement.DeepEquals(before.Definition, target.Definition))
                {
                    var queued = w.Responses.Find(r => r.Id == decision.LastResponse && r.Status == "queued" && r.Kind != "clarification");
                    if (queued is not null) queued.Status = "superseded";
                    decision.PreviousSource = before?.Text ?? decision.PreviousSource;
                    decision.ChangedSource = null;
                    if (before is not null && before.Text == target.Text)
                    {
                        var left=before.Definition; var right=target.Definition;
                        var keys=left.EnumerateObject().Where(p=>!JsonElement.DeepEquals(p.Value,right.GetProperty(p.Name))).Select(p=>p.Name).ToList();
                        string Changed(JsonElement source) => string.Join("\n",keys.Select(k=>$"{k}: {source.GetProperty(k)}"));
                        decision.PreviousSource = Changed(left);
                        decision.ChangedSource = Changed(right);
                    }
                    if (queued is not null || (decision.Status is not ("waiting" or "completed" or "unknown") &&
                        (decision.Status != "failed" || w.Responses.Any(r => r.Id == decision.LastResponse && r.RetrySafe))))
                        decision.Status = "needsReview";
                }
            }
            var currentKeys = targets.Select(t => t.Key).ToHashSet();
            foreach (var r in w.Responses.Where(r => r.Status == "queued" && !currentKeys.Contains(r.Target)))
            { r.Status = "superseded"; w.Decisions[r.Target].Status = "needsReview"; }
            w.Summary = Summary(next);
        }
        // v1 editable blocks also keep their human text on full producer replacement.
        if (previous is null) return;
        var edits = Blocks(previous.Content).Where(b => b.Id is not null && b.Edited is not null)
            .GroupBy(b => b.Id!).Where(g => g.Count() == 1).ToDictionary(g => g.Key, g => g.First());
        foreach (var b in Blocks(next.Content).Where(b => b.Editable == true && b.Id is not null))
            if (edits.TryGetValue(b.Id!, out var oldBlock) && oldBlock.Type == b.Type)
            {
                var source = b.GetText();
                b.Edited = JsonSerializer.SerializeToElement(oldBlock.Edited).Deserialize<BlockEdit>();
                if (source != oldBlock.GetText() && source != b.Edited!.OriginalText)
                {
                    b.Edited.PreviousSource = b.Edited.OriginalText;
                    b.Edited.OriginalText = source;
                }
                b.Body = oldBlock.Body;
            }
    }

    private static string Lane(string status) => status switch
    {
        "needsReview" or "failed" or "unknown" => "attention",
        "ready" => "ready",
        "waiting" => "waiting",
        "completed" or "skipped" => "done",
        _ => "input"
    };
    public static WorkflowSummary Summary(Entry entry)
    {
        var decisions = entry.Workflow!.Decisions;
        var rows = Targets(entry).Select(t =>
        {
            var status = decisions.GetValueOrDefault(t.Key)?.Status ?? "pending";
            return (t.Key, Lane: t.Stale && status is "pending" or "ready" ? "attention" : Lane(status));
        }).ToList();
        // A disappearing source row is not confirmation of a running external effect.
        var keys = rows.Select(r => r.Key).ToHashSet();
        rows.AddRange(decisions.Where(p => !keys.Contains(p.Key) && p.Value.Status is "waiting" or "unknown" or "failed")
            .Select(p => (p.Key, Lane(p.Value.Status))));
        var lanes = rows.Select(r => r.Lane).Distinct().ToList();
        string lane = new[] { "attention", "ready", "input", "waiting" }.FirstOrDefault(lanes.Contains) ?? "done";
        if (lane != "done") lanes.Remove("done"); else if (!lanes.Contains("done")) lanes.Add("done");
        var count = rows.Count(r => r.Lane == lane);
        string reason = lane switch { "attention" => $"{count} need attention", "ready" => $"{count} ready to submit", "input" => $"{count} awaiting input", "waiting" => $"{count} waiting on producer", _ => "Review complete" };
        return new(lane, reason, rows.FirstOrDefault(r => r.Lane == lane).Key, lanes,
            rows.GroupBy(r => r.Lane).ToDictionary(g => g.Key, g => g.First().Key));
    }

    private static Dictionary<string, JsonElement> VisibleAnswers(ContentBlock b, Dictionary<string, JsonElement> input, bool submitting)
    {
        var values = new Dictionary<string, JsonElement>();
        foreach (var f in b.Fields ?? [])
        {
            if (f.When is { } w && (!values.TryGetValue(w.Field, out var condition) ||
                (condition.ValueKind == JsonValueKind.String ? condition.GetString() : condition.GetRawText()) != w.EqualsValue)) continue;
            if (!input.TryGetValue(f.Name, out var v) || v.ValueKind == JsonValueKind.Null ||
                (v.ValueKind == JsonValueKind.String && string.IsNullOrWhiteSpace(v.GetString())))
            { if (submitting && f.Required) throw new WorkflowException($"{f.Label} is required."); continue; }
            var valid = f.Type switch
            {
                "number" => v.ValueKind == JsonValueKind.Number,
                "boolean" => v.ValueKind is JsonValueKind.True or JsonValueKind.False,
                "select" => v.ValueKind == JsonValueKind.String && f.Options!.Contains(v.GetString()!),
                "multiSelect" => v.ValueKind == JsonValueKind.Array && (!submitting || !f.Required || v.GetArrayLength() > 0) && v.EnumerateArray().All(x => x.ValueKind == JsonValueKind.String && f.Options!.Contains(x.GetString()!)),
                _ => v.ValueKind == JsonValueKind.String
            };
            if (!valid) throw new WorkflowException($"Invalid value for {f.Label}.");
            values[f.Name] = v.Clone();
        }
        return values;
    }

    public static void Apply(Entry e, WorkInput input)
    {
        if (!ValidId(input.BlockId) || (input.ItemId is not null && !ValidId(input.ItemId))) throw new WorkflowException("Invalid block or item identifier.");
        var w = e.Workflow ?? throw new WorkflowException("Entry has no workflow.");
        if (e.Revision != input.Revision || w.Sequence != input.Sequence || e.ReceivedAt != input.Instance)
            throw new WorkflowException("The workflow changed. Review the current item before saving.", 409);
        var targets = Targets(e).ToDictionary(t => t.Key);
        var key = input.ItemId is null ? input.BlockId : $"{input.BlockId}/{input.ItemId}";
        if (input.Op == "submit")
        {
            if (input.ItemIds is not { Count: > 0 } ids || ids.Distinct().Count() != ids.Count) throw new WorkflowException("Select distinct ready items.");
            var selected = ids.Select(id => targets.GetValueOrDefault($"{input.BlockId}/{id}") ?? throw new WorkflowException("Item no longer exists.", 409)).ToList();
            if (selected.Any(t => t.Stale || w.Decisions.GetValueOrDefault(t.Key)?.Status != "ready")) throw new WorkflowException("All selected items must be ready with current evidence.", 409);
            foreach (var t in selected)
            {
                var d = w.Decisions[t.Key];
                Emit(e, t, d, "review", new { itemId = t.Item!.Id, body = d.Draft ?? t.Text, effect = t.Item.Effect ?? t.Block.Effect, evidence = t.Item.Evidence ?? t.Block.Evidence, blockEvidence = t.Block.Evidence });
            }
            w.Focus = selected[0].Key;
        }
        else
        {
            if (!targets.TryGetValue(key, out var t)) throw new WorkflowException("Unknown workflow target.", 404);
            if (!w.Decisions.TryGetValue(key, out var d)) w.Decisions[key] = d = new();
            if (input.Op == "withdraw" && w.Responses.Find(r => r.Id == d.LastResponse && r.Status == "queued") is { } queued)
            { queued.Status = "withdrawn"; d.Status = "needsReview"; w.Sequence++; w.Summary = Summary(e); return; }
            if (d.Status is "waiting" or "completed" or "unknown" || (d.Status == "failed" && !w.Responses.Any(r => r.Id == d.LastResponse && r.RetrySafe)))
                throw new WorkflowException("This item cannot be replayed. Wait for a producer receipt or reconciliation.", 409);
            if (input.Draft is not null) d.Draft = input.Draft;
            if (input.Answers is not null) d.Answers = VisibleAnswers(t.Block, input.Answers, false);
            switch (input.Op)
            {
                case "save": d.Status = d.Status == "needsReview" ? "needsReview" : "pending"; break;
                case "ready" when t.Item is not null && !t.Stale: d.Status = "ready"; d.PreviousSource = null; d.ChangedSource = null; break;
                case "skip": d.Status = "skipped"; break;
                case "clarify" when !string.IsNullOrWhiteSpace(input.Note):
                    var question = Emit(e, t, d, "clarification", new { question = input.Note, body = d.Draft ?? t.Text });
                    d.Discussion.Add(new("reviewer", input.Note, DateTimeOffset.UtcNow, question.Id)); break;
                case "answer" when t.Item is null && !t.Stale:
                    Emit(e, t, d, "answer", new { answers = VisibleAnswers(t.Block, d.Answers, true), effect = t.Block.Effect, evidence = t.Block.Evidence }); break;
                default: throw new WorkflowException(t.Stale ? "Evidence must be refreshed before submission." : "Invalid operation for this item.");
            }
            w.Focus = key;
        }
        w.Sequence++; w.Summary = Summary(e);
    }

    private static WorkResponse Emit(Entry e, Target t, ReviewDecision d, string kind, object payload)
    {
        var r = new WorkResponse { Target = t.Key, Kind = kind, Revision = e.Revision, Instance = e.ReceivedAt, Payload = JsonSerializer.SerializeToElement(payload, new JsonSerializerOptions(JsonSerializerDefaults.Web)) };
        e.Workflow!.Responses.Add(r); d.LastResponse = r.Id; d.Status = "waiting"; return r;
    }

    public static bool Report(Entry e, Guid id, WorkReport report)
    {
        var w = e.Workflow ?? throw new WorkflowException("No workflow.", 404);
        var r = w.Responses.SingleOrDefault(r => r.Id == id) ?? throw new WorkflowException("Unknown response.", 404);
        if (report.Status is not ("claimed" or "launched" or "succeeded" or "failed" or "unknown")) throw new WorkflowException("Unknown receipt status.");
        // Claim is intentionally NOT replayable. Only its winner may start an external effect.
        if (report.Status != "claimed" && r.Status == report.Status && r.Message == report.Message && r.ExternalRef == report.ExternalRef && r.RetrySafe == report.RetrySafe) return false;
        bool allowed = report.Status switch
        {
            "claimed" => r.Status == "queued", // an explicit handoff survives archive; merely archiving creates none
            "launched" => r.Status == "claimed",
            "unknown" => r.Status is "claimed" or "launched",
            "succeeded" or "failed" => r.Status is "claimed" or "launched" or "unknown" || (r.Status == "failed" && !r.RetrySafe),
            _ => false
        };
        if (!allowed || (report.RetrySafe && report.Status != "failed")) throw new WorkflowException("Receipt transition is no longer available.", 409);
        if (report.Status == "claimed" && r.Kind != "clarification" && !Targets(e).Any(t => t.Key == r.Target && !t.Stale))
            throw new WorkflowException("Target disappeared or evidence expired; withdraw and review it again.", 409);
        if (r.Kind == "clarification" && report.Status == "succeeded" && string.IsNullOrWhiteSpace(report.Message)) throw new WorkflowException("Provide an answer to the clarification.");
        r.Status = report.Status; r.Message = report.Message; r.ExternalRef = report.ExternalRef; r.RetrySafe = report.RetrySafe;
        var d = w.Decisions[r.Target];
        if (r.Status == "succeeded" && r.Kind == "clarification")
        { d.Discussion.Add(new("producer", report.Message!, DateTimeOffset.UtcNow, id)); d.Status = "needsReview"; }
        else d.Status = r.Status switch { "succeeded" => "completed", "failed" => "failed", "unknown" => "unknown", _ => "waiting" };
        w.Sequence++; w.Summary = Summary(e); return true;
    }
}

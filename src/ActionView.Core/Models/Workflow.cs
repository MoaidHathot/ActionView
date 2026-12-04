using System.Text.Json;

namespace ActionView.Core.Models;

public sealed record EvidenceStamp(string Source, DateTimeOffset ObservedAt, int? FreshForSeconds = null,
    bool RequireFresh = false, string? Url = null)
{
    public bool IsStale(DateTimeOffset now) => FreshForSeconds is int seconds && (now - ObservedAt).TotalSeconds >= seconds;
}
public sealed record FieldCondition(string Field, string EqualsValue);
public sealed record QuestionField(string Name, string Label, string Type = "text", bool Required = false,
    List<string>? Options = null, FieldCondition? When = null);
public sealed record ReviewItem(string Id, string Title, string Body, string? Detail = null, string? Diff = null,
    EvidenceStamp? Evidence = null, string? Effect = null);

public sealed class WorkflowState
{
    public int Sequence { get; set; }
    public Dictionary<string, ReviewDecision> Decisions { get; set; } = [];
    public List<WorkResponse> Responses { get; set; } = [];
    public string? Focus { get; set; }
    public WorkflowSummary? Summary { get; set; }
}

public sealed class ReviewDecision
{
    public string Status { get; set; } = "pending";
    public string? Draft { get; set; }
    public Dictionary<string, JsonElement> Answers { get; set; } = [];
    public string? PreviousSource { get; set; }
    public string? ChangedSource { get; set; }
    public List<WorkNote> Discussion { get; set; } = [];
    public Guid? LastResponse { get; set; }
}
public sealed record WorkNote(string Author, string Text, DateTimeOffset At, Guid ResponseId);
public sealed class WorkResponse
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public required string Target { get; init; }
    public required string Kind { get; init; } // answer | review | clarification
    public required int Revision { get; init; }
    public required DateTimeOffset? Instance { get; init; }
    public DateTimeOffset CreatedAt { get; init; } = DateTimeOffset.UtcNow;
    public required JsonElement Payload { get; init; } // immutable snapshot of the human decision
    public string Status { get; set; } = "queued";
    public string? Message { get; set; }
    public string? ExternalRef { get; set; }
    public bool RetrySafe { get; set; }
}
public sealed record WorkflowSummary(string Lane, string Reason, string? Target, List<string> Lanes,
    Dictionary<string, string>? NextByLane = null);

public sealed class WorkInput
{
    public required string Op { get; set; }
    public required string BlockId { get; set; }
    public string? ItemId { get; set; }
    public List<string>? ItemIds { get; set; }
    public string? Draft { get; set; }
    public string? Note { get; set; }
    public Dictionary<string, JsonElement>? Answers { get; set; }
    public required int Revision { get; set; }
    public required int Sequence { get; set; }
    public required DateTimeOffset? Instance { get; set; }
}
public sealed record WorkReport(string Status, string? Message = null, string? ExternalRef = null, bool RetrySafe = false);

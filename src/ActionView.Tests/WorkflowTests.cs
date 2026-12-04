using System.Text.Json;
using ActionView.Core.Models;
using ActionView.Core.Services;
using Microsoft.Extensions.Logging.Abstractions;

namespace ActionView.Tests;

public sealed class WorkflowTests : IDisposable
{
    [Fact]
    public void ProducerCannotForgeHumanStateOrReplayExpiredEntryAction()
    {
        var source = Review();
        source.Workflow = new() { Sequence = 99, Decisions = new() { ["drafts/a"] = new() { Status = "ready" } } };
        var initial = store.IngestEntry(source)!;
        Assert.Empty(initial.Workflow!.Decisions);
        var updated = store.UpdateEntry(initial.Id, e => e.Title = "New review")!;
        Assert.Null(store.ArchiveEntry(initial.Id, new() { Action = "Old completion" }, initial.Revision, initial.ReceivedAt));
        Assert.False(store.DeleteEntry(initial.Id, initial.Revision, initial.ReceivedAt));
        Assert.Equal(updated.Revision, store.GetEntry(initial.Id)!.Revision);
    }

    private readonly string root = Directory.CreateTempSubdirectory().FullName;
    private readonly EntryStore store;
    public WorkflowTests() { ConfigLoader.EnsureDirectories(root); store = Open(); }
    private EntryStore Open() => new(root, NullLogger<EntryStore>.Instance);
    public void Dispose() { store.Dispose(); Directory.Delete(root, true); }
    private static Entry Review() => new()
    {
        Id = "work",
        Type = "pr-review",
        Source = "producer",
        Title = "Drafts",
        Content = [new() {
        Id="drafts",Type=ContentBlockType.ReviewList, Effect="Post selected comments", Items=[new("a","Comment A","one"),new("b","Comment B","two")] }]
    };
    private static WorkInput Input(Entry e, string op, string block = "drafts", string? item = null) => new()
    {
        Revision = e.Revision,
        Sequence = e.Workflow!.Sequence,
        Instance = e.ReceivedAt,
        BlockId = block,
        ItemId = item,
        Op = op
    };
    private Entry Change(WorkInput input) => store.SaveInteraction("work", input)!;
    [Fact]
    public void ReviewSurvivesReorderRestartAndProducerRefresh_OnlySelectedReadyIdsReachOutbox()
    {
        var e = store.IngestEntry(Review())!;
        var edit = Input(e, "ready", item: "a"); edit.Draft = "human edit"; e = Change(edit);
        Assert.Throws<WorkflowException>(() => Change(edit)); // other tab's stale write
        e = Change(Input(e, "ready", item: "b"));
        var refresh = Review(); refresh.Content[0].Items = [new("b", "Comment B", "new source"), new("a", "Comment A", "one")];
        e = store.IngestEntry(refresh)!;
        Assert.Equal("needsReview", e.Workflow!.Decisions["drafts/b"].Status);
        Assert.Equal("two", e.Workflow.Decisions["drafts/b"].PreviousSource);
        using var restarted = Open();
        Assert.Equal("ready", restarted.ReadWorkflow("work")!.Decisions["drafts/a"].Status);
        var submit = Input(e, "submit"); submit.ItemIds = ["a", "b"];
        Assert.Throws<WorkflowException>(() => Change(submit)); // no partial publication
        submit.ItemIds = ["a"]; e = Change(submit);
        var r = Assert.Single(e.Workflow!.Responses);
        Assert.Equal("human edit", r.Payload.GetProperty("body").GetString());
        store.ReportResponse("work", r.Id, new("claimed"));
        Assert.Throws<WorkflowException>(() => restarted.ReportResponse("work", r.Id, new("claimed")));
        store.ReportResponse("work", r.Id, new("launched", ExternalRef: "run-1"));
        e = store.ReportResponse("work", r.Id, new("unknown", "Lost worker"))!;
        Assert.Throws<WorkflowException>(() => Change(Input(e, "ready", item: "a")));
        store.ArchiveEntry("work", new() { Action = "Dismissed" });
        e = store.ReportResponse("work", r.Id, new("succeeded", "Reconciled", "run-1"))!;
        Assert.Equal("completed", e.Workflow!.Decisions["drafts/a"].Status);
    }

    [Fact]
    public void QuestionPersistsTypedVisibleFields_ArchiveIsNotAnAnswer()
    {
        var definition = Review(); definition.Content = [new(){Id="ask",Type=ContentBlockType.Question,Fields=[
            new("route","Choice","select",true,["ticket","ignore"]),new("count","Count","number",true,When:new("route","ticket"))]}];
        var e = store.IngestEntry(definition)!;
        var answer = Input(e, "answer", "ask"); answer.Answers = new() { ["route"] = JsonSerializer.SerializeToElement("ticket") };
        Assert.Throws<WorkflowException>(() => Change(answer));
        answer.Answers["count"] = JsonSerializer.SerializeToElement(4); answer.Op = "save";
        e = Change(answer); Assert.Empty(e.Workflow!.Responses);
        var closed = store.ArchiveEntry("work", new() { Action = "Dismissed" }); Assert.Empty(closed!.Workflow!.Responses);
        e = store.UnarchiveEntry("work")!; answer = Input(e, "answer", "ask");
        answer.Answers = new() { ["route"] = JsonSerializer.SerializeToElement("ignore"), ["count"] = JsonSerializer.SerializeToElement(4) };
        e = Change(answer); var fields = e.Workflow!.Responses.Single().Payload.GetProperty("answers");
        Assert.False(fields.TryGetProperty("count", out _)); Assert.Equal("ignore", fields.GetProperty("route").GetString());
    }

    [Fact]
    public void StaleEvidenceCannotBeSubmitted_ClarificationReplyResumesOnlyItsItem()
    {
        var x = Review(); x.Content[0].Items![0] = x.Content[0].Items![0] with { Evidence = new("triage", DateTimeOffset.UtcNow.AddDays(-4), 3600, true) };
        var e = store.IngestEntry(x)!; Assert.Throws<WorkflowException>(() => Change(Input(e, "ready", item: "a")));
        var ask = Input(e, "clarify", item: "a"); ask.Note = "Refresh the evidence";
        e = Change(ask); var response = e.Workflow!.Responses.Single();
        store.ReportResponse("work", response.Id, new("claimed"));
        e = store.ReportResponse("work", response.Id, new("succeeded", "New evidence attached"))!;
        Assert.Equal(2, e.Workflow!.Decisions["drafts/a"].Discussion.Count);
        Assert.Equal("attention", e.Workflow.Summary!.Lane);
        Assert.False(e.Workflow.Decisions.ContainsKey("drafts/b"));
    }

    [Fact]
    public void ReusedArchiveIdDoesNotLoseEarlierOutstandingHandoff()
    {
        var e = Change(Input(store.IngestEntry(Review())!, "ready", item: "a"));
        var submit = Input(e, "submit"); submit.ItemIds = ["a"]; e = Change(submit);
        var r = Assert.Single(e.Workflow!.Responses);
        store.ArchiveEntry(e.Id, new() { Action = "Dismissed" });
        store.IngestEntry(Review()); store.ArchiveEntry(e.Id, new() { Action = "Dismissed" });
        Assert.Empty(store.ReadWorkflow(e.Id, true)!.Responses);
        using var restarted = Open();
        Assert.Equal(r.Id, Assert.Single(restarted.ReadWorkflow(e.Id, instance: r.Instance)!.Responses).Id);
        restarted.ReportResponse(e.Id, r.Id, new("claimed"), r.Instance);
        restarted.ReportResponse(e.Id, r.Id, new("succeeded"), r.Instance);
        Assert.Equal("succeeded", Assert.Single(restarted.ReadWorkflow(e.Id, true, r.Instance)!.Responses).Status);
        Assert.Empty(restarted.ReadWorkflow(e.Id, true)!.Responses);
    }

    [Fact]
    public void QueuedStaleWorkCannotRun_FailedWorkRequiresPositiveRetryEvidence()
    {
        var e = Change(Input(store.IngestEntry(Review())!, "ready", item: "a"));
        var submit = Input(e, "submit"); submit.ItemIds = ["a"]; e = Change(submit); var first = e.Workflow!.Responses.Single();
        var changed = Review(); changed.Content[0].Items![0] = new("a", "Updated", "changed"); e = store.IngestEntry(changed)!;
        Assert.Equal("superseded", e.Workflow!.Responses.Single().Status);
        Assert.Throws<WorkflowException>(() => store.ReportResponse(e.Id, first.Id, new("claimed")));
        e = Change(Input(e, "ready", item: "a")); submit = Input(e, "submit"); submit.ItemIds = ["a"]; e = Change(submit);
        var current = e.Workflow!.Responses.Last(); store.ReportResponse(e.Id, current.Id, new("claimed")); e = store.ReportResponse(e.Id, current.Id, new("failed", "No confirmation"))!;
        Assert.Throws<WorkflowException>(() => Change(Input(e, "ready", item: "a")));
        e = store.ReportResponse(e.Id, current.Id, new("failed", "Verified no effect", RetrySafe: true))!;
        Assert.Equal("ready", Change(Input(e, "ready", item: "a")).Workflow!.Decisions["drafts/a"].Status);
    }
}

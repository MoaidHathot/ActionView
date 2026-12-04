using System.Text.Json;
using ActionView.Core.Models;
using ActionView.Core.Services;
using Microsoft.Extensions.Logging.Abstractions;

namespace ActionView.Tests;

public sealed class EntryRevisionTests : IDisposable
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), $"av-versions-{Guid.NewGuid():N}");
    private readonly EntryStore _store;
    public EntryRevisionTests()
    {
        ConfigLoader.EnsureDirectories(_dir);
        _store = Open();
    }
    private EntryStore Open() => new(_dir, NullLogger<EntryStore>.Instance);
    private static Entry Digest(string title) => new() { Id = "digest", Type = "digest", Source = "mail", Title = title };
    public void Dispose() { _store.Dispose(); Directory.Delete(_dir, recursive: true); }

    [Fact]
    public void LegacyEntry_MultipleEdits_CanCompareAnySavedPairAfterRestart()
    {
        File.WriteAllText(Path.Combine(_dir, "active", "digest.json"), """
            {"id":"digest","type":"digest","source":"mail","title":"Morning",
             "content":[{"type":"markdown","body":"draft"}]}
            """);
        var firstEdit = _store.UpdateEntry("digest", e => e.Content[0].Body = JsonSerializer.SerializeToElement("ready"));
        Assert.Equal(2, firstEdit!.Revision);
        _store.UpdateEntry("digest", e => { e.Title = "Afternoon"; e.Tags.Add("updated"); });

        using var reopened = Open();
        Assert.Equal([3, 2, 1], reopened.GetRevisions("digest")!.Select(r => r.Number));
        Assert.Equal("draft", reopened.GetRevision("digest", 1)!.Content[0].GetText());
        Assert.Equal("ready", reopened.GetRevision("digest", 2)!.Content[0].GetText());
        Assert.Equal("Morning", reopened.GetRevision("digest", 2)!.Title);
        Assert.Equal("Afternoon", reopened.GetRevision("digest", 3)!.Title);
        Assert.Equal(EntryStatus.Pending, reopened.GetEntry("digest")!.Status); // inspecting history isn't a view or edit
        Assert.Null(reopened.GetRevision("digest", 4));
    }

    [Fact]
    public void NoOpsLifecycleAndFailedEdits_DoNotCreateVersionsOrPublishPartialChanges()
    {
        var entry = Digest("One");
        entry.Revision = 100; // revision numbers are owned by the store
        _store.IngestEntry(entry);
        _store.MarkViewed(entry.Id);
        _store.TogglePin(entry.Id);
        _store.UpdateEntry(entry.Id, e => e.Tags = []);
        _store.IngestEntry(Digest("One"));
        Assert.Throws<InvalidOperationException>(() => _store.UpdateEntry(entry.Id, e => { e.Title = "Lost"; throw new InvalidOperationException(); }));
        Assert.Equal("One", _store.GetEntry(entry.Id)!.Title);
        Assert.True(_store.GetEntry(entry.Id)!.Pinned);
        Assert.Equal(1, Assert.Single(_store.GetRevisions(entry.Id)!).Number);
        Assert.False(Directory.Exists(Path.Combine(_dir, "revisions")));
    }

    [Fact]
    public void RepublishingFromInbox_ArchiveAndIdReuse_KeepIndependentHistories()
    {
        _store.IngestEntry(Digest("First"));
        File.WriteAllText(Path.Combine(_dir, "inbox", "update.json"), """{"id":"digest","type":"digest","source":"mail","title":"Second"}""");
        Assert.Equal(2, Assert.Single(_store.ProcessInbox()).Revision);
        _store.ArchiveEntry("digest", new EntryOutcome { Action = "Dismissed" });
        Assert.Null(_store.GetRevisions("digest"));
        Assert.Equal("First", _store.GetRevision("digest", 1, archived: true)!.Title);

        _store.IngestEntry(Digest("New run"));
        _store.IngestEntry(Digest("New run edited"));
        Assert.Equal("New run", _store.GetRevision("digest", 1)!.Title);
        _store.DeleteEntry("digest");
        Assert.Null(_store.GetRevision("digest", 1));
        Assert.Single(Directory.GetFiles(Path.Combine(_dir, "revisions"), "*.json", SearchOption.AllDirectories));
        Assert.Equal(2, _store.UnarchiveEntry("digest")!.Revision);
        Assert.Equal("First", _store.GetRevision("digest", 1)!.Title);
    }

    [Fact]
    public async Task SimultaneousStoreClients_PreserveEveryIntermediateValueAndMonotonicRevision()
    {
        _store.IngestEntry(Digest("One"));
        using var other = Open();
        await Task.WhenAll(Enumerable.Range(0, 8).Select(i => Task.Run(() =>
            (i % 2 == 0 ? _store : other).UpdateEntry("digest", e => e.Priority++))));
        Assert.Equal(9, _store.GetRevisions("digest")!.Count);
        for (var n = 1; n <= 9; n++) Assert.Equal(n - 1, _store.GetRevision("digest", n)!.Priority);
    }

    [Fact]
    public async Task DashboardWatcher_ObservesAnEditMadeByASeparateProducer()
    {
        _store.IngestEntry(Digest("One"));
        var observed = new TaskCompletionSource<Entry>(TaskCreationOptions.RunContinuationsAsynchronously);
        _store.EntryExternallyUpdated += e => observed.TrySetResult(e);
        _store.StartWatchingActive();
        using var producer = Open();
        producer.UpdateEntry("digest", e => e.Title = "Two");
        var update = await observed.Task.WaitAsync(TimeSpan.FromSeconds(5));
        Assert.Equal(2, update.Revision);
        Assert.Equal("Two", _store.GetEntry("digest")!.Title);
        Assert.Equal("One", _store.GetRevision("digest", 1)!.Title);
    }

    [Fact]
    public void SnapshotFailure_LeavesBothDiskAndCachedEntryIntact()
    {
        _store.IngestEntry(Digest("One"));
        File.WriteAllText(Path.Combine(_dir, "revisions"), "not a directory");
        Assert.ThrowsAny<IOException>(() => _store.UpdateEntry("digest", e => e.Title = "Unsaved"));
        Assert.Equal("One", _store.GetEntry("digest")!.Title);
        using var reopened = Open();
        Assert.Equal("One", reopened.GetEntry("digest")!.Title);
        Assert.Equal(1, reopened.GetEntry("digest")!.Revision);
    }

    [Fact]
    public void OldestVersionsArePrunedWithoutRenumbering()
    {
        _store.IngestEntry(Digest("One"));
        for (int i = 0; i < EntryStore.RetainedPreviousRevisions + 1; ++i)
            _store.UpdateEntry("digest", e => e.Priority++);
        Assert.Equal(EntryStore.RetainedPreviousRevisions + 1, _store.GetRevisions("digest")!.Count);
        Assert.Null(_store.GetRevision("digest", 1));
        Assert.Equal(1, _store.GetRevision("digest", 2)!.Priority);
    }

    [Fact]
    public void TitleFilter_CannotSelectAnUnrelatedEntryBasedOnOtherFields()
    {
        var wanted = Digest("PR review: fixes");
        var unrelated = Digest("Daily report");
        unrelated.Subtitle = wanted.Title;
        var otherProducer = Digest(wanted.Title);
        otherProducer.Source = "build";
        var only = Assert.Single(EntryFiltering.Apply([wanted, unrelated, otherProducer],
            new FilterCriteria { Type = "DIGEST", Source = "MAIL", TitleContains = "pr REVIEW" }));
        Assert.Same(wanted, only);
    }
}

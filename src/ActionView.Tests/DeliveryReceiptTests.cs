using ActionView.Core.Services;
using Microsoft.Extensions.Logging.Abstractions;

namespace ActionView.Tests;

public sealed class DeliveryReceiptTests
{
    [Fact]
    public void TimeoutRetryAndRejectionAreCorrelatedToTheSubmissionNotTheCard()
    {
        var root = Directory.CreateTempSubdirectory().FullName;
        try
        {
            ConfigLoader.EnsureDirectories(root);
            using var store = new EntryStore(root, NullLogger<EntryStore>.Instance);
            var id = Guid.NewGuid();
            const string raw = """{"id":"one","type":"task","source":"test","title":"A"}""";
            Assert.Equal("queued", SubmissionQueue.Enqueue(root, id, raw).Status);
            SubmissionQueue.Enqueue(root, id, raw);
            Assert.Single(store.ProcessInbox());
            var accepted = SubmissionQueue.Get(root, id)!;
            Assert.Equal(("accepted", "one", 1), (accepted.Status, accepted.EntryId, accepted.Revision));
            store.UpdateEntry("one", e => e.Title = "Human change");
            Assert.Equal(accepted, SubmissionQueue.Enqueue(root, id, raw));
            Assert.Empty(store.ProcessInbox());
            Assert.Throws<InvalidOperationException>(() => SubmissionQueue.Enqueue(root, id, raw + " "));
            var bad = SubmissionQueue.Enqueue(root, Guid.NewGuid(), "{}");
            Assert.Empty(store.ProcessInbox());
            Assert.Equal("rejected", SubmissionQueue.Get(root, bad.SubmissionId)!.Status);
        }
        finally { Directory.Delete(root, true); }
    }
}

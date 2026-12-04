namespace ActionView.Core.Models;

public sealed record BatchArchiveFailure(string Id, string Code, string Message);

public sealed record BatchArchiveResult(int Dismissed, int Total, int Skipped, IReadOnlyList<BatchArchiveFailure> Failures);

using ActionView.Api.Hubs;
using ActionView.Core.Models;
using ActionView.Core.Services;
using Microsoft.AspNetCore.SignalR;

namespace ActionView.Api.Endpoints;

public static class WorkflowEndpoints
{
    public static void MapWorkflowEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("/api/entries/{id}/workflow");
        group.MapGet("", (string id, bool? archived, DateTimeOffset? instance, EntryStore store) => store.ReadWorkflow(id, archived == true, instance) is { } state
            ? Results.Ok(state) : Results.NotFound());
        group.MapPost("", async (string id, WorkInput input, EntryStore store, IHubContext<EntryHub, IEntryHubClient> hub) =>
        {
            var updated = store.SaveInteraction(id, input);
            if (updated is null) return Results.NotFound();
            await hub.Clients.All.EntryUpdated(updated); return Results.Ok(updated);
        });
        group.MapPost("/responses/{responseId:guid}", async (string id, Guid responseId, DateTimeOffset? instance, WorkReport report, EntryStore store,
            IHubContext<EntryHub, IEntryHubClient> hub) =>
        {
            var updated = store.ReportResponse(id, responseId, report, instance);
            if (updated is null) return Results.NotFound();
            if (updated.Status != EntryStatus.Archived) await hub.Clients.All.EntryUpdated(updated);
            return Results.Ok(updated.Workflow!.Responses.Single(r => r.Id == responseId));
        });
    }
}

using System.Reflection;
using ActionView.Core.Models;

namespace ActionView.Api.Endpoints;

public static class ConfigEndpoints
{
    public static void MapConfigEndpoints(this WebApplication app)
    {
        // The SDK stamps the package version (including any prerelease suffix) and,
        // when available, +<git commit> into the API binary's informational version.
        var assembly = typeof(ConfigEndpoints).Assembly;
        var build = assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion
            ?? assembly.GetName().Version!.ToString(3);
        var version = build.Split('+', 2)[0];

        app.MapGet("/api/version", (HttpResponse response) =>
        {
            response.Headers.CacheControl = "no-store";
            return Results.Ok(new { version, informationalVersion = build });
        });

        // Supply the header badge with the existing dashboard bootstrap request.
        app.MapGet("/api/config", (AppConfig config) => Results.Ok(new ClientConfig
        {
            TagMatchMode = config.TagMatchMode,
            ServerVersion = version,
        }));
    }
}

/// <summary>Server defaults and build information used by the dashboard.</summary>
public sealed class ClientConfig
{
    public TagMatchMode TagMatchMode { get; set; }
    public required string ServerVersion { get; init; }
}

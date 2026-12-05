using System.Text;
using System.Text.Json;
using EndpointManagementAgent.Api;
using EndpointManagementAgent.Configuration;
using EndpointManagementAgent.Diagnostics;
using EndpointManagementAgent.Domain;
using Microsoft.Extensions.Configuration;
using Xunit;

namespace EndpointManagementAgent.Tests;

public sealed class DiagnosticContractTests
{
    [Fact]
    public void HeartbeatResponse_Deserializes_NextHeartbeatSeconds_And_PendingDiagnostics()
    {
        const string json = """
            {
              "ok": true,
              "quarantined": false,
              "nextHeartbeatSeconds": 72,
              "pendingDiagnostics": [
                {
                  "id": "diag-001",
                  "diagnosticType": "HEALTH_SNAPSHOT",
                  "requestedAt": "2026-12-05T14:00:00Z"
                }
              ]
            }
            """;

        var parsed = JsonSerializer.Deserialize<HeartbeatResponse>(json, AgentApiClient.SerializerOptions);
        Assert.NotNull(parsed);
        Assert.True(parsed!.Ok);
        Assert.Equal(72, parsed.NextHeartbeatSeconds);
        Assert.NotNull(parsed.PendingDiagnostics);
        Assert.Single(parsed.PendingDiagnostics!);
        Assert.Equal("HEALTH_SNAPSHOT", parsed.PendingDiagnostics![0].DiagnosticType);
    }

    [Fact]
    public void DiagnosticAllowlist_Rejects_Arbitrary_Shell_Commands()
    {
        Assert.Contains("HEALTH_SNAPSHOT", DiagnosticCollector.AllowedDiagnosticTypes);
        Assert.Contains("REFRESH_INVENTORY", DiagnosticCollector.AllowedDiagnosticTypes);
        Assert.Contains("SERVICE_STATUS_CHECK", DiagnosticCollector.AllowedDiagnosticTypes);
        Assert.Contains("EVENT_LOG_SUMMARY", DiagnosticCollector.AllowedDiagnosticTypes);
        Assert.Contains("PATCH_COMPLIANCE_CHECK", DiagnosticCollector.AllowedDiagnosticTypes);
        Assert.Contains("NETWORK_CONNECTIVITY_CHECK", DiagnosticCollector.AllowedDiagnosticTypes);

        Assert.DoesNotContain("EXECUTE_POWERSHELL", DiagnosticCollector.AllowedDiagnosticTypes);
        Assert.DoesNotContain("RUN_SHELL", DiagnosticCollector.AllowedDiagnosticTypes);
    }

    [Fact]
    public void AppsettingsJson_Binds_AllowedJobTypes_Without_Duplicates()
    {
        const string json = """
            {
              "Agent": {
                "Server": {
                  "BaseUrl": "https://endpoint-manager.example.internal/"
                },
                "AllowedJobTypes": [
                  "INSTALL_APPLICATION",
                  "COLLECT_INVENTORY",
                  "REFRESH_SOFTWARE_INVENTORY",
                  "ROTATE_CREDENTIAL"
                ]
              }
            }
            """;

        var config = new ConfigurationManager();
        using var stream = new MemoryStream(Encoding.UTF8.GetBytes(json));
        config.AddJsonStream(stream);

        var bound = config.GetSection(AgentOptions.SectionName).Get<AgentOptions>();
        Assert.NotNull(bound);
        Assert.Equal(4, bound!.AllowedJobTypes.Count);

        var validation = new AgentOptionsValidator().Validate(null, bound);
        Assert.True(validation.Succeeded, validation.FailureMessage);
    }
}

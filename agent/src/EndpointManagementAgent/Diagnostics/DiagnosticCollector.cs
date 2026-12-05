using System.Management;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.ServiceProcess;
using EndpointManagementAgent.Configuration;
using EndpointManagementAgent.Domain;
using EndpointManagementAgent.Inventory;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Microsoft.Win32;

namespace EndpointManagementAgent.Diagnostics;

/// <summary>
/// Strictly allowlisted, read-only diagnostic collector for Windows endpoints.
/// Never executes arbitrary shell commands or PowerShell scripts.
/// </summary>
public sealed class DiagnosticCollector(
    IHardwareInventoryProvider inventoryProvider,
    IOptions<AgentOptions> options,
    ILogger<DiagnosticCollector> logger) : IDiagnosticCollector
{
    public static readonly IReadOnlySet<string> AllowedDiagnosticTypes = new HashSet<string>(StringComparer.Ordinal)
    {
        "REFRESH_INVENTORY",
        "HEALTH_SNAPSHOT",
        "SERVICE_STATUS_CHECK",
        "EVENT_LOG_SUMMARY",
        "PATCH_COMPLIANCE_CHECK",
        "NETWORK_CONNECTIVITY_CHECK",
    };

    private static readonly string[] AllowlistedServices =
    [
        "Dnscache",
        "Netlogon",
        "LanmanWorkstation",
        "wuauserv",
        "MpsSvc",
        "WinRM",
        "EndpointManagementAgent",
    ];

    private readonly AgentOptions _options = options.Value;

    public bool IsSupportedDiagnosticType(string diagnosticType) =>
        !string.IsNullOrWhiteSpace(diagnosticType) && AllowedDiagnosticTypes.Contains(diagnosticType);

    public async Task<DiagnosticReportSubmission> CollectAsync(
        PendingDiagnosticDirective directive,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(directive);

        if (!IsSupportedDiagnosticType(directive.DiagnosticType))
        {
            throw new InvalidOperationException($"Diagnostic type '{directive.DiagnosticType}' is not allowlisted.");
        }

        // Cooperative timeout: synchronous Windows provider calls may not honor cancellation.
        using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeoutCts.CancelAfter(TimeSpan.FromSeconds(45));
        var ct = timeoutCts.Token;

        return directive.DiagnosticType switch
        {
            "REFRESH_INVENTORY" => await CollectRefreshInventorySummaryAsync(directive.Id, ct).ConfigureAwait(false),
            "HEALTH_SNAPSHOT" => await Task.Run(() => CollectHealthSnapshot(directive.Id, ct), ct).ConfigureAwait(false),
            "SERVICE_STATUS_CHECK" => await Task.Run(() => CollectServiceStatuses(directive.Id, ct), ct).ConfigureAwait(false),
            "EVENT_LOG_SUMMARY" => await Task.Run(() => CollectEventLogSummary(directive.Id, ct), ct).ConfigureAwait(false),
            "PATCH_COMPLIANCE_CHECK" => await Task.Run(() => CollectPatchCompliance(directive.Id, ct), ct).ConfigureAwait(false),
            "NETWORK_CONNECTIVITY_CHECK" => await CollectNetworkConnectivityAsync(directive.Id, ct).ConfigureAwait(false),
            _ => throw new InvalidOperationException($"Unsupported diagnostic type '{directive.DiagnosticType}'."),
        };
    }

    private async Task<DiagnosticReportSubmission> CollectRefreshInventorySummaryAsync(
        string requestId,
        CancellationToken cancellationToken)
    {
        var inv = await inventoryProvider.CollectInventoryAsync(cancellationToken).ConfigureAwait(false);
        double? diskUsedPct = null;
        if (inv.DiskTotalBytes is > 0 && inv.DiskFreeBytes is >= 0)
        {
            diskUsedPct = Math.Round((double)(inv.DiskTotalBytes.Value - inv.DiskFreeBytes.Value) / inv.DiskTotalBytes.Value * 100.0, 1);
        }

        return new DiagnosticReportSubmission(
            RequestId: requestId,
            DiagnosticType: "REFRESH_INVENTORY",
            ObservedAt: DateTimeOffset.UtcNow,
            DiskUsedPercent: diskUsedPct,
            SummaryNote: $"Refreshed inventory on {inv.Hostname} ({inv.OperatingSystem}, Domain={inv.DomainStatus}).");
    }

    private DiagnosticReportSubmission CollectHealthSnapshot(string requestId, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        double? cpuPercent = null;
        double? memUsedPercent = null;
        long? memTotalBytes = null;
        double? diskUsedPercent = null;

        try
        {
            using var cpuSearcher = new ManagementObjectSearcher("SELECT LoadPercentage FROM Win32_Processor");
            var loads = new List<double>();
            foreach (var obj in cpuSearcher.Get())
            {
                using (obj)
                {
                    if (double.TryParse(obj["LoadPercentage"]?.ToString(), out var load))
                    {
                        loads.Add(Math.Clamp(load, 0, 100));
                    }
                }
            }
            if (loads.Count > 0)
            {
                cpuPercent = Math.Round(loads.Average(), 1);
            }
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "HEALTH_SNAPSHOT CPU query failed.");
        }

        ct.ThrowIfCancellationRequested();
        try
        {
            using var osSearcher = new ManagementObjectSearcher("SELECT TotalVisibleMemorySize, FreePhysicalMemory FROM Win32_OperatingSystem");
            foreach (var obj in osSearcher.Get())
            {
                using (obj)
                {
                    if (double.TryParse(obj["TotalVisibleMemorySize"]?.ToString(), out var totalKb) &&
                        double.TryParse(obj["FreePhysicalMemory"]?.ToString(), out var freeKb) &&
                        totalKb > 0)
                    {
                        memTotalBytes = (long)(totalKb * 1024);
                        memUsedPercent = Math.Round(Math.Clamp(((totalKb - freeKb) / totalKb) * 100.0, 0, 100), 1);
                    }
                }
            }
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "HEALTH_SNAPSHOT memory query failed.");
        }

        ct.ThrowIfCancellationRequested();
        try
        {
            using var diskSearcher = new ManagementObjectSearcher("SELECT Size, FreeSpace FROM Win32_LogicalDisk WHERE DeviceID='C:'");
            foreach (var obj in diskSearcher.Get())
            {
                using (obj)
                {
                    if (double.TryParse(obj["Size"]?.ToString(), out var size) &&
                        double.TryParse(obj["FreeSpace"]?.ToString(), out var free) &&
                        size > 0)
                    {
                        diskUsedPercent = Math.Round(Math.Clamp(((size - free) / size) * 100.0, 0, 100), 1);
                    }
                }
            }
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "HEALTH_SNAPSHOT disk query failed.");
        }

        return new DiagnosticReportSubmission(
            RequestId: requestId,
            DiagnosticType: "HEALTH_SNAPSHOT",
            ObservedAt: DateTimeOffset.UtcNow,
            CpuPercent: cpuPercent,
            MemoryUsedPercent: memUsedPercent,
            MemoryTotalBytes: memTotalBytes,
            DiskUsedPercent: diskUsedPercent,
            SummaryNote: $"CPU={cpuPercent?.ToString() ?? "N/A"}%, RAM={memUsedPercent?.ToString() ?? "N/A"}%, Disk(C:)={diskUsedPercent?.ToString() ?? "N/A"}%",
            CollectionStatus: cpuPercent is null && memUsedPercent is null && diskUsedPercent is null ? "FAILED" : "COMPLETED");
    }

    private DiagnosticReportSubmission CollectServiceStatuses(string requestId, CancellationToken ct)
    {
        var results = new List<ServiceStatusDiagnosticItem>(AllowlistedServices.Length);
        foreach (var serviceName in AllowlistedServices)
        {
            ct.ThrowIfCancellationRequested();
            try
            {
                using var sc = new ServiceController(serviceName);
                var status = sc.Status switch
                {
                    ServiceControllerStatus.Running => "RUNNING",
                    ServiceControllerStatus.Stopped => "STOPPED",
                    ServiceControllerStatus.Paused => "PAUSED",
                    _ => "UNKNOWN",
                };
                results.Add(new ServiceStatusDiagnosticItem(serviceName, status, sc.StartType.ToString()));
            }
            catch
            {
                results.Add(new ServiceStatusDiagnosticItem(serviceName, "UNKNOWN", "NotInstalledOrInaccessible"));
            }
        }

        return new DiagnosticReportSubmission(
            RequestId: requestId,
            DiagnosticType: "SERVICE_STATUS_CHECK",
            ObservedAt: DateTimeOffset.UtcNow,
            Services: results,
            SummaryNote: $"Audited {results.Count} allowlisted Windows services (read-only).");
    }

    private DiagnosticReportSubmission CollectEventLogSummary(string requestId, CancellationToken ct)
    {
        const int windowHours = 24;
        var sinceDmtf = ManagementDateTimeConverter.ToDmtfDateTime(DateTime.UtcNow.AddHours(-windowHours));
        var sysErrors = 0;
        var sysWarnings = 0;
        var appErrors = 0;
        var unexpectedShutdowns = 0;
        var eventCounts = new Dictionary<int, int>();

        try
        {
            // Read only event metadata codes and levels (never event message strings containing user/machine secrets)
            var query = $"SELECT Logfile, EventCode, EventType FROM Win32_NTLogEvent WHERE (Logfile='System' OR Logfile='Application') AND TimeGenerated >= '{sinceDmtf}' AND (EventType=1 OR EventType=2)";
            using var searcher = new ManagementObjectSearcher(query);
            var inspected = 0;
            foreach (var obj in searcher.Get())
            {
                using (obj)
                {
                    ct.ThrowIfCancellationRequested();
                    if (++inspected > 2000)
                        return new DiagnosticReportSubmission(requestId, "EVENT_LOG_SUMMARY", DateTimeOffset.UtcNow,
                            SummaryNote: "Event log result truncated; complete counts unavailable.", CollectionStatus: "FAILED");

                    var logfile = obj["Logfile"]?.ToString() ?? string.Empty;
                    _ = int.TryParse(obj["EventType"]?.ToString(), out var eventType);
                    _ = int.TryParse(obj["EventCode"]?.ToString(), out var eventCode);

                    if (logfile.Equals("System", StringComparison.OrdinalIgnoreCase))
                    {
                        if (eventType == 1) sysErrors++;
                        else if (eventType == 2) sysWarnings++;
                        if (eventCode is 41 or 6008) unexpectedShutdowns++;
                    }
                    else if (logfile.Equals("Application", StringComparison.OrdinalIgnoreCase) && eventType == 1)
                    {
                        appErrors++;
                    }

                    if (eventCode > 0)
                    {
                        eventCounts[eventCode] = eventCounts.TryGetValue(eventCode, out var cur) ? cur + 1 : 1;
                    }
                }
            }
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "EVENT_LOG_SUMMARY WMI query failed or timed out.");
            return new DiagnosticReportSubmission(requestId, "EVENT_LOG_SUMMARY", DateTimeOffset.UtcNow,
                SummaryNote: "Event log data unavailable; no zero-error assertion made.", CollectionStatus: "FAILED");
        }

        var topIds = eventCounts
            .OrderByDescending(kv => kv.Value)
            .Take(10)
            .Select(kv => kv.Key)
            .ToArray();

        return new DiagnosticReportSubmission(
            RequestId: requestId,
            DiagnosticType: "EVENT_LOG_SUMMARY",
            ObservedAt: DateTimeOffset.UtcNow,
            EventLogSummary: new EventLogSummaryDiagnostic(
                WindowHours: windowHours,
                SystemErrors: sysErrors,
                SystemWarnings: sysWarnings,
                ApplicationErrors: appErrors,
                UnexpectedShutdowns: unexpectedShutdowns,
                TopEventIds: topIds),
            SummaryNote: $"24h summary: SysErr={sysErrors}, SysWarn={sysWarnings}, AppErr={appErrors}, UnexpectedShutdowns={unexpectedShutdowns}");
    }

    private DiagnosticReportSubmission CollectPatchCompliance(string requestId, CancellationToken ct)
    {
        var rebootRequired = false;
        DateTimeOffset? latestInstall = null;

        try
        {
            using var wuReboot = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired");
            using var cbsReboot = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending");
            rebootRequired = wuReboot != null || cbsReboot != null;
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "PATCH_COMPLIANCE_CHECK registry inspection warning.");
        }

        try
        {
            using var qfeSearcher = new ManagementObjectSearcher("SELECT InstalledOn FROM Win32_QuickFixEngineering");
            var count = 0;
            foreach (var obj in qfeSearcher.Get())
            {
                using (obj)
                {
                    ct.ThrowIfCancellationRequested();
                    if (++count > 500) break;
                    var raw = obj["InstalledOn"]?.ToString()?.Trim();
                    if (DateTimeOffset.TryParse(raw, out var parsed) && (!latestInstall.HasValue || parsed > latestInstall.Value))
                    {
                        latestInstall = parsed;
                    }
                }
            }
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "PATCH_COMPLIANCE_CHECK QFE query warning.");
        }

        // Installed hotfix history does not prove missing-update compliance.
        var state = rebootRequired ? "REBOOT_REQUIRED" : "UNKNOWN";

        return new DiagnosticReportSubmission(
            RequestId: requestId,
            DiagnosticType: "PATCH_COMPLIANCE_CHECK",
            ObservedAt: DateTimeOffset.UtcNow,
            PatchCompliance: new PatchComplianceDiagnostic(
                PendingCriticalCount: null,
                PendingOptionalCount: null,
                RebootRequired: rebootRequired,
                LastInstalledAt: latestInstall?.ToString("O"),
                ComplianceState: state),
            SummaryNote: $"State={state}, RebootRequired={rebootRequired}, LatestQFE={latestInstall?.ToString("yyyy-MM-dd") ?? "Unknown"}");
    }

    private async Task<DiagnosticReportSubmission> CollectNetworkConnectivityAsync(
        string requestId,
        CancellationToken ct)
    {
        var checks = new List<ConnectivityCheckDiagnosticItem>();

        // 1. Verify Management Server TCP reachability
        if (Uri.TryCreate(_options.Server.BaseUrl, UriKind.Absolute, out var serverUri))
        {
            var host = serverUri.Host;
            var port = serverUri.Port;
            var checkType = "TCP"; // A TCP handshake does not verify TLS or DNS service health.
            var sw = System.Diagnostics.Stopwatch.StartNew();
            try
            {
                using var tcp = new TcpClient();
                await tcp.ConnectAsync(host, port, ct).ConfigureAwait(false);
                sw.Stop();
                checks.Add(new ConnectivityCheckDiagnosticItem(
                    Target: $"{host}:{port}",
                    CheckType: checkType,
                    Reachable: true,
                    LatencyMs: (int)sw.ElapsedMilliseconds,
                    Detail: "TCP handshake succeeded."));
            }
            catch (Exception ex)
            {
                sw.Stop();
                checks.Add(new ConnectivityCheckDiagnosticItem(
                    Target: $"{host}:{port}",
                    CheckType: checkType,
                    Reachable: false,
                    LatencyMs: (int)sw.ElapsedMilliseconds,
                    Detail: ex.Message.Length > 180 ? ex.Message[..180] : ex.Message));
            }
        }

        // 2. Verify active NIC default gateway ICMP reachability (bounded to first 3 gateways)
        var gateways = NetworkInterface.GetAllNetworkInterfaces()
            .Where(n => n.OperationalStatus == OperationalStatus.Up && n.NetworkInterfaceType != NetworkInterfaceType.Loopback)
            .SelectMany(n => n.GetIPProperties().GatewayAddresses)
            .Select(g => g.Address.ToString())
            .Where(a => !string.IsNullOrWhiteSpace(a) && a.Contains('.'))
            .Distinct()
            .Take(3)
            .ToArray();

        foreach (var gw in gateways)
        {
            ct.ThrowIfCancellationRequested();
            try
            {
                using var ping = new Ping();
                var reply = await ping.SendPingAsync(gw, 1500).ConfigureAwait(false);
                checks.Add(new ConnectivityCheckDiagnosticItem(
                    Target: gw,
                    CheckType: "ICMP",
                    Reachable: reply.Status == IPStatus.Success,
                    LatencyMs: reply.Status == IPStatus.Success ? (int)reply.RoundtripTime : null,
                    Detail: reply.Status.ToString()));
            }
            catch (Exception ex)
            {
                checks.Add(new ConnectivityCheckDiagnosticItem(
                    Target: gw,
                    CheckType: "ICMP",
                    Reachable: false,
                    LatencyMs: null,
                    Detail: ex.Message));
            }
        }

        return new DiagnosticReportSubmission(
            RequestId: requestId,
            DiagnosticType: "NETWORK_CONNECTIVITY_CHECK",
            ObservedAt: DateTimeOffset.UtcNow,
            ConnectivityChecks: checks,
            SummaryNote: $"Verified {checks.Count} allowlisted endpoint connectivity probe(s).");
    }
}

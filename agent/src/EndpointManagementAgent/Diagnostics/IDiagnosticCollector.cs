using EndpointManagementAgent.Domain;

namespace EndpointManagementAgent.Diagnostics;

public interface IDiagnosticCollector
{
    bool IsSupportedDiagnosticType(string diagnosticType);

    Task<DiagnosticReportSubmission> CollectAsync(
        PendingDiagnosticDirective directive,
        CancellationToken cancellationToken);
}

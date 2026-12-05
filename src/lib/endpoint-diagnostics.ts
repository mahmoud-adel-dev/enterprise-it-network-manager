/**
 * Strict allowlisted Endpoint Diagnostic & Maintenance definitions.
 * Zero arbitrary remote shell or unvalidated command execution.
 */

export const ALLOWED_DIAGNOSTIC_TYPES = [
  'REFRESH_INVENTORY',
  'HEALTH_SNAPSHOT',
  'SERVICE_STATUS_CHECK',
  'EVENT_LOG_SUMMARY',
  'PATCH_COMPLIANCE_CHECK',
  'NETWORK_CONNECTIVITY_CHECK',
] as const;

export type DiagnosticType = (typeof ALLOWED_DIAGNOSTIC_TYPES)[number];

export interface DiagnosticCatalogItem {
  type: DiagnosticType;
  label: string;
  description: string;
  requiresMaintenanceWindow: boolean;
  disruptive: boolean;
}

export const DIAGNOSTIC_CATALOG: Record<DiagnosticType, DiagnosticCatalogItem> = {
  REFRESH_INVENTORY: {
    type: 'REFRESH_INVENTORY',
    label: 'On-Demand Hardware & Software Inventory',
    description: 'Triggers an immediate signed Agent inventory collection pass without restarting services.',
    requiresMaintenanceWindow: false,
    disruptive: false,
  },
  HEALTH_SNAPSHOT: {
    type: 'HEALTH_SNAPSHOT',
    label: 'CPU, Memory & Disk Health Snapshot',
    description: 'Collects current CPU utilization, RAM consumption, disk usage, and uptime telemetry.',
    requiresMaintenanceWindow: false,
    disruptive: false,
  },
  SERVICE_STATUS_CHECK: {
    type: 'SERVICE_STATUS_CHECK',
    label: 'Core Windows Services Audit',
    description: 'Inspects fixed read-only status of Dnscache, Netlogon, LanmanWorkstation, wuauserv, MpsSvc, WinRM.',
    requiresMaintenanceWindow: false,
    disruptive: false,
  },
  EVENT_LOG_SUMMARY: {
    type: 'EVENT_LOG_SUMMARY',
    label: 'Windows Event Log Error Summary (24h)',
    description: 'Summarizes critical/error counts & event IDs from System and Application logs.',
    requiresMaintenanceWindow: false,
    disruptive: false,
  },
  PATCH_COMPLIANCE_CHECK: {
    type: 'PATCH_COMPLIANCE_CHECK',
    label: 'Windows Update & Patch Compliance',
    description: 'Reports installed hotfix history and reboot indicators. Missing updates remain unknown without an authoritative update source.',
    requiresMaintenanceWindow: false,
    disruptive: false,
  },
  NETWORK_CONNECTIVITY_CHECK: {
    type: 'NETWORK_CONNECTIVITY_CHECK',
    label: 'LAN Gateway, DNS & Domain Controller Reachability',
    description: 'Reports bounded network connectivity checks. TCP reachability does not prove TLS, DNS or domain authentication.',
    requiresMaintenanceWindow: false,
    disruptive: false,
  },
};

export interface DisruptiveOperationGate {
  action: 'ISOLATE_NETWORK' | 'RESTORE_NETWORK' | 'BLOCK_DEVICE' | 'REMOTE_LOCK' | 'REMOTE_REBOOT';
  available: boolean;
  reason: string;
  prerequisiteChecklist: string[];
}

export const DISRUPTIVE_OPERATION_GATES: DisruptiveOperationGate[] = [
  {
    action: 'ISOLATE_NETWORK',
    available: false,
    reason: 'Disabled in safety build pending validated Windows Firewall recovery test harness.',
    prerequisiteChecklist: [
      'Signed Agent v2 firewall rollback timer verified',
      'Out-of-band / physical access recovery verified',
      'Approved incident ticket + two-person confirmation',
    ],
  },
  {
    action: 'REMOTE_REBOOT',
    available: false,
    reason: 'Disabled until Agent shutdown countdown + grace-period cancellation + BitLocker pre-boot checks are lab-verified.',
    prerequisiteChecklist: [
      'Approved maintenance window active',
      'User notification & grace countdown tested on Windows 10/11',
      'Post-reboot heartbeat verification test passed',
    ],
  },
  {
    action: 'REMOTE_LOCK',
    available: false,
    reason: 'Disabled until WTSDisconnectSession/LockWorkStation Agent executor passes interactive session tests.',
    prerequisiteChecklist: [
      'Validated interactive user session handle verification in C# Agent',
      'Audit event verification complete',
    ],
  },
];

export interface DiagnosticReportPayload {
  requestId?: string;
  diagnosticType: DiagnosticType;
  observedAt: string;
  cpuPercent?: number;
  memoryUsedPercent?: number;
  memoryTotalBytes?: number;
  diskUsedPercent?: number;
  services?: Array<{ name: string; status: 'RUNNING' | 'STOPPED' | 'PAUSED' | 'UNKNOWN'; startType?: string }>;
  eventLogSummary?: {
    windowHours: number;
    systemErrors: number;
    systemWarnings: number;
    applicationErrors: number;
    unexpectedShutdowns: number;
    topEventIds: number[];
  };
  patchCompliance?: {
    pendingCriticalCount: number | null;
    pendingOptionalCount: number | null;
    rebootRequired: boolean;
    lastInstalledAt?: string;
    complianceState: 'COMPLIANT' | 'UPDATES_PENDING' | 'REBOOT_REQUIRED' | 'UNKNOWN';
  };
  connectivityChecks?: Array<{
    target: string;
    checkType: 'ICMP' | 'DNS' | 'TCP_389' | 'TCP_636' | 'HTTPS' | 'TCP';
    reachable: boolean;
    latencyMs?: number;
    detail?: string;
  }>;
  summaryNote?: string;
  collectionStatus?: 'COMPLETED' | 'FAILED';
}

export function isAllowedDiagnosticType(value: unknown): value is DiagnosticType {
  return typeof value === 'string' && (ALLOWED_DIAGNOSTIC_TYPES as readonly string[]).includes(value);
}

export function validateDiagnosticPayload(raw: unknown): { ok: true; value: DiagnosticReportPayload } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'Diagnostic payload must be a JSON object.' };
  }
  const obj = raw as Record<string, unknown>;
  if (!isAllowedDiagnosticType(obj['diagnosticType'])) {
    return { ok: false, error: 'Unsupported or unallowlisted diagnosticType.' };
  }
  if (typeof obj['requestId'] !== 'string' || !obj['requestId'].trim() || obj['requestId'].length > 64) {
    return { ok: false, error: 'A valid diagnostic requestId is required.' };
  }
  if (typeof obj['observedAt'] !== 'string') return { ok: false, error: 'observedAt is required.' };
  if (obj['collectionStatus'] !== undefined && !['COMPLETED', 'FAILED'].includes(String(obj['collectionStatus']))) return { ok: false, error: 'Invalid collectionStatus.' };
  const observedAt = obj['observedAt'];
  const parsedDate = Date.parse(observedAt);
  if (Number.isNaN(parsedDate)) {
    return { ok: false, error: 'Invalid observedAt timestamp.' };
  }

  const clampPct = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v * 10) / 10)) : undefined;

  const services = Array.isArray(obj['services'])
    ? obj['services'].slice(0, 50).map((s) => {
        const item = (s ?? {}) as Record<string, unknown>;
        const rawStatus = String(item['status'] ?? 'UNKNOWN').toUpperCase();
        const status = (['RUNNING', 'STOPPED', 'PAUSED'].includes(rawStatus) ? rawStatus : 'UNKNOWN') as
          | 'RUNNING'
          | 'STOPPED'
          | 'PAUSED'
          | 'UNKNOWN';
        return {
          name: String(item['name'] ?? 'unknown').slice(0, 64),
          status,
          startType: typeof item['startType'] === 'string' ? item['startType'].slice(0, 32) : undefined,
        };
      })
    : undefined;

  const connectivityChecks = Array.isArray(obj['connectivityChecks'])
    ? obj['connectivityChecks'].slice(0, 30).map((c) => {
        const item = (c ?? {}) as Record<string, unknown>;
        const rawType = String(item['checkType'] ?? 'HTTPS').toUpperCase();
        const checkType = (['ICMP', 'DNS', 'TCP_389', 'TCP_636', 'HTTPS', 'TCP'].includes(rawType) ? rawType : 'HTTPS') as
          | 'ICMP'
          | 'DNS'
          | 'TCP_389'
          | 'TCP_636'
          | 'HTTPS'
          | 'TCP';
        return {
          target: String(item['target'] ?? '').slice(0, 128),
          checkType,
          reachable: item['reachable'] === true,
          latencyMs: typeof item['latencyMs'] === 'number' && Number.isFinite(item['latencyMs']) ? Math.max(0, Math.round(item['latencyMs'])) : undefined,
          detail: typeof item['detail'] === 'string' ? item['detail'].slice(0, 256) : undefined,
        };
      })
    : undefined;

  const rawEvent = obj['eventLogSummary'] as Record<string, unknown> | undefined;
  const eventLogSummary =
    rawEvent && typeof rawEvent === 'object'
      ? {
          windowHours: Math.max(1, Math.min(168, Number(rawEvent['windowHours'] ?? 24) || 24)),
          systemErrors: Math.max(0, Number(rawEvent['systemErrors'] ?? 0) || 0),
          systemWarnings: Math.max(0, Number(rawEvent['systemWarnings'] ?? 0) || 0),
          applicationErrors: Math.max(0, Number(rawEvent['applicationErrors'] ?? 0) || 0),
          unexpectedShutdowns: Math.max(0, Number(rawEvent['unexpectedShutdowns'] ?? 0) || 0),
          topEventIds: Array.isArray(rawEvent['topEventIds'])
            ? rawEvent['topEventIds'].slice(0, 10).map((n) => Number(n)).filter((n) => Number.isFinite(n))
            : [],
        }
      : undefined;

  const rawPatch = obj['patchCompliance'] as Record<string, unknown> | undefined;
  const patchCompliance =
    rawPatch && typeof rawPatch === 'object'
      ? {
          // QFE-based agents do not determine missing updates. Do not promote legacy false-zero counts.
          pendingCriticalCount: null,
          pendingOptionalCount: null,
          rebootRequired: rawPatch['rebootRequired'] === true,
          lastInstalledAt: typeof rawPatch['lastInstalledAt'] === 'string' ? rawPatch['lastInstalledAt'].slice(0, 64) : undefined,
          complianceState: (rawPatch['rebootRequired'] === true ? 'REBOOT_REQUIRED' : 'UNKNOWN') as 'REBOOT_REQUIRED' | 'UNKNOWN',
        }
      : undefined;

  return {
    ok: true,
    value: {
      requestId: typeof obj['requestId'] === 'string' ? obj['requestId'].slice(0, 64) : undefined,
      diagnosticType: obj['diagnosticType'],
      observedAt: new Date(parsedDate).toISOString(),
      cpuPercent: clampPct(obj['cpuPercent']),
      memoryUsedPercent: clampPct(obj['memoryUsedPercent']),
      memoryTotalBytes:
        typeof obj['memoryTotalBytes'] === 'number' && Number.isFinite(obj['memoryTotalBytes'])
          ? Math.max(0, obj['memoryTotalBytes'])
          : undefined,
      diskUsedPercent: clampPct(obj['diskUsedPercent']),
      services,
      eventLogSummary,
      patchCompliance,
      connectivityChecks,
      summaryNote: typeof obj['summaryNote'] === 'string' ? obj['summaryNote'].slice(0, 500) : undefined,
      collectionStatus: obj['collectionStatus'] === 'FAILED' ? 'FAILED' : 'COMPLETED',
    },
  };
}

/** Accept only results for an assigned, nonterminal request of the same device and type. */
export function validateDiagnosticCorrelation(
  request: { id: string; deviceId: string; diagnosticType: string; status: string; requestedAt: number } | null | undefined,
  deviceId: string, payload: DiagnosticReportPayload, now = Date.now(),
): boolean {
  const observed = Date.parse(payload.observedAt);
  return Boolean(request && request.id === payload.requestId && request.deviceId === deviceId &&
    request.diagnosticType === payload.diagnosticType && ['PENDING', 'DISPATCHED'].includes(request.status) &&
    Number.isFinite(observed) && observed >= request.requestedAt - 120_000 && observed <= now + 120_000);
}

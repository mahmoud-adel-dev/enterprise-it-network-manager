import { domainReadiness } from './domain-readiness';
import { assessWindowsCompatibility } from './windows-compat';

export const DOMAIN_ENROLLMENT_LIFECYCLE_STATES = [
  'DISCOVERED',
  'UNMANAGED',
  'INELIGIBLE',
  'PREFLIGHT_FAILED',
  'READY_FOR_APPROVAL',
  'APPROVED',
  'ENROLLMENT_PENDING',
  'AWAITING_RESTART',
  'AWAITING_VERIFICATION',
  'VERIFIED',
  'FAILED',
  'RECOVERY_REQUIRED',
] as const;

export type DomainEnrollmentLifecycleState = (typeof DOMAIN_ENROLLMENT_LIFECYCLE_STATES)[number];

const ENROLLMENT_LIFECYCLE_TRANSITIONS: Record<DomainEnrollmentLifecycleState, ReadonlySet<DomainEnrollmentLifecycleState>> = {
  DISCOVERED: new Set(['UNMANAGED', 'INELIGIBLE', 'PREFLIGHT_FAILED', 'READY_FOR_APPROVAL']),
  UNMANAGED: new Set(['INELIGIBLE', 'PREFLIGHT_FAILED', 'READY_FOR_APPROVAL']),
  INELIGIBLE: new Set(['PREFLIGHT_FAILED', 'READY_FOR_APPROVAL']),
  PREFLIGHT_FAILED: new Set(['READY_FOR_APPROVAL', 'INELIGIBLE']),
  READY_FOR_APPROVAL: new Set(['APPROVED', 'PREFLIGHT_FAILED', 'INELIGIBLE']),
  APPROVED: new Set(['ENROLLMENT_PENDING', 'FAILED']),
  ENROLLMENT_PENDING: new Set(['AWAITING_RESTART', 'AWAITING_VERIFICATION', 'FAILED', 'RECOVERY_REQUIRED']),
  AWAITING_RESTART: new Set(['AWAITING_VERIFICATION', 'FAILED', 'RECOVERY_REQUIRED']),
  AWAITING_VERIFICATION: new Set(['VERIFIED', 'FAILED', 'RECOVERY_REQUIRED']),
  VERIFIED: new Set([]),
  FAILED: new Set(['READY_FOR_APPROVAL', 'RECOVERY_REQUIRED']),
  RECOVERY_REQUIRED: new Set(['READY_FOR_APPROVAL', 'FAILED']),
};

export function canTransitionEnrollmentLifecycleState(
  from: DomainEnrollmentLifecycleState,
  to: DomainEnrollmentLifecycleState,
): boolean {
  return ENROLLMENT_LIFECYCLE_TRANSITIONS[from]?.has(to) ?? false;
}

export interface EnrollmentJobSnapshot {
  id: string;
  status: string;
  createdAt: Date;
  errorMessage?: string | null;
}

export function resolveDeviceEnrollmentLifecycleState(params: {
  device: EnrollmentDeviceInput;
  adConfig: AdConfigSnapshot | null;
  adComputers?: AdComputerRecord[];
  latestJob?: EnrollmentJobSnapshot | null;
  now?: number;
}): {
  state: DomainEnrollmentLifecycleState;
  detail: string;
  preflight: DomainPreflightAssessment | null;
} {
  const now = params.now ?? Date.now();
  const { device, latestJob } = params;
  const compat = assessWindowsCompatibility(device.operatingSystem, device.operatingSystemEdition);

  if (device.domainStatus === 'DOMAIN_JOINED') {
    if (latestJob?.status === 'VERIFIED_MANUAL') {
      return {
        state: 'VERIFIED',
        detail: `Verified domain join to ${device.domainName ?? 'AD'} with post-restart confirmation.`,
        preflight: null,
      };
    }
    return {
      state: latestJob?.status === 'FAILED' ? 'RECOVERY_REQUIRED' : 'AWAITING_VERIFICATION',
      detail: `Endpoint reports DOMAIN_JOINED (${device.domainName ?? 'unknown domain'}); correlate fresh AD sync & verify Secure Channel.`,
      preflight: null,
    };
  }

  if (latestJob) {
    if (latestJob.status === 'FAILED') {
      return {
        state: device.managementStatus === 'QUARANTINED' ? 'RECOVERY_REQUIRED' : 'FAILED',
        detail: latestJob.errorMessage || 'Enrollment request failed; review recovery checklist.',
        preflight: null,
      };
    }
    if (latestJob.status === 'AWAITING_MANUAL_JOIN' || latestJob.status === 'PENDING' || latestJob.status === 'APPROVED') {
      const hasRebootedSinceRequest = Boolean(
        device.lastBootAt && device.lastBootAt.getTime() > latestJob.createdAt.getTime(),
      );
      if (latestJob.status === 'APPROVED') {
        return {
          state: 'APPROVED',
          detail: 'Change request approved; awaiting operator execution via Local-DomainEnrollment.ps1 or corporate provisioning tool.',
          preflight: null,
        };
      }
      if (hasRebootedSinceRequest) {
        return {
          state: 'AWAITING_VERIFICATION',
          detail: 'Post-request reboot observed; run AD sync and complete two-person Secure Channel verification.',
          preflight: null,
        };
      }
      return {
        state: 'ENROLLMENT_PENDING',
        detail: 'Manual enrollment approved/queued; execute Local-DomainEnrollment.ps1 during maintenance window and restart host.',
        preflight: null,
      };
    }
    if (latestJob.status === 'RESTART_REQUIRED' || latestJob.status === 'WAITING_FOR_RECONNECT') {
      return {
        state: 'AWAITING_RESTART',
        detail: 'Domain join executed; awaiting Windows restart and live Agent reconnection.',
        preflight: null,
      };
    }
    if (latestJob.status === 'VERIFYING') {
      return {
        state: 'AWAITING_VERIFICATION',
        detail: 'Awaiting post-restart inventory, AD object OU match, and Secure Channel verification.',
        preflight: null,
      };
    }
  }

  if (!device.agentInstalled) {
    return {
      state: device.managementStatus === 'DISCOVERED' ? 'DISCOVERED' : 'UNMANAGED',
      detail: 'Passive network observation only; no authenticated .NET 8 Agent enrolled.',
      preflight: null,
    };
  }

  if (device.approvalStatus !== 'APPROVED' || device.managementStatus !== 'MANAGED') {
    return {
      state: 'UNMANAGED',
      detail: `Agent enrolled (${device.approvalStatus}/${device.managementStatus}), pending IT approval before AD workflows.`,
      preflight: null,
    };
  }

  if (compat.tier === 'HOME_EDITION_BLOCKED' || compat.tier === 'LEGACY_WINDOWS_7' || compat.tier === 'SERVER_INFRA') {
    return {
      state: 'INELIGIBLE',
      detail: compat.warnings.join(' ') || `OS tier ${compat.tier} is ineligible for standard workstation domain enrollment.`,
      preflight: null,
    };
  }

  const preflight = evaluateDomainEnrollmentPreflight({
    device,
    adConfig: params.adConfig,
    adComputers: params.adComputers,
    maintenanceWindow: 'PRELIMINARY-CHECK',
    recoveryConfirmed: true,
    now,
  });

  if (!preflight.eligible) {
    return {
      state: 'PREFLIGHT_FAILED',
      detail: preflight.blockers.join(' '),
      preflight,
    };
  }

  return {
    state: 'READY_FOR_APPROVAL',
    detail: 'All preflight checks passed; ready for maintenance-window change request and independent approval.',
    preflight,
  };
}

export function getEnrollmentExternalIntegrationRequirements() {
  return {
    agentArchitectureConstraint:
      'The compiled .NET 8 Windows Agent deliberately excludes Add-Computer / Domain Join / arbitrary PowerShell execution handlers so compromised management keys cannot mass-join or pivot across AD.',
    supportedExecutionMechanisms: [
      'Local Authorized Execution: scripts/Local-DomainEnrollment.ps1 run interactively by IT with delegated OU credentials + change ticket.',
      'External Enterprise Provisioning (Optional): Microsoft Intune / Autopilot Hybrid Join or MECM / WinRM Constrained JEA Endpoint holding delegated OU Create/Delete Computer permissions.',
    ],
    verificationMechanismInPlatform:
      'Platform tracks AD readiness, computer-name conflicts, maintenance windows, post-restart boot timestamp (lastBootAt), fresh Agent domainStatus=DOMAIN_JOINED inventory, synced AD computer DN match, and two-person Secure Channel attestation.',
  };
}

export interface PreflightCheckItem {
  key:
    | 'IDENTITY_VERIFIED'
    | 'AUTHORIZATION_APPROVED'
    | 'HEARTBEAT_FRESH'
    | 'INVENTORY_CURRENT'
    | 'WORKGROUP_CONFIRMED'
    | 'WINDOWS_EDITION_COMPATIBLE'
    | 'COMPUTER_NAME_UNIQUE'
    | 'AD_CONFIG_AND_DNS_READY'
    | 'DELEGATED_SERVICE_ACCOUNT'
    | 'MAINTENANCE_WINDOW_AND_RECOVERY';
  label: string;
  passed: boolean;
  severity: 'BLOCKER' | 'WARNING' | 'INFO';
  detail: string;
}

export interface DomainPreflightAssessment {
  eligible: boolean;
  blockers: string[];
  warnings: string[];
  checks: PreflightCheckItem[];
  recommendedPath: 'AUTOMATED_PILOT_ELIGIBLE' | 'MANUAL_LOCAL_IT_WINDOWS7' | 'UNSUPPORTED_HOME_EDITION' | 'NOT_READY';
  recoverySteps: string[];
}

export interface EnrollmentDeviceInput {
  id: string;
  hostname: string;
  fqdn?: string | null;
  ipAddress: string | null;
  macAddress: string | null;
  deviceUuid?: string | null;
  agentInstalled: boolean;
  approvalStatus: string;
  managementStatus: string;
  onlineStatus: string;
  lastSeenAt: Date | null;
  lastInventoryAt: Date | null;
  lastBootAt?: Date | null;
  domainStatus: string;
  domainName: string | null;
  operatingSystem: string | null;
  operatingSystemEdition: string | null;
}

export interface AdConfigSnapshot {
  enabled: boolean;
  domainFqdn: string | null;
  dcHost: string | null;
  computerOu: string | null;
  bindUsername: string | null;
  useLdaps?: boolean;
}

export interface AdComputerRecord {
  samAccountName: string;
  dnsHostname: string | null;
  distinguishedName: string;
  enabled: boolean;
  correlatedDeviceId: string | null;
  lastSyncAt: Date;
}

const VALID_NETBIOS_REGEX = /^[A-Za-z0-9][A-Za-z0-9-]{0,14}$/;

export function buildDomainRecoveryProcedure(
  hostname: string,
  domainFqdn: string | null,
  targetOu: string | null,
): string[] {
  const safeHost = hostname || 'ENDPOINT';
  const safeDomain = domainFqdn || 'corp.example.com';
  const safeOu = targetOu || 'OU=Workstations,DC=corp,DC=example,DC=com';
  return [
    `1. Confirm cached local Administrator account (non-domain) is active on ${safeHost} prior to domain join and restart.`,
    `2. Verify DNS SRV records before joining: Resolve-DnsName _ldap._tcp.dc._msdcs.${safeDomain} -Type SRV.`,
    `3. After approved maintenance-window reboot, verify Secure Channel as Administrator: Test-ComputerSecureChannel -Verbose.`,
    `4. If trust relationship fails after reboot, repair locally via Reset-ComputerMachinePassword or Remove-Computer fallback using cached local Admin.`,
    `5. Verify single enabled computer object exists in AD under ${safeOu} and agent reconnects via heartbeat with domainStatus=DOMAIN_JOINED.`,
  ];
}

export function evaluateDomainEnrollmentPreflight(params: {
  device: EnrollmentDeviceInput;
  adConfig: AdConfigSnapshot | null;
  adComputers?: AdComputerRecord[];
  maintenanceWindow?: string | null;
  recoveryConfirmed?: boolean;
  now?: number;
}): DomainPreflightAssessment {
  const now = params.now ?? Date.now();
  const { device, adConfig } = params;
  const compat = assessWindowsCompatibility(device.operatingSystem, device.operatingSystemEdition);
  const readinessIssues = domainReadiness(device, now);
  const norm = (v: string | null | undefined) => v?.trim().toLowerCase().replace(/\.$/, '') ?? '';

  const checks: PreflightCheckItem[] = [];

  // 1. Identity & Enrollment
  const identityOk = Boolean(device.agentInstalled && (device.deviceUuid || device.macAddress));
  checks.push({
    key: 'IDENTITY_VERIFIED',
    label: 'Authenticated Endpoint Identity',
    passed: identityOk,
    severity: 'BLOCKER',
    detail: identityOk
      ? `Verified `.concat(`Agent + hardware identifier (${device.macAddress ?? device.deviceUuid})`)
      : 'LAN discovery alone does not prove endpoint identity; deploy and approve the .NET 8 Agent first.',
  });

  // 2. Authorization
  const authOk = device.approvalStatus === 'APPROVED' && device.managementStatus === 'MANAGED';
  checks.push({
    key: 'AUTHORIZATION_APPROVED',
    label: 'Administrative Authorization',
    passed: authOk,
    severity: 'BLOCKER',
    detail: authOk
      ? 'Endpoint is APPROVED and under MANAGED corporate control.'
      : `Endpoint is ${device.approvalStatus}/${device.managementStatus}; IT admin approval is required.`,
  });

  // 3. Heartbeat & Inventory freshness
  const hbOk =
    device.onlineStatus === 'ONLINE' &&
    Boolean(device.lastSeenAt && now - device.lastSeenAt.getTime() <= 180_000 && device.lastSeenAt.getTime() <= now);
  checks.push({
    key: 'HEARTBEAT_FRESH',
    label: 'Live Heartbeat Connectivity (<= 3 min)',
    passed: hbOk,
    severity: 'BLOCKER',
    detail: hbOk ? 'Fresh agent heartbeat observed.' : 'No live heartbeat within the last 3 minutes.',
  });

  const invOk = Boolean(
    device.lastInventoryAt &&
      now - device.lastInventoryAt.getTime() <= 7 * 3600_000 &&
      device.lastInventoryAt.getTime() <= now,
  );
  checks.push({
    key: 'INVENTORY_CURRENT',
    label: 'Recent Hardware/OS Inventory (<= 7 hr)',
    passed: invOk,
    severity: 'BLOCKER',
    detail: invOk ? 'Current hardware & OS telemetry present.' : 'Refresh endpoint inventory before enrollment.',
  });

  // 4. Domain membership compliance
  const wgOk = device.domainStatus === 'WORKGROUP';
  checks.push({
    key: 'WORKGROUP_CONFIRMED',
    label: 'Current Workgroup Compliance State',
    passed: wgOk,
    severity: 'BLOCKER',
    detail: wgOk
      ? 'Endpoint reports WORKGROUP status; eligible for domain join.'
      : `Current domain status is ${device.domainStatus}; only confirmed WORKGROUP hosts may be enrolled.`,
  });

  // 5. Windows Edition Compatibility
  const winOk = compat.adJoinCapable && compat.agentCompatible;
  checks.push({
    key: 'WINDOWS_EDITION_COMPATIBLE',
    label: 'Windows Edition Compatibility',
    passed: winOk,
    severity: 'BLOCKER',
    detail: winOk
      ? `${compat.tier} (${device.operatingSystemEdition ?? 'Verified edition'}) supports AD join.`
      : compat.warnings.join(' ') || `Incompatible tier: ${compat.tier}`,
  });

  // 6. Computer-name syntax & AD conflict detection
  const hostValid = VALID_NETBIOS_REGEX.test(device.hostname);
  const existingMatches = (params.adComputers ?? []).filter(
    (c) =>
      norm(c.samAccountName.replace(/\$$/, '')) === norm(device.hostname) ||
      (c.dnsHostname && adConfig?.domainFqdn && norm(c.dnsHostname) === `${norm(device.hostname)}.${norm(adConfig.domainFqdn)}`),
  );
  const conflicting = existingMatches.filter(
    (c) => c.correlatedDeviceId && c.correlatedDeviceId !== device.id,
  );
  const nameUnique = hostValid && conflicting.length === 0;
  checks.push({
    key: 'COMPUTER_NAME_UNIQUE',
    label: 'Hostname Syntax & AD Conflict Check',
    passed: nameUnique,
    severity: 'BLOCKER',
    detail: !hostValid
      ? `Hostname "${device.hostname}" exceeds 15 NetBIOS chars or contains invalid AD characters.`
      : conflicting.length > 0
        ? `AD conflict: computer object "${conflicting[0]?.distinguishedName}" already correlates to another device.`
        : existingMatches.length > 0
          ? `Pre-staged AD computer account detected (${existingMatches[0]?.distinguishedName}); confirm OU match.`
          : 'No conflicting AD computer objects detected in synced directory.',
  });

  // 7. Domain & DNS readiness
  const adReady = Boolean(adConfig?.enabled && adConfig.domainFqdn && adConfig.dcHost && adConfig.computerOu);
  checks.push({
    key: 'AD_CONFIG_AND_DNS_READY',
    label: 'AD Domain Controller & Target OU Readiness',
    passed: adReady,
    severity: 'BLOCKER',
    detail: adReady
      ? `Target domain ${adConfig?.domainFqdn} -> OU ${adConfig?.computerOu} (DC: ${adConfig?.dcHost}${adConfig?.useLdaps === false ? ', warning: non-LDAPS' : ', LDAPS'}).`
      : 'AD integration must be enabled with domain FQDN, DC host, and dedicated target OU.',
  });

  // 8. Delegated Service Account check (never shared Domain Administrator)
  const bindUser = norm(adConfig?.bindUsername);
  const suspiciousAdmin =
    !bindUser ||
    bindUser === 'administrator' ||
    bindUser.startsWith('administrator@') ||
    bindUser.endsWith('\\administrator');
  checks.push({
    key: 'DELEGATED_SERVICE_ACCOUNT',
    label: 'Least-Privilege Delegated OU Account',
    passed: !suspiciousAdmin,
    severity: suspiciousAdmin ? 'WARNING' : 'INFO',
    detail: suspiciousAdmin
      ? 'Bind account appears empty or uses generic Administrator; configure a dedicated delegated service account scoped only to target OU.'
      : `Using dedicated directory account "${adConfig?.bindUsername}".`,
  });

  // 9. Maintenance Window & Independent Recovery Plan
  const hasWindow = Boolean(params.maintenanceWindow && params.maintenanceWindow.trim().length >= 3);
  const recoveryReady = Boolean(params.recoveryConfirmed && hasWindow);
  checks.push({
    key: 'MAINTENANCE_WINDOW_AND_RECOVERY',
    label: 'Maintenance Window & Local Admin Recovery Plan',
    passed: recoveryReady,
    severity: 'BLOCKER',
    detail: recoveryReady
      ? `Scheduled maintenance window "${params.maintenanceWindow}" with confirmed local admin fallback.`
      : 'Specify an approved maintenance window and confirm cached local admin recovery credentials.',
  });

  const blockers = Array.from(
    new Set([
      ...checks.filter((c) => !c.passed && c.severity === 'BLOCKER').map((c) => c.detail),
      ...readinessIssues,
    ]),
  );
  const warnings = checks.filter((c) => !c.passed && c.severity === 'WARNING').map((c) => c.detail);

  let recommendedPath: DomainPreflightAssessment['recommendedPath'] = 'NOT_READY';
  if (compat.tier === 'HOME_EDITION_BLOCKED') {
    recommendedPath = 'UNSUPPORTED_HOME_EDITION';
  } else if (compat.tier === 'LEGACY_WINDOWS_7') {
    recommendedPath = 'MANUAL_LOCAL_IT_WINDOWS7';
  } else if (blockers.length === 0) {
    recommendedPath = 'AUTOMATED_PILOT_ELIGIBLE';
  }

  return {
    eligible: blockers.length === 0,
    blockers,
    warnings,
    checks,
    recommendedPath,
    recoverySteps: buildDomainRecoveryProcedure(
      device.hostname,
      adConfig?.domainFqdn ?? null,
      adConfig?.computerOu ?? null,
    ),
  };
}

export function evaluatePostEnrollmentVerification(params: {
  requestCreatedAt: Date;
  requestedByUserId: string;
  verifyingUserId: string;
  expectedDomainFqdn: string;
  targetOu: string;
  device: EnrollmentDeviceInput | null;
  matchingAdObjects: AdComputerRecord[];
  secureChannelConfirmed: boolean;
  loginConfirmed: boolean;
  ticket: string;
  now?: number;
}): { verified: boolean; failures: string[]; matchedDn?: string } {
  const now = params.now ?? Date.now();
  const failures: string[] = [];
  const norm = (v: string | null | undefined) => v?.trim().toLowerCase().replace(/\.$/, '') ?? '';

  if (!params.ticket.trim() || params.ticket.trim().length > 120) {
    failures.push('Approved change ticket identifier is required.');
  }
  if (params.requestedByUserId === params.verifyingUserId) {
    failures.push('Two-person rule: verifying administrator must differ from the requester.');
  }
  if (!params.secureChannelConfirmed || !params.loginConfirmed) {
    failures.push('Operator attestation required for both Secure Channel (Test-ComputerSecureChannel) and domain logon.');
  }

  const d = params.device;
  const createdMs = params.requestCreatedAt.getTime();
  const domain = norm(params.expectedDomainFqdn);
  const ou = norm(params.targetOu);

  if (!d) {
    failures.push('Device record missing.');
  } else {
    if (d.approvalStatus !== 'APPROVED' || d.managementStatus !== 'MANAGED') {
      failures.push('Device must remain APPROVED and MANAGED.');
    }
    if (d.domainStatus !== 'DOMAIN_JOINED' || norm(d.domainName) !== domain) {
      failures.push(`Endpoint domainStatus (${d.domainStatus}/${d.domainName ?? 'none'}) does not match ${domain}.`);
    }
    if (d.onlineStatus !== 'ONLINE' || !d.lastSeenAt || now - d.lastSeenAt.getTime() > 180_000) {
      failures.push('Post-restart live agent heartbeat within last 3 minutes is required.');
    }
    if (!d.lastBootAt || d.lastBootAt.getTime() <= createdMs) {
      failures.push('Post-enrollment reboot not yet observed (lastBootAt must be newer than request timestamp).');
    }
    if (!d.lastInventoryAt || d.lastInventoryAt.getTime() <= createdMs) {
      failures.push('Post-enrollment inventory refresh is required.');
    }
  }

  const expectedFqdn = d ? `${norm(d.hostname)}.${domain}` : '';
  const validAdObjects = params.matchingAdObjects.filter(
    (a) =>
      norm(a.dnsHostname) === expectedFqdn &&
      a.enabled === true &&
      a.lastSyncAt.getTime() > createdMs &&
      now - a.lastSyncAt.getTime() < 15 * 60_000 &&
      norm(a.distinguishedName).endsWith(`,${ou}`),
  );

  if (validAdObjects.length !== 1) {
    failures.push('Expected exactly 1 enabled freshly-synced AD computer object in the target OU.');
  }

  return {
    verified: failures.length === 0,
    failures,
    matchedDn: validAdObjects[0]?.distinguishedName,
  };
}

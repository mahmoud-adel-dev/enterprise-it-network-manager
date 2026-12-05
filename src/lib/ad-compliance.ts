export interface ComplianceDeviceInput {
  id: string;
  hostname: string;
  domainStatus: string;
  agentInstalled: boolean;
  operatingSystem: string | null;
  operatingSystemEdition: string | null;
}

export interface ComplianceAdComputerInput {
  id: string;
  samAccountName: string;
  dnsHostname: string | null;
  enabled: boolean | null;
  lastLogon: Date | null;
  correlatedDeviceId: string | null;
}

export interface AdComplianceReport {
  totalEndpoints: number;
  totalAdComputers: number;
  correlatedCount: number;
  workgroupCount: number;
  adOnlyUncorrelatedCount: number;
  disabledAdCount: number;
  staleAdCount: number;
  duplicateHostnames: string[];
  legacyWindows7Count: number;
  homeEditionCount: number;
}

export function buildAdComplianceReport(
  devices: ComplianceDeviceInput[],
  adComputers: ComplianceAdComputerInput[],
  now = Date.now(),
): AdComplianceReport {
  const ninetyDaysMs = 90 * 24 * 60 * 60 * 1000;
  const hostnameCounts = new Map<string, number>();

  let workgroupCount = 0;
  let legacyWindows7Count = 0;
  let homeEditionCount = 0;

  for (const d of devices) {
    const shortName = d.hostname.split('.')[0]!.trim().toLowerCase();
    if (shortName && !shortName.startsWith('unknown-')) {
      hostnameCounts.set(shortName, (hostnameCounts.get(shortName) ?? 0) + 1);
    }
    if (d.domainStatus === 'WORKGROUP') workgroupCount++;
    const osCombined = `${d.operatingSystem ?? ''} ${d.operatingSystemEdition ?? ''}`.toLowerCase();
    if (osCombined.includes('windows 7')) legacyWindows7Count++;
    if (osCombined.includes('home')) homeEditionCount++;
  }

  let correlatedCount = 0;
  let adOnlyUncorrelatedCount = 0;
  let disabledAdCount = 0;
  let staleAdCount = 0;

  for (const c of adComputers) {
    if (c.correlatedDeviceId) correlatedCount++;
    else adOnlyUncorrelatedCount++;
    if (c.enabled === false) disabledAdCount++;
    if (!c.lastLogon || now - c.lastLogon.getTime() > ninetyDaysMs) {
      staleAdCount++;
    }
  }

  const duplicateHostnames = [...hostnameCounts.entries()]
    .filter(([, cnt]) => cnt > 1)
    .map(([name]) => name)
    .sort();

  return {
    totalEndpoints: devices.length,
    totalAdComputers: adComputers.length,
    correlatedCount,
    workgroupCount,
    adOnlyUncorrelatedCount,
    disabledAdCount,
    staleAdCount,
    duplicateHostnames,
    legacyWindows7Count,
    homeEditionCount,
  };
}

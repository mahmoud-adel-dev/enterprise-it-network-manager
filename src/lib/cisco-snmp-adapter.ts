import { detectCiscoCapabilities, type CiscoCapabilityProfile } from './cisco-capabilities';

export type SnmpVersion = '3' | '2c';
export type SnmpV3AuthProto = 'SHA256' | 'SHA' | 'MD5';
export type SnmpV3PrivProto = 'AES256' | 'AES' | 'DES';

export interface SnmpV3Credentials {
  version: '3';
  securityName: string;
  securityLevel: 'authPriv' | 'authNoPriv' | 'noAuthNoPriv';
  authProtocol?: SnmpV3AuthProto;
  privProtocol?: SnmpV3PrivProto;
  // Passphrases/keys kept server-side encrypted; omitted in reports
}

export interface SwitchTelemetrySample {
  observedAt: number; // epoch ms
  uptimeSeconds: number | null;
  cpuPercent: number | null;
  memoryUsedPercent: number | null;
  temperatureC: number | null;
  poeBudgetWatts: number | null;
  poeAllocatedWatts: number | null;
  sysDescr?: string | null;
}

export interface SwitchInterfaceTelemetry {
  ifIndex: number;
  portName: string;
  description: string | null;
  adminStatus: 'UP' | 'DOWN' | 'TESTING';
  operStatus: 'UP' | 'DOWN' | 'DORMANT' | 'UNKNOWN';
  speedMbps: number | null;
  duplex: 'FULL' | 'HALF' | 'AUTO' | 'UNKNOWN';
  isTrunk: boolean;
  vlanNumber: number | null;
  inOctets: number | null;
  outOctets: number | null;
  inErrors: number | null;
  outErrors: number | null;
  poeEnabled: boolean;
  poeWatts: number | null;
}

export interface SwitchNeighborEntry {
  protocol: 'LLDP' | 'CDP';
  localInterface: string;
  remoteHostname: string;
  remoteManagementIp: string | null;
  remoteInterface: string | null;
  remotePlatform: string | null;
  confidence: 'CONFIRMED' | 'INFERRED';
}

export interface SwitchMacTableEntry {
  macAddress: string;
  vlanNumber: number | null;
  portName: string;
}

export interface SwitchPollPayload {
  managementIp: string;
  hostname?: string | null;
  manufacturer?: string | null;
  model?: string | null;
  osVersion?: string | null;
  transportMode: 'SNMPV3_LIVE' | 'RESTCONF_LIVE' | 'FIXTURE_INGEST';
  telemetry: SwitchTelemetrySample;
  interfaces: SwitchInterfaceTelemetry[];
  neighbors: SwitchNeighborEntry[];
  macTable: SwitchMacTableEntry[];
}

export interface SwitchPollSchedule {
  deviceId: string;
  enabled: boolean;
  intervalSeconds: number; // minimum 60, maximum 86400
  protocols: ('SNMPV3' | 'RESTCONF')[];
  lastPolledAt: number | null;
  lastError: string | null;
}

/**
 * Checks if optional `net-snmp` package is installed in Node runtime.
 * Never attempts automatic installation or hides missing transport dependencies.
 */
export function isNetSnmpInstalled(): boolean {
  try {
    require.resolve('net-snmp');
    return true;
  } catch {
    return false;
  }
}

export function normalizeMacAddress(raw: string): string | null {
  const hex = raw.replace(/[^0-9a-fA-F]/g, '').toUpperCase();
  if (hex.length !== 12) return null;
  return hex.match(/.{2}/g)!.join(':');
}

export function normalizePortName(name: string): string {
  return name
    .trim()
    .replace(/^GigabitEthernet/i, 'Gi')
    .replace(/^TenGigabitEthernet/i, 'Te')
    .replace(/^FastEthernet/i, 'Fa')
    .replace(/^TwentyFiveGigE/i, 'Twe')
    .replace(/^Port-channel/i, 'Po');
}

export function computeInterfaceUtilizationPercent(params: {
  prevInOctets: number;
  prevOutOctets: number;
  currInOctets: number;
  currOutOctets: number;
  elapsedSeconds: number;
  speedMbps: number;
}): { rxPercent: number; txPercent: number; totalPercent: number } | null {
  if (params.elapsedSeconds <= 0 || params.speedMbps <= 0) return null;
  if (params.currInOctets < params.prevInOctets || params.currOutOctets < params.prevOutOctets) {
    // Counter wrap or device reboot — return null rather than negative/bogus percentage
    return null;
  }
  const maxBytesPerSec = (params.speedMbps * 1_000_000) / 8;
  const rxRate = (params.currInOctets - params.prevInOctets) / params.elapsedSeconds;
  const txRate = (params.currOutOctets - params.prevOutOctets) / params.elapsedSeconds;
  const clamp = (pct: number) => Math.min(100, Math.max(0, Math.round(pct * 100) / 100));
  const rxPercent = clamp((rxRate / maxBytesPerSec) * 100);
  const txPercent = clamp((txRate / maxBytesPerSec) * 100);
  return {
    rxPercent,
    txPercent,
    totalPercent: clamp(((rxRate + txRate) / (2 * maxBytesPerSec)) * 100),
  };
}

export function parseSnmpIfTableRows(
  rows: Array<{
    ifIndex: number;
    ifDescr: string;
    ifAlias?: string;
    ifAdminStatus: number; // 1=up, 2=down, 3=testing
    ifOperStatus: number; // 1=up, 2=down, 3=testing, 4=unknown, 5=dormant
    ifHighSpeedMbps?: number;
    ifInOctets?: number;
    ifOutOctets?: number;
    ifInErrors?: number;
    ifOutErrors?: number;
    vlanNumber?: number;
    isTrunk?: boolean;
    poeWatts?: number;
  }>,
): SwitchInterfaceTelemetry[] {
  return rows.map((r) => {
    const adminStatus = r.ifAdminStatus === 1 ? 'UP' : r.ifAdminStatus === 3 ? 'TESTING' : 'DOWN';
    const operStatus =
      r.ifOperStatus === 1
        ? 'UP'
        : r.ifOperStatus === 5
          ? 'DORMANT'
          : r.ifOperStatus === 2
            ? 'DOWN'
            : 'UNKNOWN';

    return {
      ifIndex: r.ifIndex,
      portName: r.ifDescr.trim(),
      description: r.ifAlias?.trim() || null,
      adminStatus,
      operStatus,
      speedMbps: typeof r.ifHighSpeedMbps === 'number' && r.ifHighSpeedMbps > 0 ? r.ifHighSpeedMbps : null,
      duplex: operStatus === 'UP' && (r.ifHighSpeedMbps ?? 0) >= 1000 ? 'FULL' : 'UNKNOWN',
      isTrunk: Boolean(r.isTrunk),
      vlanNumber: typeof r.vlanNumber === 'number' && r.vlanNumber >= 1 && r.vlanNumber <= 4094 ? r.vlanNumber : null,
      inOctets: typeof r.ifInOctets === 'number' ? r.ifInOctets : null,
      outOctets: typeof r.ifOutOctets === 'number' ? r.ifOutOctets : null,
      inErrors: typeof r.ifInErrors === 'number' ? r.ifInErrors : null,
      outErrors: typeof r.ifOutErrors === 'number' ? r.ifOutErrors : null,
      poeEnabled: typeof r.poeWatts === 'number' && r.poeWatts > 0,
      poeWatts: typeof r.poeWatts === 'number' ? r.poeWatts : null,
    };
  });
}

export function validatePollIntervalSeconds(interval: number): number {
  if (!Number.isFinite(interval)) return 300;
  return Math.max(60, Math.min(86400, Math.round(interval)));
}

export interface SnmpDependencySpecification {
  packageName: 'net-snmp';
  compatibleVersionRange: string;
  installCommand: string;
  nativeDependenciesRequired: boolean;
  installed: boolean;
  supportedV3Protocols: {
    auth: SnmpV3AuthProto[];
    priv: SnmpV3PrivProto[];
  };
  validationStatus: 'COLLECTOR_UNIMPLEMENTED' | 'MISSING_PACKAGE_UNAVAILABLE';
}

export function getSnmpDependencySpec(): SnmpDependencySpecification {
  const installed = isNetSnmpInstalled();
  return {
    packageName: 'net-snmp',
    compatibleVersionRange: '^3.23.0',
    installCommand: 'pnpm add net-snmp',
    nativeDependenciesRequired: false,
    installed,
    supportedV3Protocols: {
      auth: ['SHA256', 'SHA', 'MD5'],
      priv: ['AES256', 'AES', 'DES'],
    },
    validationStatus: installed ? 'COLLECTOR_UNIMPLEMENTED' : 'MISSING_PACKAGE_UNAVAILABLE',
  };
}

export function convertRestconfPortsToSwitchPayload(params: {
  managementIp: string;
  hostname?: string | null;
  manufacturer?: string | null;
  model?: string | null;
  ports: Array<{ name: string; description: string | null; enabled: boolean | null; status: string | null }>;
  observedAt?: number;
}): SwitchPollPayload {
  const now = params.observedAt ?? Date.now();
  return {
    managementIp: params.managementIp,
    hostname: params.hostname,
    manufacturer: params.manufacturer,
    model: params.model,
    transportMode: 'RESTCONF_LIVE',
    telemetry: {
      observedAt: now,
      uptimeSeconds: null,
      cpuPercent: null,
      memoryUsedPercent: null,
      temperatureC: null,
      poeBudgetWatts: null,
      poeAllocatedWatts: null,
    },
    interfaces: params.ports.map((p, idx) => ({
      ifIndex: idx + 1,
      portName: p.name.trim(),
      description: p.description,
      adminStatus: p.enabled === false ? 'DOWN' : 'UP',
      operStatus:
        p.status?.toLowerCase() === 'up'
          ? 'UP'
          : p.status?.toLowerCase() === 'down'
            ? 'DOWN'
            : p.status?.toLowerCase() === 'dormant'
              ? 'DORMANT'
              : 'UNKNOWN',
      speedMbps: null,
      duplex: 'UNKNOWN',
      isTrunk: false,
      vlanNumber: null,
      inOctets: null,
      outOctets: null,
      inErrors: null,
      outErrors: null,
      poeEnabled: false,
      poeWatts: null,
    })),
    neighbors: [],
    macTable: [],
  };
}

export function evaluateSwitchMonitoringReadiness(params: {
  manufacturer: string | null;
  model: string | null;
  osVersion: string | null;
  restconfEnabledEnv: boolean;
  snmpCredentialConfigured: boolean;
}): {
  capability: CiscoCapabilityProfile;
  availableTransports: string[];
  blockedTransports: Array<{ transport: string; reason: string }>;
} {
  const capability = detectCiscoCapabilities(params.manufacturer, params.model, params.osVersion);
  const netSnmpAvailable = isNetSnmpInstalled();
  const availableTransports: string[] = ['ENCRYPTED_CONFIG_VAULT'];
  const blockedTransports: Array<{ transport: string; reason: string }> = [];

  if (capability.protocols.snmpv3) {
    if (!netSnmpAvailable) {
      blockedTransports.push({
        transport: 'SNMPv3',
        reason: 'Optional package `net-snmp` is not installed in node_modules; SNMPv3 live polling unavailable in offline pilot.',
      });
    } else if (!params.snmpCredentialConfigured) {
      blockedTransports.push({
        transport: 'SNMPv3',
        reason: 'No encrypted SNMPv3 credential linked to switch.',
      });
    } else {
      blockedTransports.push({ transport: 'SNMPv3', reason: 'Live collector and credential integration are not implemented; installing the optional package alone is insufficient.' });
    }
  }

  if (capability.protocols.restconf) {
    if (params.restconfEnabledEnv) {
      availableTransports.push('RESTCONF_READ_ONLY');
    } else {
      blockedTransports.push({
        transport: 'RESTCONF',
        reason: 'SWITCH_RESTCONF_ENABLED is not set to true.',
      });
    }
  }

  return { capability, availableTransports, blockedTransports };
}

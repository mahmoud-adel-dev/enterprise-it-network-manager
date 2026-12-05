import 'server-only';
import { db } from '@/server/db';
import * as schema from '@/server/db/schema';
import { desc, eq, inArray } from 'drizzle-orm';
import { listEndpointDiagnosticHistory } from '@/server/services/endpoint-diagnostics';

export type MetricFreshness = 'FRESH' | 'AGING' | 'STALE' | 'NEVER_COLLECTED';

export function classifyMetricFreshness(isoTimestamp: string | null, now = Date.now()): MetricFreshness {
  if (!isoTimestamp) return 'NEVER_COLLECTED';
  const ts = Date.parse(isoTimestamp);
  if (Number.isNaN(ts)) return 'NEVER_COLLECTED';
  const ageMs = Math.max(0, now - ts);
  if (ageMs <= 5 * 60_000) return 'FRESH';
  if (ageMs <= 60 * 60_000) return 'AGING';
  return 'STALE';
}

export interface ServerRoomData {
  collectedAt: string;
  servers: Array<{
    id: string;
    hostname: string;
    ipAddress: string | null;
    operatingSystem: string | null;
    osVersion: string | null;
    onlineStatus: string;
    domainStatus: string;
    domainName: string | null;
    agentInstalled: boolean;
    cpu: string | null;
    cpuCores: number | null;
    cpuUsage: number | null;
    ramUsage: number | null;
    totalMemory: number | null;
    diskTotal: number | null;
    diskFree: number | null;
    lastBootAt: string | null;
    lastSeenAt: string | null;
    lastInventoryAt: string | null;
    freshness: MetricFreshness;
    eventLogErrors24h: number | null;
    pendingCriticalUpdates: number | null;
    monitoredServicesCount: number;
  }>;
  infrastructure: Array<{
    id: string;
    hostname: string | null;
    managementIp: string;
    deviceType: string;
    manufacturer: string | null;
    model: string | null;
    site: string | null;
    rack: string | null;
    status: string;
    uptimeSeconds: number | null;
    lastSeenAt: string | null;
    freshness: MetricFreshness;
  }>;
  racks: Array<{
    site: string;
    rack: string;
    deviceCount: number;
    onlineCount: number;
    models: string[];
  }>;
  services: {
    adConfigured: boolean;
    adEnabled: boolean;
    adDomain: string | null;
    adVerifiedAt: string | null;
    dnsServiceStatus: 'CONFIGURED' | 'UNVERIFIED';
    dhcpServiceStatus: 'UNAVAILABLE_REQUIRES_INTEGRATION';
    backupStatus: 'AVAILABLE_VIA_SCRIPT';
    virtualizationStatus: 'UNAVAILABLE_REQUIRES_HYPERV_VMWARE_API';
    hypervisorAdapters: Array<{
      platform: 'Hyper-V' | 'VMware ESXi / vCenter';
      status: 'UNAVAILABLE_REQUIRES_CONFIG';
      requirements: string;
    }>;
  };
  recentAlerts: Array<{
    id: string;
    event: string;
    severity: string;
    timestamp: string;
    metadata: string | null;
  }>;
}

export async function getServerRoomData(): Promise<ServerRoomData> {
  const [allDevices, infraDevices, adConfig, alerts] = await Promise.all([
    db.select().from(schema.devices).orderBy(schema.devices.hostname),
    db.select().from(schema.networkDevices).orderBy(schema.networkDevices.site, schema.networkDevices.rack),
    db.select().from(schema.adConfiguration).where(eq(schema.adConfiguration.id, 'singleton')).get(),
    db
      .select()
      .from(schema.systemEvents)
      .where(inArray(schema.systemEvents.severity, ['WARN', 'ERROR']))
      .orderBy(desc(schema.systemEvents.timestamp))
      .limit(20),
  ]);

  const now = Date.now();
  const serverCandidates = allDevices.filter(
    (d) =>
      d.osClassification === 'windowsserver' ||
      (d.operatingSystem ?? '').toLowerCase().includes('server'),
  );

  const servers = serverCandidates.map((d) => {
    const diagHistory = listEndpointDiagnosticHistory(d.id, 10).filter(h => h.status === 'COMPLETED' && h.result && Date.parse(h.result.observedAt) <= now + 120_000 && now - Date.parse(h.result.observedAt) <= 60 * 60_000);
    const latestHealthDiag = diagHistory.find((h) => h.result?.cpuPercent !== undefined || h.result?.memoryUsedPercent !== undefined)?.result ?? null;
    const latestEventDiag = diagHistory.find((h) => h.result?.eventLogSummary)?.result?.eventLogSummary ?? null;
    const latestServiceDiag = diagHistory.find((h) => h.result?.services)?.result?.services ?? null;
    const lastSeenIso = d.lastSeenAt ? d.lastSeenAt.toISOString() : null;

    return {
      id: d.id,
      hostname: d.hostname,
      ipAddress: d.ipAddress,
      operatingSystem: d.operatingSystem,
      osVersion: d.osVersion,
      onlineStatus: d.onlineStatus,
      domainStatus: d.domainStatus,
      domainName: d.domainName,
      agentInstalled: d.agentInstalled,
      cpu: d.cpu,
      cpuCores: d.cpuCores,
      cpuUsage: latestHealthDiag?.cpuPercent ?? null,
      ramUsage: latestHealthDiag?.memoryUsedPercent ?? null,
      totalMemory: d.totalMemory,
      diskTotal: d.diskTotal,
      diskFree: d.diskFree,
      lastBootAt: d.lastBootAt ? d.lastBootAt.toISOString() : null,
      lastSeenAt: lastSeenIso,
      lastInventoryAt: d.lastInventoryAt ? d.lastInventoryAt.toISOString() : null,
      freshness: classifyMetricFreshness(lastSeenIso, now),
      eventLogErrors24h: latestEventDiag ? latestEventDiag.systemErrors + latestEventDiag.applicationErrors : null,
      pendingCriticalUpdates: null, // No authoritative missing-update collector is integrated.
      monitoredServicesCount: latestServiceDiag ? latestServiceDiag.length : 0,
    };
  });

  const infrastructure = infraDevices.map((nd) => {
    const lastSeenIso = nd.lastSeenAt ? nd.lastSeenAt.toISOString() : null;
    return {
      id: nd.id,
      hostname: nd.hostname,
      managementIp: nd.managementIp,
      deviceType: nd.deviceType,
      manufacturer: nd.manufacturer,
      model: nd.model,
      site: nd.site,
      rack: nd.rack,
      status: nd.status,
      uptimeSeconds: nd.uptimeSeconds,
      lastSeenAt: lastSeenIso,
      freshness: classifyMetricFreshness(lastSeenIso, now),
    };
  });

  const rackMap = new Map<string, { site: string; rack: string; deviceCount: number; onlineCount: number; models: Set<string> }>();
  for (const inf of infrastructure) {
    const site = inf.site?.trim() || 'Primary Data Center';
    const rack = inf.rack?.trim() || 'Unassigned Rack';
    const key = `${site}::${rack}`;
    const entry = rackMap.get(key) ?? { site, rack, deviceCount: 0, onlineCount: 0, models: new Set<string>() };
    entry.deviceCount++;
    if (inf.status === 'ONLINE') entry.onlineCount++;
    if (inf.model) entry.models.add(inf.model);
    rackMap.set(key, entry);
  }

  return {
    collectedAt: new Date(now).toISOString(),
    servers,
    infrastructure,
    racks: Array.from(rackMap.values()).map((r) => ({
      site: r.site,
      rack: r.rack,
      deviceCount: r.deviceCount,
      onlineCount: r.onlineCount,
      models: Array.from(r.models),
    })),
    services: {
      adConfigured: Boolean(adConfig?.domainFqdn && adConfig?.ldapEndpoint),
      adEnabled: Boolean(adConfig?.enabled),
      adDomain: adConfig?.domainFqdn ?? null,
      adVerifiedAt: adConfig?.connectionVerifiedAt ? adConfig.connectionVerifiedAt.toISOString() : null,
      dnsServiceStatus: adConfig?.connectionVerifiedAt ? 'CONFIGURED' : 'UNVERIFIED',
      dhcpServiceStatus: 'UNAVAILABLE_REQUIRES_INTEGRATION',
      backupStatus: 'AVAILABLE_VIA_SCRIPT',
      virtualizationStatus: 'UNAVAILABLE_REQUIRES_HYPERV_VMWARE_API',
      hypervisorAdapters: [
        {
          platform: 'Hyper-V',
          status: 'UNAVAILABLE_REQUIRES_CONFIG',
          requirements: 'Requires enrolled Server Agent on Hyper-V host or read-only WinRM/CIM service principal.',
        },
        {
          platform: 'VMware ESXi / vCenter',
          status: 'UNAVAILABLE_REQUIRES_CONFIG',
          requirements: 'Requires read-only vCenter REST API credentials + trusted internal CA certificate.',
        },
      ],
    },
    recentAlerts: alerts.map((a) => ({
      id: a.id,
      event: a.event,
      severity: a.severity,
      timestamp: a.timestamp.toISOString(),
      metadata: a.metadata,
    })),
  };
}

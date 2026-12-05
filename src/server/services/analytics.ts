import 'server-only';
import { db } from '@/server/db';
import * as schema from '@/server/db/schema';
import { asc, desc, eq } from 'drizzle-orm';
import { isIpInCidr } from '@/server/services/discovery-network';

export type IpSlotStatus =
  | 'GATEWAY'
  | 'MANAGED'
  | 'DISCOVERED'
  | 'OFFLINE_HISTORY'
  | 'RESERVED'
  | 'QUARANTINED'
  | 'UNVERIFIED_UNRESPONSIVE';

export interface IpSlot {
  ip: string;
  hostLabel: string;
  status: IpSlotStatus;
  hostname?: string | null;
  macAddress?: string | null;
  method?: string | null;
  deviceId?: string | null;
}

export interface VlanIpMatrix {
  key: string;
  vlanId: string | null;
  vlanNumber: number | null;
  name: string;
  cidr: string;
  gateway: string | null;
  totalUsable: number;
  usedCount: number;
  freeCount: number;
  utilizationPct: number;
  slots: IpSlot[];
}

export interface AnalyticsScanSummary {
  id: string;
  scopeId: string;
  scopeName: string;
  cidr: string;
  vlanId: string | null;
  status: string;
  hostsChecked: number;
  hostsResponded: number;
  responseRatePct: number;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

export interface AnalyticsOsSlice {
  key: string;
  name: string;
  count: number;
  pct: number;
  color: string;
}

export interface AnalyticsSwitchSummary {
  id: string;
  name: string;
  ip: string;
  deviceType: string;
  status: string;
  activePorts: number;
  totalPorts: number;
  utilization: number;
}

export interface AnalyticsData {
  activeScan: AnalyticsScanSummary | null;
  recentScans: AnalyticsScanSummary[];
  scanHistory: AnalyticsScanSummary[];
  osDistribution: {
    totalNodes: number;
    slices: AnalyticsOsSlice[];
  };
  switches: AnalyticsSwitchSummary[];
  vlanMatrices: VlanIpMatrix[];
  domainPosture: {
    totalNodes: number;
    joinedCount: number;
    workgroupOrUnknownCount: number;
    scorePct: number;
    status: 'HEALTHY' | 'ATTENTION' | 'CRITICAL' | 'EMPTY';
  };
}

function parseSubnetUsableIps(cidr: string): string[] {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(cidr.trim());
  if (!match) return [];
  const octets = match.slice(1, 5).map(Number);
  const prefix = Number(match[5]);
  if (octets.some((o) => Number.isNaN(o) || o < 0 || o > 255) || Number.isNaN(prefix) || prefix < 16 || prefix > 32) {
    return [];
  }

  const ipNum = (((octets[0]! << 24) | (octets[1]! << 16) | (octets[2]! << 8) | octets[3]!) >>> 0);
  // If subnet is broader than /24, scope matrix view to /24 block for readable UI
  const effectivePrefix = prefix >= 24 ? prefix : 24;
  const mask = (~0 << (32 - effectivePrefix)) >>> 0;
  const network = (ipNum & mask) >>> 0;
  const broadcast = (network | ~mask) >>> 0;

  const toIp = (n: number) => `${(n >>> 24) & 255}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`;
  const ips: string[] = [];

  if (effectivePrefix >= 31) {
    for (let i = network; i <= broadcast; i++) ips.push(toIp(i));
  } else {
    for (let i = network + 1; i < broadcast && ips.length < 254; i++) {
      ips.push(toIp(i));
    }
  }
  return ips;
}

export async function getAnalyticsData(requestedScanId?: string): Promise<AnalyticsData> {
  const [rawRuns, vlans, allDevices, allNetworkDevices, allSwitchPorts] = await Promise.all([
    db
      .select({
        run: schema.discoveryRuns,
        scope: schema.networkScopes,
      })
      .from(schema.discoveryRuns)
      .innerJoin(schema.networkScopes, eq(schema.discoveryRuns.scopeId, schema.networkScopes.id))
      .orderBy(desc(schema.discoveryRuns.createdAt))
      .limit(12),
    db.select().from(schema.vlans).orderBy(asc(schema.vlans.vlanNumber)),
    db.select().from(schema.devices),
    db.select().from(schema.networkDevices),
    db.select().from(schema.switchPorts),
  ]);

  const recentScans: AnalyticsScanSummary[] = rawRuns.map(({ run, scope }) => ({
    id: run.id,
    scopeId: scope.id,
    scopeName: scope.name,
    cidr: scope.cidr,
    vlanId: scope.vlanId,
    status: run.status,
    hostsChecked: run.hostsChecked,
    hostsResponded: run.hostsResponded,
    responseRatePct:
      run.hostsChecked > 0 ? Math.min(100, Math.round((run.hostsResponded / run.hostsChecked) * 100)) : 0,
    startedAt: run.startedAt ? run.startedAt.toISOString() : null,
    completedAt: run.completedAt ? run.completedAt.toISOString() : null,
    createdAt: run.createdAt.toISOString(),
  }));

  // Default to the latest COMPLETED scan (or latest scan overall if none completed yet)
  const activeScan =
    (requestedScanId ? recentScans.find((s) => s.id === requestedScanId) : undefined) ??
    recentScans.find((s) => s.status === 'COMPLETED') ??
    recentScans[0] ??
    null;

  const activeScanResults = activeScan
    ? await db
        .select()
        .from(schema.discoveryResults)
        .where(eq(schema.discoveryResults.runId, activeScan.id))
    : [];

  // Map devices by IP and MAC for correlation with latest scan results
  const deviceByIp = new Map<string, (typeof allDevices)[number]>();
  const deviceByMac = new Map<string, (typeof allDevices)[number]>();
  for (const d of allDevices) {
    if (d.ipAddress) deviceByIp.set(d.ipAddress, d);
    if (d.macAddress) deviceByMac.set(d.macAddress.toUpperCase(), d);
  }

  const netDeviceByIp = new Map<string, (typeof allNetworkDevices)[number]>();
  for (const nd of allNetworkDevices) {
    if (nd.managementIp) netDeviceByIp.set(nd.managementIp, nd);
  }

  // Build list of endpoints observed in the latest scan (or fallback to all devices if no scan yet)
  const scanResultByIp = new Map<string, (typeof activeScanResults)[number]>();
  for (const r of activeScanResults) {
    scanResultByIp.set(r.ipAddress, r);
  }

  const scanMatchedDevices: Array<{
    ip: string;
    device: (typeof allDevices)[number] | null;
    result: (typeof activeScanResults)[number] | null;
  }> = [];

  if (activeScan) {
    for (const r of activeScanResults) {
      const matched =
        deviceByIp.get(r.ipAddress) ??
        (r.macAddress ? deviceByMac.get(r.macAddress.toUpperCase()) : undefined) ??
        null;
      scanMatchedDevices.push({ ip: r.ipAddress, device: matched, result: r });
    }
  } else {
    for (const d of allDevices) {
      scanMatchedDevices.push({ ip: d.ipAddress ?? '', device: d, result: null });
    }
  }

  // 1. OS Distribution from latest scan
  const osBuckets: Record<string, { name: string; count: number; color: string }> = {
    windows11: { name: 'Windows 11', count: 0, color: '#0ea5e9' },
    windows10: { name: 'Windows 10', count: 0, color: '#6366f1' },
    windowsserver: { name: 'Windows Server', count: 0, color: '#10b981' },
    network: { name: 'Router / Network OS', count: 0, color: '#8b5cf6' },
    other: { name: 'Other / Unclassified', count: 0, color: '#f59e0b' },
  };

  for (const entry of scanMatchedDevices) {
    const dev = entry.device;
    const netDev = entry.ip ? netDeviceByIp.get(entry.ip) : undefined;
    const cls = dev?.osClassification?.toLowerCase();
    const osText = (dev?.operatingSystem ?? '').toLowerCase();

    if (cls === 'windows11' || osText.includes('windows 11')) {
      osBuckets.windows11!.count++;
    } else if (cls === 'windows10' || osText.includes('windows 10')) {
      osBuckets.windows10!.count++;
    } else if (cls === 'windowsserver' || osText.includes('windows server')) {
      osBuckets.windowsserver!.count++;
    } else if (netDev || entry.result?.responseMethod === 'SNMP' || osText.includes('linux/network') || osText.includes('ios')) {
      osBuckets.network!.count++;
    } else {
      osBuckets.other!.count++;
    }
  }

  const totalNodes = scanMatchedDevices.length;
  const osSlices: AnalyticsOsSlice[] = Object.entries(osBuckets)
    .filter(([, b]) => b.count > 0)
    .map(([key, b]) => ({
      key,
      name: b.name,
      count: b.count,
      pct: totalNodes > 0 ? Math.round((b.count / totalNodes) * 100) : 0,
      color: b.color,
    }));

  // 2. Domain Posture from latest scan
  let joinedCount = 0;
  let workgroupOrUnknownCount = 0;
  for (const entry of scanMatchedDevices) {
    if (entry.device?.domainStatus === 'DOMAIN_JOINED') {
      joinedCount++;
    } else {
      // Exclude known network infrastructure routers/switches from AD join requirement
      const isInfra = entry.ip ? netDeviceByIp.has(entry.ip) : false;
      if (!isInfra) {
        workgroupOrUnknownCount++;
      }
    }
  }
  const adEligibleTotal = joinedCount + workgroupOrUnknownCount;
  const scorePct = adEligibleTotal > 0 ? Math.round((joinedCount / adEligibleTotal) * 100) : 0;
  const domainStatus: AnalyticsData['domainPosture']['status'] =
    adEligibleTotal === 0
      ? 'EMPTY'
      : scorePct >= 85
        ? 'HEALTHY'
        : scorePct >= 50
          ? 'ATTENTION'
          : 'CRITICAL';

  // 3. Switch Port Capacity from live DB
  const portsBySwitch = new Map<string, (typeof allSwitchPorts)[number][]>();
  for (const p of allSwitchPorts) {
    const arr = portsBySwitch.get(p.networkDeviceId) ?? [];
    arr.push(p);
    portsBySwitch.set(p.networkDeviceId, arr);
  }

  const switches: AnalyticsSwitchSummary[] = allNetworkDevices.map((nd) => {
    const ports = portsBySwitch.get(nd.id) ?? [];
    const totalPorts = ports.length;
    const activePorts = ports.filter((p) => p.operationalStatus?.toLowerCase() === 'up').length;
    const utilization = totalPorts > 0 ? Math.round((activePorts / totalPorts) * 100) : 0;
    return {
      id: nd.id,
      name: nd.hostname || nd.model || nd.managementIp,
      ip: nd.managementIp,
      deviceType: nd.deviceType,
      status: nd.status,
      activePorts,
      totalPorts,
      utilization,
    };
  });

  // 4. Per-VLAN IP Allocation Matrices
  // Gather results for the latest COMPLETED scan per CIDR so each VLAN stays accurate even if another VLAN was scanned last
  const latestScanByCidr = new Map<string, typeof activeScanResults>();
  if (activeScan) {
    latestScanByCidr.set(activeScan.cidr, activeScanResults);
  }
  for (const scan of recentScans) {
    if (scan.status === 'COMPLETED' && !latestScanByCidr.has(scan.cidr)) {
      const res = await db
        .select()
        .from(schema.discoveryResults)
        .where(eq(schema.discoveryResults.runId, scan.id));
      latestScanByCidr.set(scan.cidr, res);
    }
  }

  const segmentDefs: Array<{
    key: string;
    vlanId: string | null;
    vlanNumber: number | null;
    name: string;
    cidr: string;
    gateway: string | null;
  }> = [];

  const coveredCidrs = new Set<string>();
  for (const v of vlans) {
    if (v.subnet && parseSubnetUsableIps(v.subnet).length > 0) {
      coveredCidrs.add(v.subnet.trim());
      segmentDefs.push({
        key: `vlan-${v.id}`,
        vlanId: v.id,
        vlanNumber: v.vlanNumber,
        name: v.name,
        cidr: v.subnet.trim(),
        gateway: v.gateway ?? null,
      });
    }
  }

  // Always include the latest scan's subnet if it's not already mapped to a VLAN
  if (activeScan && !coveredCidrs.has(activeScan.cidr) && parseSubnetUsableIps(activeScan.cidr).length > 0) {
    coveredCidrs.add(activeScan.cidr);
    segmentDefs.unshift({
      key: `scan-${activeScan.id}`,
      vlanId: activeScan.vlanId,
      vlanNumber: null,
      name: activeScan.scopeName,
      cidr: activeScan.cidr,
      gateway: null,
    });
  }

  // Also include any other recent scan subnets not covered by VLANs
  for (const scan of recentScans.slice(0, 5)) {
    if (!coveredCidrs.has(scan.cidr) && parseSubnetUsableIps(scan.cidr).length > 0) {
      coveredCidrs.add(scan.cidr);
      segmentDefs.push({
        key: `scan-${scan.id}`,
        vlanId: scan.vlanId,
        vlanNumber: null,
        name: scan.scopeName,
        cidr: scan.cidr,
        gateway: null,
      });
    }
  }

  const vlanMatrices: VlanIpMatrix[] = segmentDefs.map((seg) => {
    const usableIps = parseSubnetUsableIps(seg.cidr);
    const cidrScanResults = latestScanByCidr.get(seg.cidr) ?? activeScanResults;
    const scanMapForCidr = new Map<string, (typeof activeScanResults)[number]>();
    for (const r of cidrScanResults) {
      if (isIpInCidr(r.ipAddress, seg.cidr)) {
        scanMapForCidr.set(r.ipAddress, r);
      }
    }

    let usedCount = 0;
    const slots: IpSlot[] = usableIps.map((ip) => {
      const lastOctet = ip.split('.')[3] ?? ip;
      const scanHit = scanMapForCidr.get(ip);
      const dev = deviceByIp.get(ip);
      const netDev = netDeviceByIp.get(ip);
      const isExplicitGateway = seg.gateway ? seg.gateway.trim() === ip : false;

      let status: IpSlotStatus = 'UNVERIFIED_UNRESPONSIVE';
      if (isExplicitGateway || netDev) {
        status = 'GATEWAY';
      } else if (dev?.managementStatus === 'QUARANTINED' || dev?.approvalStatus === 'REJECTED') {
        status = 'QUARANTINED';
      } else if ((dev?.managementStatus === 'MANAGED' || dev?.agentInstalled) && dev.onlineStatus === 'ONLINE') {
        status = 'MANAGED';
      } else if (scanHit) {
        status = 'DISCOVERED';
      } else if (dev) {
        // Previously discovered or offline managed host — must NOT be shown as available/free!
        status = dev.onlineStatus === 'OFFLINE' ? 'OFFLINE_HISTORY' : 'DISCOVERED';
      }

      if (status !== 'UNVERIFIED_UNRESPONSIVE') usedCount++;

      return {
        ip,
        hostLabel: `.${lastOctet}`,
        status,
        hostname: netDev?.hostname ?? dev?.hostname ?? scanHit?.hostname ?? null,
        macAddress: dev?.macAddress ?? scanHit?.macAddress ?? null,
        method: scanHit?.responseMethod ?? (dev?.agentInstalled ? 'AGENT' : netDev ? 'INFRA' : null),
        deviceId: dev?.id ?? null,
      };
    });

    const totalUsable = usableIps.length;
    const freeCount = Math.max(0, totalUsable - usedCount);
    const utilizationPct = totalUsable > 0 ? Math.round((usedCount / totalUsable) * 100) : 0;

    return {
      ...seg,
      totalUsable,
      usedCount,
      freeCount,
      utilizationPct,
      slots,
    };
  });

  return {
    activeScan,
    recentScans: recentScans.slice(0, 5),
    scanHistory: [...recentScans].reverse(),
    osDistribution: {
      totalNodes,
      slices: osSlices,
    },
    switches,
    vlanMatrices,
    domainPosture: {
      totalNodes: adEligibleTotal,
      joinedCount,
      workgroupOrUnknownCount,
      scorePct,
      status: domainStatus,
    },
  };
}

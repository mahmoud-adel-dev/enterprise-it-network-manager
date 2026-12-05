import { db } from '@/server/db';
import * as schema from '@/server/db/schema';
import { desc, eq } from 'drizzle-orm';
import { listDevices } from '@/server/repositories/devices';
import { DevicesDataTable, type DeviceTableRow, type RecentScanOption } from './devices-datatable';

export const metadata = { title: 'Devices — Endpoint Manager' };

export const dynamic = 'force-dynamic';

export default async function DevicesPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string;
    os?: string;
    status?: string;
    domain?: string;
    approval?: string;
    scan?: string;
  }>;
}) {
  const params = await searchParams;

  const [result, rawScans] = await Promise.all([
    listDevices({
      page: 1,
      pageSize: 1000,
    }),
    db
      .select({
        id: schema.discoveryRuns.id,
        status: schema.discoveryRuns.status,
        hostsResponded: schema.discoveryRuns.hostsResponded,
        createdAt: schema.discoveryRuns.createdAt,
        scopeName: schema.networkScopes.name,
        cidr: schema.networkScopes.cidr,
      })
      .from(schema.discoveryRuns)
      .innerJoin(schema.networkScopes, eq(schema.discoveryRuns.scopeId, schema.networkScopes.id))
      .orderBy(desc(schema.discoveryRuns.createdAt))
      .limit(5),
  ]);

  const recentScans: RecentScanOption[] = await Promise.all(
    rawScans.map(async (scan) => {
      const scanResults = await db
        .select({
          ipAddress: schema.discoveryResults.ipAddress,
          macAddress: schema.discoveryResults.macAddress,
        })
        .from(schema.discoveryResults)
        .where(eq(schema.discoveryResults.runId, scan.id));

      return {
        id: scan.id,
        scopeName: scan.scopeName,
        cidr: scan.cidr,
        status: scan.status,
        hostsResponded: scan.hostsResponded,
        createdAt: scan.createdAt.toISOString(),
        ips: scanResults.map((r) => r.ipAddress),
        macs: scanResults.map((r) => r.macAddress).filter((m): m is string => Boolean(m)),
      };
    })
  );

  const devices: DeviceTableRow[] = result.devices.map((d) => ({
    id: d.id,
    hostname: d.hostname,
    fqdn: d.fqdn,
    ipAddress: d.ipAddress,
    macAddress: d.macAddress,
    osClassification: d.osClassification,
    osBuild: d.osBuild,
    operatingSystem: d.operatingSystem,
    onlineStatus: d.onlineStatus,
    managementStatus: d.managementStatus,
    domainStatus: d.domainStatus,
    domainName: d.domainName,
    approvalStatus: d.approvalStatus,
    agentInstalled: d.agentInstalled,
    agentVersion: d.agentVersion,
    lastSeenAt: d.lastSeenAt ? d.lastSeenAt.toISOString() : null,
  }));

  const filterKey = `${params.q ?? ''}|${params.os ?? ''}|${params.status ?? ''}|${params.domain ?? ''}|${params.approval ?? ''}|${params.scan ?? ''}`;

  return (
    <DevicesDataTable
      key={filterKey}
      devices={devices}
      recentScans={recentScans}
      initialFilters={{
        q: params.q,
        os: params.os,
        status: params.status,
        domain: params.domain,
        approval: params.approval,
        scanId: params.scan,
      }}
    />
  );
}

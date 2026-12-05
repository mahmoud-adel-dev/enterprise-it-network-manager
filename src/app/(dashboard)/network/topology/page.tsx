import { db } from '@/server/db';
import * as schema from '@/server/db/schema';
import { asc, eq } from 'drizzle-orm';
import { GitBranch } from 'lucide-react';
import { TopologyView } from './topology-view';

export const metadata = { title: 'Network Topology — Endpoint Manager' };

export const dynamic = 'force-dynamic';

export default async function NetworkTopologyPage() {
  const [devices, rawLinks, endpoints, vlans] = await Promise.all([
    db
      .select({
        id: schema.networkDevices.id,
        hostname: schema.networkDevices.hostname,
        managementIp: schema.networkDevices.managementIp,
        deviceType: schema.networkDevices.deviceType,
        manufacturer: schema.networkDevices.manufacturer,
        model: schema.networkDevices.model,
        status: schema.networkDevices.status,
      })
      .from(schema.networkDevices),
    db
      .select({
        link: schema.networkLinks,
        source: schema.networkDevices,
      })
      .from(schema.networkLinks)
      .innerJoin(schema.networkDevices, eq(schema.networkLinks.sourceDeviceId, schema.networkDevices.id)),
    db
      .select({
        id: schema.devices.id,
        hostname: schema.devices.hostname,
        ipAddress: schema.devices.ipAddress,
        operatingSystem: schema.devices.operatingSystem,
        osClassification: schema.devices.osClassification,
        onlineStatus: schema.devices.onlineStatus,
        switchId: schema.devices.networkDeviceId,
        vlanId: schema.devices.vlanId,
        lastSeenAt: schema.devices.lastSeenAt,
        agentInstalled: schema.devices.agentInstalled,
        managementStatus: schema.devices.managementStatus,
      })
      .from(schema.devices),
    db
      .select({
        id: schema.vlans.id,
        vlanNumber: schema.vlans.vlanNumber,
        name: schema.vlans.name,
      })
      .from(schema.vlans)
      .orderBy(asc(schema.vlans.vlanNumber)),
  ]);

  const links = await Promise.all(
    rawLinks.map(async ({ link, source }) => {
      let destDevice = null;
      if (link.destinationDeviceId) {
        destDevice = await db
          .select({
            id: schema.networkDevices.id,
            hostname: schema.networkDevices.hostname,
            ip: schema.networkDevices.managementIp,
          })
          .from(schema.networkDevices)
          .where(eq(schema.networkDevices.id, link.destinationDeviceId))
          .get();
      }

      return {
        id: link.id,
        sourceDeviceId: source.id,
        sourceDevice: {
          id: source.id,
          hostname: source.hostname,
          ip: source.managementIp,
        },
        sourceInterface: link.sourceInterface,
        destinationDeviceId: link.destinationDeviceId,
        destinationDevice: destDevice || null,
        destinationHostname: link.destinationHostname,
        destinationInterface: link.destinationInterface,
        protocol: link.discoveryProtocol,
        confidence: link.confidence,
        lastSeenAt: link.lastSeenAt ? link.lastSeenAt.getTime() : null,
      };
    })
  );

  const normalizedEndpoints = endpoints.map((e) => ({
    ...e,
    lastSeenAt: e.lastSeenAt ? e.lastSeenAt.getTime() : null,
  }));

  return (
    <div className="p-6 space-y-6 max-w-full">
      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <GitBranch className="size-6 text-primary" />
          Interactive Network Topology
        </h1>
        <p className="text-muted-foreground text-sm mt-1">
          Physical, Logical &amp; VLAN topology views rendered from validated infrastructure links, port mappings, and endpoint inventory.
        </p>
      </div>

      <TopologyView devices={devices} links={links} endpoints={normalizedEndpoints} vlans={vlans} />
    </div>
  );
}

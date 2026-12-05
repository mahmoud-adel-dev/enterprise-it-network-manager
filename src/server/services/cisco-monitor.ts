import 'server-only';
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { getSqlite } from '@/server/db';
import { auditAction } from '@/server/services/audit';
import {
  convertRestconfPortsToSwitchPayload,
  evaluateSwitchMonitoringReadiness,
  getSnmpDependencySpec,
  isNetSnmpInstalled,
  normalizeMacAddress,
  type SwitchPollPayload,
  type SwitchPollSchedule,
  validatePollIntervalSeconds,
} from '@/lib/cisco-snmp-adapter';
import { readCiscoInterfaces } from '@/server/services/cisco-restconf';

function hasTable(sqlite: Database.Database, tableName: string): boolean {
  const row = sqlite
    .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
    .get(tableName) as { ok?: number } | undefined;
  return Boolean(row?.ok);
}

export async function attemptLiveSnmpV3Poll(deviceId: string): Promise<{
  ok: false;
  code: 'UNAVAILABLE_MISSING_NET_SNMP' | 'NO_SNMPV3_CREDENTIAL' | 'LIVE_POLL_UNIMPLEMENTED';
  message: string;
  dependency: ReturnType<typeof getSnmpDependencySpec>;
}> {
  const dependency = getSnmpDependencySpec();
  if (!isNetSnmpInstalled()) {
    return {
      ok: false,
      code: 'UNAVAILABLE_MISSING_NET_SNMP',
      message: `Live SNMPv3 polling for switch ${deviceId} requires external dependency '${dependency.packageName}@${dependency.compatibleVersionRange}' (${dependency.installCommand}).`,
      dependency,
    };
  }
  return {
    ok: false,
    code: 'LIVE_POLL_UNIMPLEMENTED',
    message: 'The package is present, but the live collector and credential integration are not implemented. No polling was performed.',
    dependency,
  };
}

export async function syncSwitchViaRestconf(params: {
  deviceId: string;
  username: string;
  password: string;
  operatorUserId: string;
  sqlite?: Database.Database;
}) {
  const sqlite = params.sqlite ?? getSqlite();
  const dev = sqlite
    .prepare('SELECT id, hostname, management_ip, manufacturer, model FROM network_devices WHERE id = ?')
    .get(params.deviceId) as
    | { id: string; hostname: string | null; management_ip: string; manufacturer: string | null; model: string | null }
    | undefined;
  if (!dev) throw new Error('Switch not registered.');

  const ports = await readCiscoInterfaces(dev.management_ip, params.username, params.password);
  const payload = convertRestconfPortsToSwitchPayload({
    managementIp: dev.management_ip,
    hostname: dev.hostname,
    manufacturer: dev.manufacturer,
    model: dev.model,
    ports,
  });

  const persisted = await ingestSwitchTelemetry({
    deviceId: params.deviceId,
    payload,
    operatorUserId: params.operatorUserId,
    sqlite,
  });

  return { ports, persisted };
}

export async function ingestSwitchTelemetry(params: {
  deviceId: string;
  payload: SwitchPollPayload;
  operatorUserId?: string;
  sqlite?: Database.Database;
}): Promise<{
  portsUpserted: number;
  neighborsUpserted: number;
  macEntriesUpserted: number;
  historyRecorded: boolean;
}> {
  const sqlite = params.sqlite ?? getSqlite();
  const { deviceId, payload } = params;
  if (payload.transportMode === 'FIXTURE_INGEST' && !params.sqlite) {
    throw new Error('Fixture telemetry is restricted to an explicitly supplied isolated database.');
  }

  const device = sqlite
    .prepare('SELECT id, management_ip, hostname FROM network_devices WHERE id = ?')
    .get(deviceId) as { id: string; management_ip: string; hostname: string | null } | undefined;
  if (!device) {
    throw new Error('Network device not found.');
  }

  if (device.management_ip !== payload.managementIp) throw new Error('Telemetry management IP does not match the registered switch.');
  const now = Date.now();
  let portsUpserted = 0;
  let neighborsUpserted = 0;
  let macEntriesUpserted = 0;
  let historyRecorded = false;

  const tx = sqlite.transaction(() => {
    // 1. Update switch summary telemetry
    sqlite
      .prepare(
        `UPDATE network_devices SET
           status = 'ONLINE',
           uptime_seconds = COALESCE(?, uptime_seconds),
           os_version = COALESCE(?, os_version),
           last_seen_at = ?
         WHERE id = ?`,
      )
      .run(
        payload.telemetry.uptimeSeconds,
        payload.osVersion ?? null,
        now,
        deviceId,
      );

    // 2. Upsert switch ports deterministically by (network_device_id, name)
    for (const port of payload.interfaces) {
      const existingPort = sqlite
        .prepare('SELECT id FROM switch_ports WHERE network_device_id = ? AND name = ? LIMIT 1')
        .get(deviceId, port.portName) as { id: string } | undefined;

      if (existingPort) {
        sqlite
          .prepare(
            `UPDATE switch_ports SET
               interface_index = ?, description = ?, admin_status = ?, operational_status = ?,
               speed = ?, access_vlan = ?, trunk_mode = ?, last_updated_at = ?
             WHERE id = ?`,
          )
          .run(
            port.ifIndex,
            port.description,
            port.adminStatus.toLowerCase(),
            port.operStatus.toLowerCase(),
            port.speedMbps,
            port.vlanNumber,
            port.isTrunk ? 1 : 0,
            now,
            existingPort.id,
          );
      } else {
        sqlite
          .prepare(
            `INSERT INTO switch_ports
              (id, network_device_id, interface_index, name, description, admin_status, operational_status, speed, access_vlan, trunk_mode, last_updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            randomUUID(),
            deviceId,
            port.ifIndex,
            port.portName,
            port.description,
            port.adminStatus.toLowerCase(),
            port.operStatus.toLowerCase(),
            port.speedMbps,
            port.vlanNumber,
            port.isTrunk ? 1 : 0,
            now,
          );
      }
      portsUpserted++;
    }

    // 3. Upsert deduplicated LLDP/CDP neighbor links
    for (const nb of payload.neighbors) {
      const targetInfra = sqlite
        .prepare(
          `SELECT id FROM network_devices
           WHERE (? IS NOT NULL AND management_ip = ?)
              OR lower(hostname) = lower(?)
           LIMIT 1`,
        )
        .get(nb.remoteManagementIp, nb.remoteManagementIp, nb.remoteHostname) as { id: string } | undefined;

      const existingLink = sqlite
        .prepare(
          `SELECT id FROM network_links
           WHERE (source_device_id = ? AND source_interface = ? AND lower(COALESCE(destination_hostname,'')) = lower(?))
              OR (? IS NOT NULL AND source_device_id = ? AND destination_device_id = ? AND destination_interface = ?)
           LIMIT 1`,
        )
        .get(
          deviceId,
          nb.localInterface,
          nb.remoteHostname,
          targetInfra?.id ?? null,
          targetInfra?.id ?? '',
          deviceId,
          nb.localInterface,
        ) as { id: string } | undefined;

      if (existingLink) {
        sqlite
          .prepare(
            `UPDATE network_links SET
               destination_device_id = COALESCE(?, destination_device_id),
               destination_interface = COALESCE(?, destination_interface),
               discovery_protocol = ?, confidence = ?, last_seen_at = ?
             WHERE id = ?`,
          )
          .run(
            targetInfra?.id ?? null,
            nb.remoteInterface,
            nb.protocol,
            nb.confidence,
            now,
            existingLink.id,
          );
      } else {
        sqlite
          .prepare(
            `INSERT INTO network_links
              (id, source_device_id, source_interface, destination_device_id, destination_hostname, destination_interface, discovery_protocol, confidence, last_seen_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            randomUUID(),
            deviceId,
            nb.localInterface,
            targetInfra?.id ?? null,
            nb.remoteHostname,
            nb.remoteInterface,
            nb.protocol,
            nb.confidence,
            now,
          );
      }
      neighborsUpserted++;
    }

    // 4. Upsert MAC address table entries and auto-link matching endpoints
    for (const entry of payload.macTable) {
      const normMac = normalizeMacAddress(entry.macAddress);
      if (!normMac) continue;
      const portRow = sqlite
        .prepare('SELECT id FROM switch_ports WHERE network_device_id = ? AND name = ? LIMIT 1')
        .get(deviceId, entry.portName) as { id: string } | undefined;

      const existingMac = sqlite
        .prepare('SELECT id FROM mac_address_table WHERE mac_address = ? AND network_device_id = ? LIMIT 1')
        .get(normMac, deviceId) as { id: string } | undefined;

      if (existingMac) {
        sqlite
          .prepare('UPDATE mac_address_table SET switch_port_id = ?, vlan_id = ?, updated_at = ? WHERE id = ?')
          .run(portRow?.id ?? null, entry.vlanNumber, now, existingMac.id);
      } else {
        sqlite
          .prepare(
            `INSERT INTO mac_address_table (id, network_device_id, switch_port_id, mac_address, vlan_id, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(randomUUID(), deviceId, portRow?.id ?? null, normMac, entry.vlanNumber, now);
      }
      macEntriesUpserted++;
    }

    // 5. Persist switch metrics history if migration 0003 table exists, else record structured telemetry snapshot event
    if (hasTable(sqlite, 'switch_metrics_history')) {
      sqlite
        .prepare(
          `INSERT INTO switch_metrics_history
            (id, network_device_id, observed_at, cpu_percent, memory_used_percent, temperature_c, uptime_seconds, poe_budget_watts, poe_allocated_watts, transport_mode)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          randomUUID(),
          deviceId,
          payload.telemetry.observedAt,
          payload.telemetry.cpuPercent,
          payload.telemetry.memoryUsedPercent,
          payload.telemetry.temperatureC,
          payload.telemetry.uptimeSeconds,
          payload.telemetry.poeBudgetWatts,
          payload.telemetry.poeAllocatedWatts,
          payload.transportMode,
        );
      historyRecorded = true;
    } else {
      sqlite
        .prepare(
          `INSERT INTO system_events (id, timestamp, event, resource_type, resource_id, metadata, severity)
           VALUES (?, ?, 'SWITCH_TELEMETRY_SAMPLE', 'NETWORK_DEVICE', ?, ?, 'INFO')`,
        )
        .run(
          randomUUID(),
          payload.telemetry.observedAt,
          deviceId,
          JSON.stringify({
            cpuPercent: payload.telemetry.cpuPercent,
            memoryUsedPercent: payload.telemetry.memoryUsedPercent,
            temperatureC: payload.telemetry.temperatureC,
            uptimeSeconds: payload.telemetry.uptimeSeconds,
            poeAllocatedWatts: payload.telemetry.poeAllocatedWatts,
            poeBudgetWatts: payload.telemetry.poeBudgetWatts,
            transportMode: payload.transportMode,
          }),
        );
      historyRecorded = true;
    }
  });

  tx();

  if (params.operatorUserId) {
    await auditAction({
      action: 'SWITCH_TELEMETRY_INGESTED',
      userId: params.operatorUserId,
      resourceType: 'NETWORK_DEVICE',
      resourceId: deviceId,
      metadata: {
        portsUpserted,
        neighborsUpserted,
        macEntriesUpserted,
        transportMode: payload.transportMode,
      },
    });
  }

  return { portsUpserted, neighborsUpserted, macEntriesUpserted, historyRecorded };
}

export function getSwitchMonitoringOverview(
  deviceId: string,
  sqlite: Database.Database = getSqlite(),
) {
  const dev = sqlite
    .prepare(
      'SELECT id, manufacturer, model, os_version, snmp_credential_id, snmp_community, uptime_seconds, last_seen_at FROM network_devices WHERE id = ?',
    )
    .get(deviceId) as
    | {
        id: string;
        manufacturer: string | null;
        model: string | null;
        os_version: string | null;
        snmp_credential_id: string | null;
        snmp_community: string | null;
        uptime_seconds: number | null;
        last_seen_at: number | null;
      }
    | undefined;

  if (!dev) return null;

  const readiness = evaluateSwitchMonitoringReadiness({
    manufacturer: dev.manufacturer,
    model: dev.model,
    osVersion: dev.os_version,
    restconfEnabledEnv: process.env['SWITCH_RESTCONF_ENABLED'] === 'true',
    snmpCredentialConfigured: Boolean(dev.snmp_credential_id || dev.snmp_community),
  });

  const ports = sqlite
    .prepare(
      'SELECT name, description, admin_status, operational_status, speed, trunk_mode, access_vlan, last_updated_at FROM switch_ports WHERE network_device_id = ? ORDER BY interface_index, name',
    )
    .all(deviceId) as Array<{
    name: string;
    description: string | null;
    admin_status: string | null;
    operational_status: string | null;
    speed: number | null;
    trunk_mode: number | null;
    access_vlan: number | null;
    last_updated_at: number | null;
  }>;

  const links = sqlite
    .prepare(
      'SELECT source_interface, destination_hostname, destination_interface, discovery_protocol, confidence, last_seen_at FROM network_links WHERE source_device_id = ?',
    )
    .all(deviceId) as Array<{
    source_interface: string | null;
    destination_hostname: string | null;
    destination_interface: string | null;
    discovery_protocol: string;
    confidence: string;
    last_seen_at: number | null;
  }>;

  const schedule: SwitchPollSchedule = {
    deviceId,
    enabled: false,
    intervalSeconds: validatePollIntervalSeconds(Number(process.env['SWITCH_POLL_INTERVAL_SECONDS'] ?? 300)),
    protocols: readiness.availableTransports.includes('RESTCONF_READ_ONLY') ? ['RESTCONF'] : [],
    lastPolledAt: dev.last_seen_at,
    lastError: readiness.blockedTransports[0]?.reason ?? null,
  };

  return {
    readiness,
    schedule,
    uptimeSeconds: dev.uptime_seconds,
    lastSeenAt: dev.last_seen_at,
    ports,
    links,
  };
}

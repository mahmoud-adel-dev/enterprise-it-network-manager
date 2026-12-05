const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const Database = require('better-sqlite3');

const {
  computeInterfaceUtilizationPercent,
  parseSnmpIfTableRows,
  evaluateSwitchMonitoringReadiness,
} = require('../src/lib/cisco-snmp-adapter.ts');
const {
  classifySwitchChangeImpact,
  buildSwitchRollbackChecklist,
  computeLineDiff,
} = require('../src/lib/cisco-config.ts');

test('Cisco SNMP adapter parses ifTable rows, guards counter wraps, and reports missing net-snmp honestly', () => {
  const ports = parseSnmpIfTableRows([
    {
      ifIndex: 1,
      ifDescr: 'GigabitEthernet1/0/1',
      ifAlias: 'Uplink-Core',
      ifAdminStatus: 1,
      ifOperStatus: 1,
      ifHighSpeedMbps: 1000,
      ifInOctets: 12_500_000,
      ifOutOctets: 25_000_000,
      ifInErrors: 0,
      ifOutErrors: 0,
      isTrunk: true,
      poeWatts: 15.4,
    },
  ]);
  assert.equal(ports.length, 1);
  assert.equal(ports[0].operStatus, 'UP');
  assert.equal(ports[0].duplex, 'FULL');
  assert.equal(ports[0].poeEnabled, true);

  const util = computeInterfaceUtilizationPercent({
    prevInOctets: 10_000_000,
    prevOutOctets: 10_000_000,
    currInOctets: 22_500_000, // 12.5MB over 10s on 1000Mbps = 10 Mbps = 1%
    currOutOctets: 22_500_000,
    elapsedSeconds: 10,
    speedMbps: 1000,
  });
  assert.equal(util.rxPercent, 1);
  assert.equal(util.txPercent, 1);

  // Wrap counter returns null instead of negative math
  assert.equal(
    computeInterfaceUtilizationPercent({
      prevInOctets: 5000,
      prevOutOctets: 5000,
      currInOctets: 100,
      currOutOctets: 6000,
      elapsedSeconds: 10,
      speedMbps: 1000,
    }),
    null,
  );

  const readiness = evaluateSwitchMonitoringReadiness({
    manufacturer: 'Cisco',
    model: 'Catalyst 9300-24T',
    osVersion: 'IOS-XE 17.6',
    restconfEnabledEnv: false,
    snmpCredentialConfigured: true,
  });
  assert.ok(readiness.blockedTransports.some((b) => b.transport === 'SNMPv3'));
  assert.ok(readiness.blockedTransports.some((b) => b.transport === 'RESTCONF'));
});

test('Cisco change impact classifier escalates core/trunk/mgmt changes and generates rollback checklist + line diff', () => {
  const impact = classifySwitchChangeImpact({
    switchHostname: 'CORE-SW-01',
    switchModel: 'C9300-24T',
    proposal: 'Modify switchport trunk allowed vlan add 40 on interface Gi1/0/24 and update interface Vlan10 mgmt.',
  });
  assert.equal(impact.level, 'CRITICAL');
  assert.equal(impact.requiresOutOfBandRecovery, true);
  assert.ok(impact.protectedTargetsTouched.length >= 2);

  const checklist = buildSwitchRollbackChecklist({
    switchHostname: 'CORE-SW-01',
    switchModel: 'C9300-24T',
    managementIp: '10.10.0.2',
    baselineSnapshotId: '12345678-abcd-efgh',
    impact,
  });
  assert.ok(checklist.some((step) => step.includes('configure replace')));
  assert.ok(!checklist.some((step) => step.includes('reload in 10')));

  const diff = computeLineDiff('vlan 10\n name USERS\n', 'vlan 10\n name CORP_USERS\n');
  assert.ok(diff.some((d) => d.kind === 'REMOVED' && d.text.includes('USERS')));
  assert.ok(diff.some((d) => d.kind === 'ADDED' && d.text.includes('CORP_USERS')));
});

test('Switch telemetry ingestion persists ports, deduplicated LLDP links, MAC table, and history metrics in temp DB', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epm-cisco-'));
  const dbPath = path.join(dir, 'cisco.sqlite');
  const db = new Database(dbPath);
  const realLoad = Module._load;
  try {
    const migDir = path.resolve(__dirname, '../src/server/db/migrations');
    for (const file of ['0000_wise_richard_fisk.sql', '0001_parched_the_professor.sql', '0002_switch_config_vault.sql', '0003_phase2_enterprise.sql']) {
      db.exec(fs.readFileSync(path.join(migDir, file), 'utf8').replaceAll('--> statement-breakpoint', ';'));
    }

    Module._load = function (request, parent, isMain) {
      if (request === 'server-only') return {};
      if (request === '@/server/db') return { getSqlite: () => db, db: null };
      if (request === '@/server/services/audit') return { auditAction: async () => {}, recordSystemEvent: async () => {} };
      if (request.startsWith('@/')) {
        return realLoad.call(this, path.resolve(__dirname, '../src', request.slice(2)), parent, isMain);
      }
      return realLoad.call(this, request, parent, isMain);
    };

    const monitor = require('../src/server/services/cisco-monitor.ts');
    db.prepare(
      `INSERT INTO network_devices (id, hostname, management_ip, device_type, manufacturer, model, status, created_at)
       VALUES ('sw-core', 'CORE-SW', '10.10.0.2', 'SWITCH', 'Cisco', 'C9300-24T', 'ONLINE', ?),
              ('sw-acc', 'ACCESS-SW', '10.10.0.3', 'SWITCH', 'Cisco', 'C2960X-24', 'ONLINE', ?)`,
    ).run(Date.now(), Date.now());

    const res1 = await monitor.ingestSwitchTelemetry({
      deviceId: 'sw-core',
      payload: {
        managementIp: '10.10.0.2',
        transportMode: 'FIXTURE_INGEST',
        telemetry: {
          observedAt: Date.now(),
          uptimeSeconds: 86400,
          cpuPercent: 18,
          memoryUsedPercent: 42,
          temperatureC: 39,
          poeBudgetWatts: 715,
          poeAllocatedWatts: 120,
        },
        interfaces: [
          {
            ifIndex: 1,
            portName: 'Gi1/0/1',
            description: 'To Access Switch',
            adminStatus: 'UP',
            operStatus: 'UP',
            speedMbps: 1000,
            duplex: 'FULL',
            isTrunk: true,
            vlanNumber: 1,
            inOctets: 1000,
            outOctets: 2000,
            inErrors: 0,
            outErrors: 0,
            poeEnabled: false,
            poeWatts: null,
          },
        ],
        neighbors: [
          {
            protocol: 'LLDP',
            localInterface: 'Gi1/0/1',
            remoteHostname: 'ACCESS-SW',
            remoteManagementIp: '10.10.0.3',
            remoteInterface: 'Gi0/24',
            remotePlatform: 'Cisco 2960X',
            confidence: 'CONFIRMED',
          },
        ],
        macTable: [{ macAddress: 'aa-bb-cc-dd-ee-01', vlanNumber: 10, portName: 'Gi1/0/1' }],
      },
      sqlite: db,
    });

    assert.equal(res1.portsUpserted, 1);
    assert.equal(res1.neighborsUpserted, 1);
    assert.equal(res1.macEntriesUpserted, 1);
    assert.equal(res1.historyRecorded, true);

    // Reverse neighbor announcement from ACCESS-SW must reuse/not duplicate link row
    await monitor.ingestSwitchTelemetry({
      deviceId: 'sw-acc',
      payload: {
        managementIp: '10.10.0.3',
        transportMode: 'FIXTURE_INGEST',
        telemetry: {
          observedAt: Date.now(),
          uptimeSeconds: 43200,
          cpuPercent: 12,
          memoryUsedPercent: 35,
          temperatureC: null,
          poeBudgetWatts: null,
          poeAllocatedWatts: null,
        },
        interfaces: [],
        neighbors: [
          {
            protocol: 'LLDP',
            localInterface: 'Gi0/24',
            remoteHostname: 'CORE-SW',
            remoteManagementIp: '10.10.0.2',
            remoteInterface: 'Gi1/0/1',
            remotePlatform: 'Cisco C9300',
            confidence: 'CONFIRMED',
          },
        ],
        macTable: [],
      },
      sqlite: db,
    });

    const linkCount = db.prepare('SELECT count(*) AS c FROM network_links').get().c;
    assert.equal(linkCount, 1);
  } finally {
    Module._load = realLoad;
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

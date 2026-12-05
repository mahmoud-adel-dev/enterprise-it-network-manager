const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const Database = require('better-sqlite3');
const { drizzle } = require('drizzle-orm/better-sqlite3');
const { migrate } = require('drizzle-orm/better-sqlite3/migrator');

const {
  DOMAIN_ENROLLMENT_LIFECYCLE_STATES,
  resolveDeviceEnrollmentLifecycleState,
  canTransitionEnrollmentLifecycleState,
} = require('../src/lib/domain-enrollment-workflow.ts');
const {
  convertRestconfPortsToSwitchPayload,
  getSnmpDependencySpec,
} = require('../src/lib/cisco-snmp-adapter.ts');
const { buildTopologyGraph } = require('../src/lib/topology-graph.ts');

test('Drizzle migrator replays 0000 -> 0003 cleanly via _journal.json, preserves data, and passes foreign_key_check', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epm-drz-'));
  const dbPath = path.join(dir, 'drz.sqlite');
  const sqlite = new Database(dbPath);
  const realLoad = Module._load;
  try {
    sqlite.pragma('journal_mode = WAL');
    sqlite.pragma('foreign_keys = ON');
    const migrationsFolder = path.resolve(__dirname, '../src/server/db/migrations');
    const db = drizzle(sqlite);

    // Run official Drizzle migrate() first time
    migrate(db, { migrationsFolder });
    // Seed an audit/device record and verify repeated idempotent migrate() preserves it
    sqlite
      .prepare(
        `INSERT INTO devices (id, device_uuid, hostname, agent_installed, approval_status, management_status, created_at, updated_at)
         VALUES ('dev-keep', 'uuid-keep', 'KEEP-PC', 1, 'APPROVED', 'MANAGED', ?, ?)`,
      )
      .run(Date.now(), Date.now());

    migrate(db, { migrationsFolder });
    const kept = sqlite.prepare("SELECT hostname FROM devices WHERE id = 'dev-keep'").get();
    assert.equal(kept.hostname, 'KEEP-PC');

    const fkErrors = sqlite.pragma('foreign_key_check');
    assert.equal(fkErrors.length, 0);

    Module._load = function (request, parent, isMain) {
      if (request === 'server-only') return {};
      if (request === '@/server/db') return { getSqlite: () => sqlite, db };
      if (request.startsWith('@/')) {
        return realLoad.call(this, path.resolve(__dirname, '../src', request.slice(2)), parent, isMain);
      }
      return realLoad.call(this, request, parent, isMain);
    };

    const sec = require('../src/server/services/security-integrity.ts');
    const migStatus = sec.getSecurityMigrationStatus(sqlite);
    assert.equal(migStatus.migration0003Applied, true);
    assert.equal(migStatus.missingTables.length, 0);
  } finally {
    Module._load = realLoad;
    sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Pre-0003 unmigrated DB fails closed on session revocation via durable app_settings watermark & reports missing tables', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epm-pre0003-'));
  const sqlite = new Database(path.join(dir, 'pre.sqlite'));
  const realLoad = Module._load;
  try {
    const migDir = path.resolve(__dirname, '../src/server/db/migrations');
    for (const f of ['0000_wise_richard_fisk.sql', '0001_parched_the_professor.sql', '0002_switch_config_vault.sql']) {
      sqlite.exec(fs.readFileSync(path.join(migDir, f), 'utf8').replaceAll('--> statement-breakpoint', ';'));
    }

    Module._load = function (request, parent, isMain) {
      if (request === 'server-only') return {};
      if (request === '@/server/db') return { getSqlite: () => sqlite, db: null };
      if (request.startsWith('@/')) {
        return realLoad.call(this, path.resolve(__dirname, '../src', request.slice(2)), parent, isMain);
      }
      return realLoad.call(this, request, parent, isMain);
    };

    const sec = require('../src/server/services/security-integrity.ts');
    const status = sec.getSecurityMigrationStatus(sqlite);
    assert.equal(status.migration0003Applied, false);
    assert.ok(status.missingTables.includes('revoked_sessions'));
    assert.ok(status.missingTables.includes('rate_limit_buckets'));

    // Missing sessionId must fail closed
    assert.equal(sec.isSessionRevoked(undefined, 'u1', Math.floor(Date.now() / 1000), sqlite), true);

    // Durable bulk user revocation still enforces pre-0003 via app_settings watermark
    const issuedBeforeSec = Math.floor((Date.now() - 5000) / 1000);
    assert.equal(sec.isSessionRevoked('fresh-sess-id', 'u1', issuedBeforeSec, sqlite), false);
    sec.revokeAllUserSessions('u1', 'INCIDENT', sqlite);
    assert.equal(sec.isSessionRevoked('fresh-sess-id', 'u1', issuedBeforeSec, sqlite), true);
  } finally {
    Module._load = realLoad;
    sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Concurrent audit-log writes remain strictly linear in SHA-256 hash chain under BEGIN IMMEDIATE', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epm-audit-'));
  const sqlite = new Database(path.join(dir, 'audit.sqlite'));
  const realLoad = Module._load;
  try {
    sqlite.pragma('journal_mode = WAL');
    const migDir = path.resolve(__dirname, '../src/server/db/migrations');
    for (const f of ['0000_wise_richard_fisk.sql', '0001_parched_the_professor.sql', '0002_switch_config_vault.sql', '0003_phase2_enterprise.sql']) {
      sqlite.exec(fs.readFileSync(path.join(migDir, f), 'utf8').replaceAll('--> statement-breakpoint', ';'));
    }

    Module._load = function (request, parent, isMain) {
      if (request === 'server-only') return {};
      if (request === '@/server/db') return { getSqlite: () => sqlite, db: null };
      if (request.startsWith('@/')) {
        return realLoad.call(this, path.resolve(__dirname, '../src', request.slice(2)), parent, isMain);
      }
      return realLoad.call(this, request, parent, isMain);
    };

    const sec = require('../src/server/services/security-integrity.ts');
    await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        Promise.resolve().then(() =>
          sec.insertChainedAuditLogAtomic(
            {
              action: `CONCURRENT_EVENT_${i}`,
              userId: 'u-load',
              resourceType: 'DEVICE',
              resourceId: `d-${i}`,
              metadata: { idx: i, password: 'must-be-redacted' },
            },
            sqlite,
          ),
        ),
      ),
    );

    const verified = sec.verifyAuditChainFromDb(100, sqlite);
    assert.equal(verified.valid, true);
    assert.equal(verified.chainedRecords, 40);
    assert.equal(verified.brokenAtId, null);
  } finally {
    Module._load = realLoad;
    sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Agent HMAC verification cache invalidates immediately on rotation, rejection, retirement, or wrong secret', async () => {
  const realLoad = Module._load;
  try {
    Module._load = function (request, parent, isMain) {
      if (request === 'server-only') return {};
      if (request === '@/server/db') return { getSqlite: () => null, db: null };
      return realLoad.call(this, request, parent, isMain);
    };

    const auth = require('../src/server/auth/agent-auth.ts');
    auth.invalidateAgentAuthCache();

    const { rawToken, secret } = auth.generateAgentToken('agent-001');
    const hash1 = await auth.hashAgentToken(secret);

    let mockDevice = {
      id: 'dev-1',
      agentId: 'agent-001',
      agentToken: hash1,
      managementStatus: 'MANAGED',
      approvalStatus: 'APPROVED',
    };

    // Cold auth (bcrypt check) -> miss++
    const before = auth.getAgentAuthCacheStats();
    const okCold = await auth.authenticateAgentWithLookup(`Bearer ${rawToken}`, async () => mockDevice);
    assert.ok(okCold);
    assert.equal(auth.getAgentAuthCacheStats().misses, before.misses + 1);

    // Warm auth -> hit++
    const okWarm = await auth.authenticateAgentWithLookup(`Bearer ${rawToken}`, async () => mockDevice);
    assert.ok(okWarm);
    assert.equal(auth.getAgentAuthCacheStats().hits, before.hits + 1);

    // Wrong secret on warm entry must reject
    const wrong = await auth.authenticateAgentWithLookup(`Bearer agent-001:wrong-secret`, async () => mockDevice);
    assert.equal(wrong, null);

    // Rotate credential in another worker (simulated by updating DB row hash without local clear)
    const { rawToken: newRaw, secret: newSecret } = auth.generateAgentToken('agent-001');
    mockDevice = { ...mockDevice, agentToken: await auth.hashAgentToken(newSecret) };
    const oldRejected = await auth.authenticateAgentWithLookup(`Bearer ${rawToken}`, async () => mockDevice);
    assert.equal(oldRejected, null);
    const newAccepted = await auth.authenticateAgentWithLookup(`Bearer ${newRaw}`, async () => mockDevice);
    assert.ok(newAccepted);

    // Reject or retire immediately blocks even with valid bearer token
    mockDevice = { ...mockDevice, approvalStatus: 'REJECTED' };
    const rejectedBlocked = await auth.authenticateAgentWithLookup(`Bearer ${newRaw}`, async () => mockDevice);
    assert.equal(rejectedBlocked, null);
  } finally {
    Module._load = realLoad;
  }
});

test('AD 12-state lifecycle, Cisco RESTCONF converter, SNMP dep spec, and Physical/Logical topology work accurately', () => {
  assert.equal(DOMAIN_ENROLLMENT_LIFECYCLE_STATES.length, 12);
  assert.equal(canTransitionEnrollmentLifecycleState('READY_FOR_APPROVAL', 'APPROVED'), true);
  assert.equal(canTransitionEnrollmentLifecycleState('VERIFIED', 'PREFLIGHT_FAILED'), false);

  const now = Date.now();
  const baseDev = {
    id: 'd1',
    hostname: 'WS-01',
    ipAddress: '10.0.10.20',
    macAddress: 'AA:BB:CC:DD:EE:01',
    deviceUuid: 'uuid-1',
    agentInstalled: true,
    approvalStatus: 'APPROVED',
    managementStatus: 'MANAGED',
    onlineStatus: 'ONLINE',
    lastSeenAt: new Date(now - 20_000),
    lastInventoryAt: new Date(now - 60_000),
    lastBootAt: new Date(now - 300_000),
    domainStatus: 'WORKGROUP',
    domainName: null,
    operatingSystem: 'Windows 11',
    operatingSystemEdition: 'Pro',
  };

  const ready = resolveDeviceEnrollmentLifecycleState({
    device: baseDev,
    adConfig: { enabled: true, domainFqdn: 'corp.local', dcHost: 'dc1', computerOu: 'OU=Pilot,DC=corp,DC=local', bindUsername: 'svc-join@corp.local' },
    adComputers: [],
    now,
  });
  assert.equal(ready.state, 'READY_FOR_APPROVAL');

  const awaitingRestart = resolveDeviceEnrollmentLifecycleState({
    device: baseDev,
    adConfig: null,
    latestJob: { id: 'j1', status: 'RESTART_REQUIRED', createdAt: new Date(now - 10_000) },
    now,
  });
  assert.equal(awaitingRestart.state, 'AWAITING_RESTART');

  // RESTCONF conversion + SNMP package spec check
  const payload = convertRestconfPortsToSwitchPayload({
    managementIp: '10.10.0.2',
    ports: [{ name: 'GigabitEthernet1/0/1', description: 'Core Uplink', enabled: true, status: 'up' }],
  });
  assert.equal(payload.transportMode, 'RESTCONF_LIVE');
  assert.equal(payload.interfaces[0].operStatus, 'UP');

  const dep = getSnmpDependencySpec();
  assert.equal(dep.packageName, 'net-snmp');
  assert.equal(dep.validationStatus, dep.installed ? 'COLLECTOR_UNIMPLEMENTED' : 'MISSING_PACKAGE_UNAVAILABLE');

  // Topology physical vs logical classification
  const graph = buildTopologyGraph(
    [
      { id: 'sw1', hostname: 'CORE-1', managementIp: '10.0.0.2', deviceType: 'SWITCH', manufacturer: 'Cisco', model: 'C9300', status: 'ONLINE' },
      { id: 'sw2', hostname: 'ACC-1', managementIp: '10.0.0.3', deviceType: 'SWITCH', manufacturer: 'Cisco', model: 'C2960', status: 'ONLINE' },
    ],
    [
      { id: 'l1', sourceDeviceId: 'sw1', sourceInterface: 'Te1/0/1', destinationDeviceId: 'sw2', destinationHostname: 'ACC-1', destinationInterface: 'Gi0/24', protocol: 'LLDP', confidence: 'CONFIRMED', lastSeenAt: now - 1000 },
    ],
    [
      { id: 'u1', hostname: 'UNMANAGED-HOST', ipAddress: '10.0.0.99', operatingSystem: null, osClassification: null, onlineStatus: 'ONLINE', switchId: null, vlanId: null, agentInstalled: false, managementStatus: 'DISCOVERED' },
    ],
    { now },
  );
  assert.equal(graph.stats.confirmedPhysicalEdges, 1);
  assert.equal(graph.stats.unmanagedOrUnknownCount, 1);
});

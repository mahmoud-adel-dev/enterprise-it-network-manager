const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const Database = require('better-sqlite3');

const {
  evaluateDomainEnrollmentPreflight,
  evaluatePostEnrollmentVerification,
} = require('../src/lib/domain-enrollment-workflow.ts');
const {
  validateDiagnosticPayload,
  isAllowedDiagnosticType,
} = require('../src/lib/endpoint-diagnostics.ts');

test('AD enrollment preflight enforces identity, edition, AD conflict, delegated account, and maintenance window', () => {
  const now = Date.now();
  const baseDevice = {
    id: 'dev-1',
    hostname: 'FIN-WS-01',
    ipAddress: '10.10.20.15',
    macAddress: 'AA:BB:CC:11:22:33',
    deviceUuid: 'uuid-1',
    agentInstalled: true,
    approvalStatus: 'APPROVED',
    managementStatus: 'MANAGED',
    onlineStatus: 'ONLINE',
    lastSeenAt: new Date(now - 30_000),
    lastInventoryAt: new Date(now - 600_000),
    domainStatus: 'WORKGROUP',
    domainName: null,
    operatingSystem: 'Windows 11',
    operatingSystemEdition: 'Pro',
  };
  const adConfig = {
    enabled: true,
    domainFqdn: 'corp.local',
    dcHost: 'dc01.corp.local',
    computerOu: 'OU=Pilot,DC=corp,DC=local',
    bindUsername: 'svc-epm-join@corp.local',
    useLdaps: true,
  };

  const passRes = evaluateDomainEnrollmentPreflight({
    device: baseDevice,
    adConfig,
    adComputers: [],
    maintenanceWindow: 'CHG-2026-100 (Sun 02:00)',
    recoveryConfirmed: true,
    now,
  });
  assert.equal(passRes.eligible, true);
  assert.equal(passRes.recommendedPath, 'AUTOMATED_PILOT_ELIGIBLE');
  assert.equal(passRes.warnings.length, 0);

  // Windows 11 Home must be blocked
  const homeRes = evaluateDomainEnrollmentPreflight({
    device: { ...baseDevice, operatingSystemEdition: 'Home' },
    adConfig,
    maintenanceWindow: 'CHG-2026-100',
    recoveryConfirmed: true,
    now,
  });
  assert.equal(homeRes.eligible, false);
  assert.equal(homeRes.recommendedPath, 'UNSUPPORTED_HOME_EDITION');

  // Shared Domain Administrator account produces explicit least-privilege warning
  const adminWarn = evaluateDomainEnrollmentPreflight({
    device: baseDevice,
    adConfig: { ...adConfig, bindUsername: 'Administrator@corp.local' },
    maintenanceWindow: 'CHG-2026-100',
    recoveryConfirmed: true,
    now,
  });
  assert.ok(adminWarn.warnings.some((w) => w.includes('delegated service account')));

  // Post-enrollment verification enforces two-person check + reboot timestamp
  const postFailSameUser = evaluatePostEnrollmentVerification({
    requestCreatedAt: new Date(now - 3600_000),
    requestedByUserId: 'admin-1',
    verifyingUserId: 'admin-1',
    expectedDomainFqdn: 'corp.local',
    targetOu: 'OU=Pilot,DC=corp,DC=local',
    device: {
      ...baseDevice,
      domainStatus: 'DOMAIN_JOINED',
      domainName: 'corp.local',
      lastBootAt: new Date(now - 60_000),
    },
    matchingAdObjects: [
      {
        samAccountName: 'FIN-WS-01$',
        dnsHostname: 'fin-ws-01.corp.local',
        distinguishedName: 'CN=FIN-WS-01,OU=Pilot,DC=corp,DC=local',
        enabled: true,
        correlatedDeviceId: 'dev-1',
        lastSyncAt: new Date(now - 30_000),
      },
    ],
    secureChannelConfirmed: true,
    loginConfirmed: true,
    ticket: 'CHG-2026-100',
    now,
  });
  assert.equal(postFailSameUser.verified, false);
  assert.ok(postFailSameUser.failures.some((f) => f.includes('Two-person rule')));
});

test('Endpoint diagnostics strictly reject unallowlisted shell operations and persist typed health summaries in temp DB', async () => {
  assert.equal(isAllowedDiagnosticType('EXECUTE_POWERSHELL_SCRIPT'), false);
  assert.equal(isAllowedDiagnosticType('HEALTH_SNAPSHOT'), true);

  const bad = validateDiagnosticPayload({ diagnosticType: 'ARBITRARY_SHELL', cmd: 'whoami' });
  assert.equal(bad.ok, false);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epm-diag-'));
  const db = new Database(path.join(dir, 'diag.sqlite'));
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

    const diagSvc = require('../src/server/services/endpoint-diagnostics.ts');
    db.prepare(
      `INSERT INTO devices (id, device_uuid, hostname, agent_installed, approval_status, management_status, created_at, updated_at)
       VALUES ('d1', 'uuid-d1', 'FIN-PC-1', 1, 'APPROVED', 'MANAGED', ?, ?)`,
    ).run(Date.now(), Date.now());

    const req = await diagSvc.requestEndpointDiagnostic({
      deviceId: 'd1',
      diagnosticType: 'HEALTH_SNAPSHOT',
      requestedByUserId: 'u1',
      requestedByUsername: 'admin',
      maintenanceWindow: 'CHG-123',
      sqlite: db,
    });
    assert.equal(req.status, 'PENDING');

    const pending = diagSvc.getPendingDiagnosticsForDevice('d1', db);
    assert.equal(pending.length, 1);

    await diagSvc.recordEndpointDiagnosticResult({
      deviceId: 'd1',
      payload: {
        requestId: req.id,
        diagnosticType: 'HEALTH_SNAPSHOT',
        observedAt: new Date().toISOString(),
        cpuPercent: 27.5,
        memoryUsedPercent: 61.2,
      },
      sqlite: db,
    });

    const history = diagSvc.listEndpointDiagnosticHistory('d1', 10, db);
    assert.equal(history[0].status, 'COMPLETED');
    assert.equal(history[0].result.cpuPercent, 27.5);
  } finally {
    Module._load = realLoad;
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

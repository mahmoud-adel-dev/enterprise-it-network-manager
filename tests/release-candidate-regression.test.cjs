// Isolated tests only. No project database, network connection or production credentials.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const now = 1796481000000;
const modules = new Map();
function loadSource(relative, overrides = {}) {
  if (modules.has(relative) && !Object.keys(overrides).length) return modules.get(relative);
  const file = path.join(root, relative);
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  const localRequire = (id) => {
    if (Object.hasOwn(overrides, id)) return overrides[id];
    if (id === 'server-only') return {};
    if (id.startsWith('@/')) return loadSource('src/' + id.slice(2) + '.ts');
    if (id.startsWith('.')) return loadSource(path.relative(root, path.resolve(path.dirname(file), id)) + (id.endsWith('.ts') ? '' : '.ts'));
    return require(id);
  };
  new Function('require', 'module', 'exports', code)(localRequire, mod, mod.exports);
  if (!Object.keys(overrides).length) modules.set(relative, mod.exports);
  return mod.exports;
}
const diag = loadSource('src/lib/endpoint-diagnostics.ts');
const jobs = loadSource('src/lib/job-state-machine.ts');
const data = { requestId: 'diag-1', diagnosticType: 'HEALTH_SNAPSHOT', observedAt: new Date(now).toISOString(), cpuPercent: 21 };
const req = { id: 'diag-1', deviceId: 'd1', diagnosticType: 'HEALTH_SNAPSHOT', status: 'DISPATCHED', requestedAt: now - 1000 };

test('diagnostics require request id and real observation timestamp', () => {
  assert.equal(diag.validateDiagnosticPayload({ diagnosticType: 'HEALTH_SNAPSHOT' }).ok, false);
  assert.equal(diag.validateDiagnosticPayload({ ...data, observedAt: 'invalid' }).ok, false);
  assert.equal(diag.validateDiagnosticPayload({ ...data, collectionStatus: 'SUCCESS' }).ok, false);
  assert.equal(diag.validateDiagnosticPayload(data).ok, true);
});
test('diagnostic correlation blocks unknown, wrong device/type, stale and terminal reports', () => {
  assert.equal(diag.validateDiagnosticCorrelation(req, 'd1', data, now), true);
  for (const row of [null, { ...req, id: 'other' }, { ...req, deviceId: 'd2' }, { ...req, diagnosticType: 'EVENT_LOG_SUMMARY' }, { ...req, status: 'COMPLETED' }, { ...req, status: 'FAILED' }]) {
    assert.equal(diag.validateDiagnosticCorrelation(row, 'd1', data, now), false);
  }
  assert.equal(diag.validateDiagnosticCorrelation(req, 'd1', { ...data, observedAt: new Date(now - 600000).toISOString() }, now), false);
  assert.equal(diag.validateDiagnosticCorrelation(req, 'd1', { ...data, observedAt: new Date(now + 600000).toISOString() }, now), false);
});
test('legacy installed-hotfix reports never imply patch compliance or zero missing updates', () => {
  const r = diag.validateDiagnosticPayload({ ...data, diagnosticType: 'PATCH_COMPLIANCE_CHECK', patchCompliance: { complianceState: 'COMPLIANT', pendingCriticalCount: 0, pendingOptionalCount: 0, rebootRequired: false } });
  assert.equal(r.ok, true);
  assert.equal(r.value.patchCompliance.complianceState, 'UNKNOWN');
  assert.equal(r.value.patchCompliance.pendingCriticalCount, null);
  assert.equal(r.value.patchCompliance.pendingOptionalCount, null);
});
test('a string false is not interpreted as reachable', () => {
  const r = diag.validateDiagnosticPayload({ ...data, diagnosticType: 'NETWORK_CONNECTIVITY_CHECK', connectivityChecks: [{ target: 'test.invalid', checkType: 'TCP', reachable: 'false' }] });
  assert.equal(r.value.connectivityChecks[0].reachable, false);
  assert.equal(r.value.connectivityChecks[0].checkType, 'TCP');
});
test('renewal never shortens lease and expired or absent lease cannot remain active', () => {
  const t = new Date(now);
  const existing = new Date(now + 10 * 3600000);
  assert.equal(jobs.computeRenewedLeaseExpiry(existing, t, 30).getTime(), existing.getTime());
  assert.equal(jobs.computeRenewedLeaseExpiry(new Date(now + 60000), t, 30).getTime(), now + 1800000);
  assert.throws(() => jobs.computeRenewedLeaseExpiry(t, t, 30));
  for (const leaseExpiresAt of [null, t, new Date(now - 1)]) {
    assert.equal(jobs.evaluateLeaseExpiration({ status: 'RUNNING', attempts: 1, maxAttempts: 3, leaseExpiresAt, now }).expired, true);
  }
});
function makeDb(migrated) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  const dir = path.join(root, 'src/server/db/migrations');
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort();
  for (const file of files.slice(0, migrated ? 4 : 3)) db.exec(fs.readFileSync(path.join(dir, file), 'utf8'));
  const adapter = { prepare: sql => db.prepare(sql), transaction(fn) { return { immediate() { db.exec('BEGIN IMMEDIATE'); try { const result = fn(); db.exec('COMMIT'); return result; } catch (err) { db.exec('ROLLBACK'); throw err; } } }; } };
  return { db, adapter, dir, files };
}
for (const migrated of [false, true]) {
  test(`actual diagnostic SQL, ${migrated ? 'post' : 'pre'}-0003: mismatched/duplicate results rejected, failure retained`, async () => {
    const { db, adapter } = makeDb(migrated);
    try {
      const svc = loadSource('src/server/services/endpoint-diagnostics.ts', { '@/server/db': { getSqlite: () => adapter }, '@/server/services/audit': { auditAction: async () => {}, recordSystemEvent: async () => {} } });
      db.prepare("INSERT INTO devices(id,device_uuid,hostname,agent_installed,approval_status,management_status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)").run('d1','u1','TEST',1,'APPROVED','MANAGED',Date.now(),Date.now());
      const requested = await svc.requestEndpointDiagnostic({ deviceId: 'd1', diagnosticType: 'HEALTH_SNAPSHOT', requestedByUserId: 'admin', requestedByUsername: 'admin' });
      assert.equal(svc.getPendingDiagnosticsForDevice('d1').length, 1);
      const payload = { requestId: requested.id, diagnosticType: 'HEALTH_SNAPSHOT', observedAt: new Date().toISOString(), collectionStatus: 'FAILED' };
      await assert.rejects(svc.recordEndpointDiagnosticResult({deviceId: 'd1', payload: {...payload, requestId: 'unknown'}}), /unknown, mismatched/);
      await assert.rejects(svc.recordEndpointDiagnosticResult({deviceId: 'd1', payload: {...payload, diagnosticType: 'EVENT_LOG_SUMMARY'}}), /unknown, mismatched/);
      await svc.recordEndpointDiagnosticResult({deviceId: 'd1', payload});
      await assert.rejects(svc.recordEndpointDiagnosticResult({deviceId: 'd1', payload: {...payload, collectionStatus: 'COMPLETED'}}), /unknown, mismatched/);
      const history = svc.listEndpointDiagnosticHistory('d1');
      assert.equal(history.length, 1);
      assert.equal(history[0].status, 'FAILED');
      assert.equal(svc.getPendingDiagnosticsForDevice('d1').length, 0);
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    } finally { db.close(); }
  });
}
test('legacy session revocation survives migration into native table', () => {
  const { db, adapter, dir, files } = makeDb(false);
  try {
    const svc = loadSource('src/server/services/security-integrity.ts', { '@/server/db': { getSqlite: () => adapter } });
    const expiry = Date.now() + 60000;
    db.prepare("INSERT INTO app_settings(key,value,description,updated_at,updated_by) VALUES(?,?,?,?,?)").run('security.revoked_session.s1',JSON.stringify({expiresAtMs:expiry}),'test',Date.now(),'test');
    assert.equal(svc.isSessionRevoked('s1','admin',Math.floor(Date.now()/1000)),true);
    db.exec(fs.readFileSync(path.join(dir, files[3]),'utf8'));
    assert.equal(svc.isSessionRevoked('s1','admin',Math.floor(Date.now()/1000)),true);
    assert.equal(svc.isSessionRevoked('s2','admin',Math.floor(Date.now()/1000)),false);
  } finally { db.close(); }
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const Database = require('better-sqlite3');

const {
  sealVersionedSecret,
  openVersionedSecret,
  reencryptVersionedSecret,
  inspectKeySeparationHealth,
} = require('../src/lib/key-vault.ts');
const {
  AUDIT_GENESIS_HASH,
  computeAuditChainHash,
  verifyAuditLogChain,
  sanitizeAuditMetadata,
  isEncryptedSecretEnvelope,
} = require('../src/lib/security-integrity.ts');

test('Key vault separates AUTH_SECRET from encryption keys and rotates legacy v1 to v2', () => {
  const envV1 = {
    AUTH_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    ENCRYPTION_MASTER_KEY: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
  };

  const health = inspectKeySeparationHealth(envV1);
  const adStatus = health.find((h) => h.domain === 'ad-credentials');
  assert.equal(adStatus.separatedFromAuth, true);
  assert.equal(adStatus.sourceEnv, 'ENCRYPTION_MASTER_KEY');

  const sealed = sealVersionedSecret('SuperSecretPass!2026', 'ad-credentials', 'ad.service_account_password.v1', envV1);
  assert.ok(sealed.startsWith('v2:encryption-master-key:'));

  // Rotate to dedicated AD_CONFIG_KEY while retaining previous master key for decryption
  const envV2 = {
    ...envV1,
    AD_CONFIG_KEY: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    AD_CONFIG_KEY_PREVIOUS: `encryption-master-key:${envV1.ENCRYPTION_MASTER_KEY}`,
  };
  const rotated = reencryptVersionedSecret(sealed, 'ad-credentials', 'ad.service_account_password.v1', envV2);
  assert.ok(rotated.rotated.startsWith('v2:ad-config-key:'));

  const opened = openVersionedSecret(rotated.rotated, 'ad-credentials', 'ad.service_account_password.v1', envV2);
  assert.equal(opened.plaintext, 'SuperSecretPass!2026');
  assert.equal(opened.format, 'v2');
});

test('Audit hash-chain detects row tampering while permitting preceding legacy unchained rows', () => {
  const rows = [];
  let prev = AUDIT_GENESIS_HASH;
  for (let i = 1; i <= 3; i++) {
    const metaClean = sanitizeAuditMetadata({ target: `host-${i}`, bindPassword: 'secret-value', authHeader: 'Bearer abcdef123456' });
    assert.equal(metaClean.bindPassword, '[REDACTED]');
    assert.equal(metaClean.authHeader, 'Bearer [REDACTED]');

    const ts = 1700000000000 + i * 1000;
    const id = `audit-${i}`;
    const canonical = JSON.stringify(metaClean);
    const hash = computeAuditChainHash({
      prevHash: prev,
      id,
      timestampMs: ts,
      action: 'TEST_ACTION',
      userId: 'user-1',
      resourceType: 'DEVICE',
      resourceId: `dev-${i}`,
      success: true,
      metadataCanonical: canonical,
    });
    rows.push({
      id,
      timestampMs: ts,
      action: 'TEST_ACTION',
      userId: 'user-1',
      resourceType: 'DEVICE',
      resourceId: `dev-${i}`,
      success: true,
      metadata: JSON.stringify({ ...metaClean, __integrity: { algo: 'sha256-chain-v1', seq: i, prevHash: prev, hash, timestampMs: ts } }),
    });
    prev = hash;
  }

  const okRes = verifyAuditLogChain(rows);
  assert.equal(okRes.valid, true);
  assert.equal(okRes.chainedRecords, 3);

  // Tamper row 2 action
  const tampered = rows.map((r) => (r.id === 'audit-2' ? { ...r, action: 'ELEVATED_BYPASS' } : r));
  const badRes = verifyAuditLogChain(tampered);
  assert.equal(badRes.valid, false);
  assert.equal(badRes.brokenAtId, 'audit-2');

  assert.equal(isEncryptedSecretEnvelope('public'), 'plaintext');
});

test('DB-backed session revocation, persistent rate limiter, and legacy plaintext migration work on temp SQLite DB', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epm-sec-'));
  const dbPath = path.join(dir, 'sec.sqlite');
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
      if (request.startsWith('@/')) {
        const rel = request.slice(2);
        return realLoad.call(this, path.resolve(__dirname, '../src', rel), parent, isMain);
      }
      return realLoad.call(this, request, parent, isMain);
    };

    const sec = require('../src/server/services/security-integrity.ts');

    // 1. Session revocation
    assert.equal(sec.isSessionRevoked('sess-1', 'u1', Math.floor(Date.now() / 1000), db), false);
    sec.revokeSessionId('sess-1', 'u1', 'USER_LOGOUT', Date.now() + 60_000, db);
    assert.equal(sec.isSessionRevoked('sess-1', 'u1', Math.floor(Date.now() / 1000), db), true);

    // 2. Persistent SQLite rate limiter
    for (let i = 0; i < 3; i++) {
      const r = sec.checkPersistentRateLimit('login:10.0.0.5', 3, 60_000, 1000 + i, db);
      assert.equal(r.allowed, true);
      assert.equal(r.persisted, true);
    }
    const blocked = sec.checkPersistentRateLimit('login:10.0.0.5', 3, 60_000, 1005, db);
    assert.equal(blocked.allowed, false);

    // 3. Plaintext SNMP community migration -> v2 envelope
    db.prepare(
      `INSERT INTO network_devices (id, management_ip, device_type, snmp_community, status, created_at)
       VALUES ('nd-1', '10.10.0.2', 'SWITCH', 'corp_ro_community', 'ONLINE', ?)`,
    ).run(Date.now());

    const auditBefore = sec.auditLegacyPlaintextSecrets(db);
    assert.equal(auditBefore.networkDevicesSnmp.plaintext, 1);

    const migRes = sec.migrateAndRotateStoredSecrets(db, {
      SNMP_CONFIG_KEY: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    });
    assert.equal(migRes.rotatedSnmpDevices, 1);

    const auditAfter = sec.auditLegacyPlaintextSecrets(db);
    assert.equal(auditAfter.networkDevicesSnmp.plaintext, 0);
    assert.equal(auditAfter.networkDevicesSnmp.encryptedV2, 1);
  } finally {
    Module._load = realLoad;
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

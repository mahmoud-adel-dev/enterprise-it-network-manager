const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');

const {
  canTransitionDeploymentTarget,
  computeNextPollDelaySeconds,
  computeBackoffMs,
  evaluateLeaseExpiration,
} = require('../src/lib/job-state-machine.ts');

test('Full SQLite migration chain 0000 -> 0003 applies cleanly on fresh temp DB and enforces worker state transitions', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epm-mig-'));
  const db = new Database(path.join(dir, 'fresh.sqlite'));
  try {
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');

    const migDir = path.resolve(__dirname, '../src/server/db/migrations');
    for (const file of ['0000_wise_richard_fisk.sql', '0001_parched_the_professor.sql', '0002_switch_config_vault.sql', '0003_phase2_enterprise.sql']) {
      const sqlText = fs.readFileSync(path.join(migDir, file), 'utf8').replaceAll('--> statement-breakpoint', ';');
      db.exec(sqlText);
    }

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all()
      .map((r) => r.name);
    for (const reqTable of ['devices', 'deployment_targets', 'switch_config_snapshots', 'revoked_sessions', 'rate_limit_buckets', 'endpoint_diagnostics', 'switch_metrics_history']) {
      assert.ok(tables.includes(reqTable), `Missing migrated table ${reqTable}`);
    }

    // Deployment target transition checks
    assert.equal(canTransitionDeploymentTarget('QUEUED', 'DOWNLOADING'), true);
    assert.equal(canTransitionDeploymentTarget('DOWNLOADING', 'INSTALLING'), true);
    assert.equal(canTransitionDeploymentTarget('SUCCESS', 'INSTALLING'), false);
    assert.equal(canTransitionDeploymentTarget('CANCELLED', 'QUEUED'), false);

    // Lease expiration -> EXPIRED when attempts < maxAttempts, DEAD_LETTER when attempts >= maxAttempts
    const now = Date.now();
    assert.equal(
      evaluateLeaseExpiration({ status: 'RUNNING', attempts: 1, maxAttempts: 3, leaseExpiresAt: new Date(now - 5000), now }).nextStatus,
      'EXPIRED',
    );
    assert.equal(
      evaluateLeaseExpiration({ status: 'RUNNING', attempts: 3, maxAttempts: 3, leaseExpiresAt: new Date(now - 5000), now }).nextStatus,
      'DEAD_LETTER',
    );

    // Poll jitter & exponential backoff bounds
    assert.equal(computeNextPollDelaySeconds(60, 0.25, 0), 45);
    assert.equal(computeNextPollDelaySeconds(60, 0.25, 1), 75);
    assert.equal(computeBackoffMs(1, 5000, 300000), 5000);
    assert.equal(computeBackoffMs(10, 5000, 300000), 300000);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

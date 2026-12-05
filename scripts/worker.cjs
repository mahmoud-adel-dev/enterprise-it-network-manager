'use strict';
const path = require('node:path');
const { createRequire } = require('node:module');
const nextRequire = createRequire(require.resolve('next/package.json'));
nextRequire('@next/env').loadEnvConfig(process.cwd(), false);
const Database = require('better-sqlite3');

const dbPath = path.resolve(process.env.DATABASE_PATH || 'data/endpoint-manager.sqlite');
const db = new Database(dbPath, { fileMustExist: true });
db.pragma('busy_timeout=5000');
db.pragma('foreign_keys=ON');

const maxConcurrency = Math.max(1, Math.min(Number(process.env.WORKER_CONCURRENCY || 5), 50));
const intervalSeconds = Number(process.env.WORKER_POLL_INTERVAL_SECONDS || 10);
if (!Number.isFinite(intervalSeconds) || intervalSeconds < 1 || intervalSeconds > 3600) {
  throw new Error('Invalid WORKER_POLL_INTERVAL_SECONDS (must be between 1 and 3600).');
}

function tableExists(name) {
  const row = db
    .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=? LIMIT 1")
    .get(name);
  return Boolean(row && row.ok);
}

const tick = db.transaction(() => {
  const now = Date.now();

  // 1. Mark stale interrupted discovery runs as FAILED (never mark interrupted scans as COMPLETED).
  db.prepare(
    "UPDATE discovery_runs SET status='FAILED', errors=?, completed_at=? WHERE status IN ('PENDING','RUNNING') AND started_at < ?"
  ).run(
    JSON.stringify(['Discovery interrupted or exceeded 20 minutes; review partial observations.']),
    now,
    now - 20 * 60000
  );

  // 2. Unenrolled discovered devices cannot reliably claim WORKGROUP vs DOMAIN_JOINED.
  db.prepare(
    "UPDATE devices SET domain_status='UNKNOWN' WHERE agent_installed=0 AND management_status='DISCOVERED' AND domain_status='WORKGROUP'"
  ).run();

  // 3. Evaluate stale RUNNING job_queue entries (>5m without heartbeat) -> DEAD_LETTER if attempts >= max_attempts, else EXPIRED.
  db.prepare(
    "UPDATE job_queue SET status=CASE WHEN attempts >= max_attempts THEN 'DEAD_LETTER' ELSE 'EXPIRED' END, error_message='Worker heartbeat expired or no validated executor; manual review required', completed_at=? WHERE status='RUNNING' AND COALESCE(worker_heartbeat_at, started_at, created_at) < ?"
  ).run(now, now - 5 * 60000);

  // 4. Legacy domain join queue entries without validated remote executor must never be marked SUCCESS.
  db.prepare(
    "UPDATE domain_join_jobs SET status='FAILED', error_message='Legacy request not executed or verified; manual review required', completed_at=? WHERE status IN ('PENDING','VALIDATING','JOINING','RESTART_REQUIRED','WAITING_FOR_RECONNECT','VERIFYING')"
  ).run(now);

  // 5. Handle expired deployment target leases safely without replaying uncertain remote installs.
  //    Transitions exhausted targets to DEAD_LETTER and others to EXPIRED for explicit operator review.
  db.prepare(`
    UPDATE deployment_targets SET
      status = CASE WHEN attempts >= max_attempts THEN 'DEAD_LETTER' ELSE 'EXPIRED' END,
      error_code = 'LEASE_EXPIRED_MANUAL_REVIEW',
      error_message = 'Execution uncertain after lease expiration; verify endpoint state before re-queuing',
      completed_at = ?,
      lease_token = NULL,
      lease_expires_at = NULL,
      next_attempt_at = NULL
    WHERE status IN ('DOWNLOADING','VERIFYING_PACKAGE','INSTALLING','VERIFYING_INSTALLATION')
      AND (lease_expires_at IS NULL OR lease_expires_at <= ?)
  `).run(now, now);

  // 6. Recompute aggregate deployment job counters and terminal status.
  db.prepare(`
    UPDATE deployment_jobs SET
      success_count=(SELECT count(*) FROM deployment_targets t WHERE t.deployment_job_id=deployment_jobs.id AND t.status='SUCCESS'),
      failure_count=(SELECT count(*) FROM deployment_targets t WHERE t.deployment_job_id=deployment_jobs.id AND t.status IN ('FAILED','DEAD_LETTER','EXPIRED')),
      queued_count=(SELECT count(*) FROM deployment_targets t WHERE t.deployment_job_id=deployment_jobs.id AND t.status IN ('QUEUED','RETRY_PENDING')),
      running_count=(SELECT count(*) FROM deployment_targets t WHERE t.deployment_job_id=deployment_jobs.id AND t.status IN ('DOWNLOADING','VERIFYING_PACKAGE','INSTALLING','VERIFYING_INSTALLATION'))
    WHERE status IN ('QUEUED','RUNNING')
  `).run();

  db.prepare(
    "UPDATE deployment_jobs SET status=CASE WHEN failure_count>0 THEN 'FAILED' ELSE 'COMPLETED' END, completed_at=? WHERE status IN ('QUEUED','RUNNING') AND queued_count=0 AND running_count=0 AND total_targets>0 AND success_count+failure_count=total_targets"
  ).run(now);

  // 7. Bounded retention cleanup for expired rate-limit buckets, revoked sessions, and aged telemetry (>30d)
  if (tableExists('rate_limit_buckets')) {
    db.prepare('DELETE FROM rate_limit_buckets WHERE expires_at < ?').run(now);
  }
  if (tableExists('revoked_sessions')) {
    db.prepare('DELETE FROM revoked_sessions WHERE expires_at < ?').run(now);
  }
  const retentionCutoff = now - 30 * 24 * 60 * 60 * 1000;
  db.prepare('DELETE FROM system_events WHERE timestamp < ?').run(retentionCutoff);
});

console.info(`[Worker] Maintenance worker started (interval=${intervalSeconds}s, maxConcurrency=${maxConcurrency}).`);

let tickCounter = 0;
function run() {
  try {
    tick.immediate();
    tickCounter++;
    // Run passive WAL checkpoint every ~12 ticks (~2 minutes at 10s interval)
    if (tickCounter % 12 === 0) {
      db.pragma('wal_checkpoint(PASSIVE)');
    }
  } catch (e) {
    console.error('[Worker] Maintenance tick failed:', e.message);
    process.exitCode = 1;
    clearInterval(timer);
    if (db.open) db.close();
  }
}

const timer = setInterval(run, intervalSeconds * 1000);
run();

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    console.info(`[Worker] Received ${signal}, shutting down cleanly.`);
    clearInterval(timer);
    if (db.open) db.close();
  });
}

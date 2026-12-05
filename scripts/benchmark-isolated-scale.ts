/**
 * Isolated Multi-Scale Database & Auth Service Benchmark (100, 250, 500, 750, 1000 Endpoints)
 * Runs ONLY against an ephemeral temporary SQLite WAL database created in os.tmpdir().
 * Never modifies data/endpoint-manager.sqlite and never requires running next build.
 *
 * Run: .\node_modules\.bin\tsx.cmd scripts\benchmark-isolated-scale.ts
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { performance } from 'node:perf_hooks';

const realLoad = (Module as unknown as { _load: Function })._load;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number((sorted[idx] ?? 0).toFixed(2));
}

async function runIsolatedBenchmark() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epm-scale-bench-'));
  const dbPath = path.join(dir, 'bench.sqlite');
  const sqlite = new Database(dbPath);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('synchronous = NORMAL');
  sqlite.pragma('busy_timeout = 5000');
  sqlite.pragma('cache_size = -64000');

  const db = drizzle(sqlite);
  const migrationsFolder = path.resolve(process.cwd(), 'src/server/db/migrations');
  migrate(db, { migrationsFolder });

  (Module as unknown as { _load: Function })._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === 'server-only') return {};
    if (request === '@/server/db') return { getSqlite: () => sqlite, db };
    if (request.startsWith('@/')) {
      return realLoad.call(this, path.resolve(process.cwd(), 'src', request.slice(2)), parent, isMain);
    }
    return realLoad.call(this, request, parent, isMain);
  };

  try {
    const auth = require('../src/server/auth/agent-auth.ts');
    const sec = require('../src/server/services/security-integrity.ts');

    const tiers = [100, 250, 500, 750, 1000];
    const maxN = 1000;
    const baseToken = await auth.hashAgentToken('shared-bench-secret');
    const now = Date.now();

    const insertDev = sqlite.prepare(
      `INSERT INTO devices (id, device_uuid, hostname, ip_address, agent_id, agent_token, agent_installed, approval_status, management_status, online_status, last_seen_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, 'APPROVED', 'MANAGED', 'ONLINE', ?, ?, ?)`,
    );
    const endpoints: Array<{ id: string; agentId: string; rawBearer: string }> = [];
    sqlite.transaction(() => {
      for (let i = 1; i <= maxN; i++) {
        const id = `dev-${i}`;
        const agentId = `agent-${i}`;
        const uuid = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
        const ip = `10.99.${Math.floor(i / 250)}.${(i % 250) + 1}`;
        insertDev.run(id, uuid, `BENCH-${i}`, ip, agentId, baseToken, now, now, now);
        endpoints.push({
          id,
          agentId,
          rawBearer: `Bearer ${agentId}:shared-bench-secret`,
        });
      }
    })();

    const selectDevByAgentId = sqlite.prepare(
      'SELECT id, agent_id AS agentId, agent_token AS agentToken, management_status AS managementStatus, approval_status AS approvalStatus FROM devices WHERE agent_id = ?',
    );
    const updateHeartbeatStmt = sqlite.prepare(
      'UPDATE devices SET online_status = ?, last_seen_at = ?, updated_at = ? WHERE id = ?',
    );

    // Part A: Measure uncached cold bcrypt(10) cost on 25 agents
    auth.invalidateAgentAuthCache();
    const coldLatencies: number[] = [];
    const coldStart = performance.now();
    for (const ep of endpoints.slice(0, 25)) {
      const t0 = performance.now();
      await auth.authenticateAgentWithLookup(ep.rawBearer, async (aid: string) => selectDevByAgentId.get(aid));
      coldLatencies.push(performance.now() - t0);
    }
    const coldDurationMs = Math.max(1, performance.now() - coldStart);
    coldLatencies.sort((a, b) => a - b);

    // Warm remaining endpoints once up to 1000
    for (const ep of endpoints.slice(25)) {
      await auth.authenticateAgentWithLookup(ep.rawBearer, async (aid: string) => selectDevByAgentId.get(aid));
    }

    // Part B: Measure 100 / 250 / 500 / 750 / 1000 steady-state HMAC auth + WAL heartbeat + periodic audit chain writes
    const results: Array<{
      tier: number;
      ops: number;
      durationMs: number;
      opsPerSec: number;
      p50Ms: number;
      p95Ms: number;
      maxMs: number;
      rssMb: number;
    }> = [];

    for (const tier of tiers) {
      const slice = endpoints.slice(0, tier);
      const latencies: number[] = [];
      const startBench = performance.now();
      let busyErrors = 0;

      for (let i = 0; i < slice.length; i += 25) {
        const batch = slice.slice(i, i + 25).map(async (ep, idx) => {
          const t0 = performance.now();
          try {
            const dev = await auth.authenticateAgentWithLookup(ep.rawBearer, async (aid: string) => selectDevByAgentId.get(aid));
            if (dev) {
              const ts = Date.now();
              updateHeartbeatStmt.run('ONLINE', ts, ts, ep.id);
              if ((i + idx) % 10 === 0) {
                sec.insertChainedAuditLogAtomic(
                  { action: 'BENCH_EVENT', resourceType: 'DEVICE', resourceId: ep.id, metadata: { tier } },
                  sqlite,
                );
              }
            }
          } catch {
            busyErrors++;
          } finally {
            latencies.push(performance.now() - t0);
          }
        });
        await Promise.all(batch);
      }

      const durationMs = Math.max(1, performance.now() - startBench);
      latencies.sort((a, b) => a - b);
      const rssMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1));
      results.push({
        tier,
        ops: tier,
        durationMs: Number(durationMs.toFixed(1)),
        opsPerSec: Number(((tier * 1000) / durationMs).toFixed(1)),
        p50Ms: percentile(latencies, 50),
        p95Ms: percentile(latencies, 95),
        maxMs: percentile(latencies, 100),
        rssMb,
      });

      if (busyErrors > 0) {
        throw new Error(`Encountered ${busyErrors} SQLITE_BUSY/write errors at tier ${tier}`);
      }
    }

    const auditVerify = sec.verifyAuditChainFromDb(1000, sqlite);
    console.log(
      'ISOLATED_BENCHMARK_RESULTS=' +
        JSON.stringify(
          {
            coldBcryptSample25: {
              durationMs: Number(coldDurationMs.toFixed(1)),
              opsPerSec: Number(((25 * 1000) / coldDurationMs).toFixed(1)),
              p50Ms: percentile(coldLatencies, 50),
              p95Ms: percentile(coldLatencies, 95),
            },
            steadyStateWarmTiers: results,
            auditChainValid: auditVerify.valid,
            auditRecordsChecked: auditVerify.chainedRecords,
          },
          null,
          2,
        ),
    );
  } finally {
    (Module as unknown as { _load: Function })._load = realLoad;
    sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

runIsolatedBenchmark().catch((err) => {
  console.error(err);
  process.exit(1);
});

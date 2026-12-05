/**
 * Multi-Scale Synthetic Endpoint Load Test Harness (Staging / Isolated Test Server Only)
 * Usage (against an isolated staging URL only, NEVER live production):
 *   LOAD_TEST_BASE_URL=http://127.0.0.1:3001 LOAD_TEST_ENROLL_TOKEN=... LOAD_TEST_SCALES=100,250,500,750,1000 npx tsx scripts/load-test-500.ts
 */
const baseUrl = (process.env['LOAD_TEST_BASE_URL'] ?? '').trim();
const enrollToken = (process.env['LOAD_TEST_ENROLL_TOKEN'] ?? '').trim();
const scalesRaw = process.env['LOAD_TEST_SCALES'] ?? '100,250,500,750,1000';
const scales = scalesRaw
  .split(',')
  .map((s) => Number(s.trim()))
  .filter((n) => Number.isFinite(n) && n > 0 && n <= 2000);

if (!baseUrl || !enrollToken) {
  console.log(
    'Synthetic multi-scale load test skipped: set LOAD_TEST_BASE_URL and LOAD_TEST_ENROLL_TOKEN to benchmark an isolated staging instance.',
  );
  process.exit(0);
}

interface ScaleMetrics {
  endpoints: number;
  durationMs: number;
  rps: number;
  ok: number;
  failed: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round(sorted[idx] ?? 0);
}

async function runTier(totalEndpoints: number, concurrency = 25): Promise<ScaleMetrics> {
  const startedAt = Date.now();
  let ok = 0;
  let failed = 0;
  const latencies: number[] = [];

  for (let i = 0; i < totalEndpoints; i += concurrency) {
    const batch = Array.from({ length: Math.min(concurrency, totalEndpoints - i) }, async (_, offset) => {
      const idx = i + offset + 1;
      const reqStart = performance.now();
      try {
        const res = await fetch(`${baseUrl}/api/v1/agent/enroll`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-enrollment-token': enrollToken,
          },
          body: JSON.stringify({
            deviceUuid: `00000000-0000-4000-8000-${String(idx).padStart(12, '0')}`,
            hostname: `LOAD-PC-${String(idx).padStart(4, '0')}`,
            agentVersion: '2.0.0-loadtest',
            operatingSystem: 'Windows 11 Pro',
            osBuild: '22631',
            architecture: 'x64',
          }),
        });
        const elapsed = performance.now() - reqStart;
        latencies.push(elapsed);
        if (res.ok || res.status === 409) {
          const data = (await res.json().catch(() => null)) as {
            deviceId?: string;
            agentToken?: string;
          } | null;
          if (data?.deviceId && data?.agentToken) {
            await fetch(`${baseUrl}/api/v1/agent/heartbeat`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${data.agentToken}`,
              },
              body: JSON.stringify({
                deviceId: data.deviceId,
                agentVersion: '2.0.0-loadtest',
                hostname: `LOAD-PC-${String(idx).padStart(4, '0')}`,
                activeIpAddresses: [`10.99.${Math.floor(idx / 250)}.${(idx % 250) + 1}`],
                macAddresses: ['00:11:22:33:44:55'],
                operatingSystem: 'Windows 11 Pro',
                operatingSystemEdition: 'Pro',
                osVersion: '10.0.22631',
                osBuild: '22631',
                architecture: 'x64',
                uptimeSeconds: 1200,
                diskFreeBytes: 120_000_000_000,
                domainStatus: 'DOMAIN_JOINED',
                domainName: 'corp.local',
                health: 'HEALTHY',
                observedAt: new Date().toISOString(),
              }),
            }).catch(() => null);
          }
          ok++;
        } else {
          failed++;
        }
      } catch {
        latencies.push(performance.now() - reqStart);
        failed++;
      }
    });
    await Promise.all(batch);
  }

  const durationMs = Math.max(1, Date.now() - startedAt);
  latencies.sort((a, b) => a - b);
  return {
    endpoints: totalEndpoints,
    durationMs,
    rps: Number(((totalEndpoints * 1000) / durationMs).toFixed(1)),
    ok,
    failed,
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    maxMs: percentile(latencies, 100),
  };
}

async function runAllTiers() {
  console.log(`Benchmarking ${baseUrl} across scales: [${scales.join(', ')}]`);
  const results: ScaleMetrics[] = [];
  for (const tier of scales) {
    const metrics = await runTier(tier);
    results.push(metrics);
    console.log(
      `[Scale=${metrics.endpoints}] duration=${metrics.durationMs}ms rps=${metrics.rps} ok=${metrics.ok} failed=${metrics.failed} p50=${metrics.p50Ms}ms p95=${metrics.p95Ms}ms max=${metrics.maxMs}ms`,
    );
  }
  console.log(JSON.stringify({ baseUrl, results }, null, 2));
}

runAllTiers().catch((err) => {
  console.error(err);
  process.exit(1);
});

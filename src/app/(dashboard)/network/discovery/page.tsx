import { db } from '@/server/db';
import * as schema from '@/server/db/schema';
import { desc, eq } from 'drizzle-orm';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Radio, Plus, Wifi, AlertTriangle } from 'lucide-react';
import Link from 'next/link';
import { DiscoveryRunsTable } from './discovery-runs-table';
import { detectLocalLanSubnets } from '@/server/services/local-subnets';
import { AutoScanButton } from './auto-scan-button';

export const metadata = { title: 'Network Discovery Scans — Endpoint Manager' };

export const dynamic = 'force-dynamic';

export default async function NetworkDiscoveryPage() {
  const discoveryEnabled = process.env.DISCOVERY_ENABLED === 'true';
  const detectedSubnets = detectLocalLanSubnets();

  const rawRuns = await db
    .select({
      run: schema.discoveryRuns,
      scope: schema.networkScopes,
    })
    .from(schema.discoveryRuns)
    .innerJoin(schema.networkScopes, eq(schema.discoveryRuns.scopeId, schema.networkScopes.id))
    .orderBy(desc(schema.discoveryRuns.createdAt));

  const runsWithResults = await Promise.all(
    rawRuns.map(async ({ run, scope }) => {
      const results = await db
        .select({
          id: schema.discoveryResults.id,
          ipAddress: schema.discoveryResults.ipAddress,
          macAddress: schema.discoveryResults.macAddress,
          hostname: schema.discoveryResults.hostname,
          vendor: schema.discoveryResults.vendor,
          responseMethod: schema.discoveryResults.responseMethod,
        })
        .from(schema.discoveryResults)
        .where(eq(schema.discoveryResults.runId, run.id))
        .orderBy(schema.discoveryResults.ipAddress);

      return {
        id: run.id,
        status: run.status,
        startedAt: run.startedAt,
        completedAt: run.completedAt,
        hostsChecked: run.hostsChecked,
        hostsResponded: run.hostsResponded,
        errors: run.errors,
        createdAt: run.createdAt,
        scope: {
          id: scope.id,
          name: scope.name,
          cidr: scope.cidr,
        },
        results,
      };
    })
  );

  return (
    <div className="p-6 space-y-6 max-w-7xl">
      <div className="flex flex-wrap justify-between items-start gap-4">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Radio className="size-6 text-primary" />
            Network Discovery
          </h1>
          <p className="text-muted-foreground text-sm mt-1">
            Approved private LAN discovery with automatic local subnet detection. An observed IP is not proof of identity, Windows edition, or domain membership.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <AutoScanButton
            detectedSubnets={detectedSubnets}
            discoveryEnabled={discoveryEnabled}
          />
          <Button variant="outline" className="gap-2" asChild>
            <Link href="/network/discovery/new">
              <Plus className="size-4" /> Custom Scan
            </Link>
          </Button>
        </div>
      </div>

      {!discoveryEnabled && (
        <div className="p-4 rounded-xl border border-amber-500/30 bg-amber-500/10 text-sm text-amber-600 dark:text-amber-400 flex items-start gap-3">
          <AlertTriangle className="size-5 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">Network Discovery is currently disabled</p>
            <p className="text-xs mt-0.5 opacity-90">
              Set <code className="font-mono px-1 py-0.5 rounded bg-background/60">DISCOVERY_ENABLED=true</code> in <code className="font-mono px-1 py-0.5 rounded bg-background/60">.env.local</code> and restart the server to enable automatic LAN scanning.
            </p>
          </div>
        </div>
      )}

      {detectedSubnets.length > 0 && (
        <div className="rounded-xl border border-border bg-card/70 p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-sm">
            <div className="p-2 rounded-lg bg-primary/10 text-primary">
              <Wifi className="size-4" />
            </div>
            <div>
              <p className="font-semibold text-foreground text-xs uppercase tracking-wider">
                Auto-Detected Local Server Subnets
              </p>
              <p className="text-xs text-muted-foreground">
                Detected directly from active host network interfaces without manual entry.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {detectedSubnets.map((subnet) => (
              <Badge key={subnet.cidr} variant="outline" className="font-mono text-xs py-1 px-2.5 gap-1.5">
                <span className="size-1.5 rounded-full bg-emerald-500" />
                <span>{subnet.interfaceName}:</span>
                <span className="font-bold text-foreground">{subnet.cidr}</span>
                <span className="text-muted-foreground">({subnet.ipAddress})</span>
              </Badge>
            ))}
          </div>
        </div>
      )}

      <DiscoveryRunsTable runs={runsWithResults} />
    </div>
  );
}

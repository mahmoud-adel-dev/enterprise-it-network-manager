import Link from 'next/link';
import { getServerRoomData } from '@/server/services/server-room';
import { formatBytes, timeAgo } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { AlertTriangle, Cpu, Database, HardDrive, Network, Server, ShieldCheck } from 'lucide-react';

export const metadata = { title: 'Server Room & Infrastructure — Endpoint Manager' };

export const dynamic = 'force-dynamic';

export default async function ServerRoomPage() {
  const data = await getServerRoomData();

  const onlineServers = data.servers.filter((s) => s.onlineStatus === 'ONLINE').length;
  const onlineInfra = data.infrastructure.filter((i) => i.status === 'ONLINE').length;

  return (
    <div className="w-full space-y-6 px-4 sm:px-6 lg:px-8 py-6 max-w-7xl">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b pb-5">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Server className="size-6 text-primary" />
            Server Room &amp; Critical Infrastructure
          </h1>
          <p className="text-muted-foreground text-sm mt-1">
            Centralized monitoring for Windows Servers, Active Directory, switches, rack locations, and infrastructure alerts.
            Unavailable telemetry is explicitly marked rather than estimated.
          </p>
        </div>
        <div className="flex gap-2">
          <Link href="/admin/system-health" className="text-xs px-3 py-2 rounded-lg border hover:bg-muted">
            Platform Health
          </Link>
          <Link href="/network/infrastructure" className="text-xs px-3 py-2 rounded-lg border hover:bg-muted">
            Network Appliances
          </Link>
        </div>
      </div>

      {/* Top KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="border rounded-xl p-4 bg-card space-y-1">
          <div className="text-xs text-muted-foreground">Windows Servers</div>
          <div className="text-2xl font-bold">{data.servers.length}</div>
          <div className="text-xs text-emerald-600 dark:text-emerald-400">
            {onlineServers} Online
          </div>
        </div>

        <div className="border rounded-xl p-4 bg-card space-y-1">
          <div className="text-xs text-muted-foreground">Core &amp; Access Appliances</div>
          <div className="text-2xl font-bold">{data.infrastructure.length}</div>
          <div className="text-xs text-muted-foreground">
            {onlineInfra} Confirmed Online
          </div>
        </div>

        <div className="border rounded-xl p-4 bg-card space-y-1">
          <div className="text-xs text-muted-foreground">Active Directory / DNS</div>
          <div className="text-sm font-bold mt-1">
            {data.services.adEnabled ? data.services.adDomain || 'Configured' : 'Disabled'}
          </div>
          <div className="text-xs text-muted-foreground">
            {data.services.adVerifiedAt
              ? `Verified ${timeAgo(new Date(data.services.adVerifiedAt))}`
              : 'Not Verified'}
          </div>
        </div>

        <div className="border rounded-xl p-4 bg-card space-y-1">
          <div className="text-xs text-muted-foreground">Recent Infrastructure Alerts</div>
          <div className="text-2xl font-bold text-amber-500">{data.recentAlerts.length}</div>
          <div className="text-xs text-muted-foreground">WARN / ERROR system events</div>
        </div>
      </div>

      {/* Core Services Availability Matrix */}
      <section className="border rounded-xl p-5 bg-card space-y-3">
        <h2 className="font-semibold text-base flex items-center gap-2">
          <ShieldCheck className="size-4 text-primary" />
          Core Datacenter Services &amp; Telemetry Availability
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="border rounded-lg p-3 bg-muted/20 space-y-1">
            <div className="font-semibold">Active Directory LDAP/LDAPS</div>
            <Badge variant={data.services.adVerifiedAt ? 'success' : 'secondary'} className="text-[10px]">
              {data.services.adVerifiedAt ? 'Verified' : data.services.adConfigured ? 'Unverified' : 'Not Configured'}
            </Badge>
          </div>
          <div className="border rounded-lg p-3 bg-muted/20 space-y-1">
            <div className="font-semibold">Database Backup Script</div>
            <Badge variant="outline" className="text-[10px]">scripts/Backup-Server.ps1</Badge>
          </div>
          <div className="border rounded-lg p-3 bg-muted/20 space-y-1">
            <div className="font-semibold">DHCP Server Telemetry</div>
            <Badge variant="secondary" className="text-[10px]">Unavailable (No DHCP API)</Badge>
          </div>
          <div className="border rounded-lg p-3 bg-muted/20 space-y-1">
            <div className="font-semibold">Hyper-V / VMware Hosts</div>
            <Badge variant="secondary" className="text-[10px]">Unavailable (No Hypervisor API)</Badge>
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs pt-2 border-t">
          {data.services.hypervisorAdapters.map((h) => (
            <div key={h.platform} className="p-2.5 rounded border bg-muted/10 flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <span className="font-semibold">{h.platform} Adapter</span>
                <Badge variant="outline" className="text-[10px]">{h.status}</Badge>
              </div>
              <span className="text-[11px] text-muted-foreground">{h.requirements}</span>
            </div>
          ))}
        </div>
      </section>

      {/* Rack Allocation Summary */}
      {data.racks.length > 0 && (
        <section className="border rounded-xl p-4 bg-card space-y-2 text-xs">
          <h2 className="font-semibold text-sm">Rack Inventory Summary (Snapshot @ {data.collectedAt})</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {data.racks.map((r) => (
              <div key={`${r.site}-${r.rack}`} className="border rounded-lg p-3 bg-muted/20 space-y-1">
                <div className="font-semibold">{r.site} — {r.rack}</div>
                <div>Devices: {r.onlineCount}/{r.deviceCount} Online</div>
                <div className="text-[11px] text-muted-foreground truncate">
                  Models: {r.models.length ? r.models.join(', ') : 'Unspecified'}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Servers Inventory */}
      <section className="border rounded-xl bg-card overflow-hidden">
        <div className="p-4 border-b bg-muted/20 flex items-center justify-between">
          <h2 className="font-semibold text-base flex items-center gap-2">
            <Database className="size-4 text-primary" />
            Server Inventory ({data.servers.length})
          </h2>
          <span className="text-xs text-muted-foreground">Hardware &amp; disk telemetry requires Agent</span>
        </div>

        {data.servers.length === 0 ? (
          <div className="p-10 text-center text-sm text-muted-foreground">
            No Windows Server endpoints enrolled or discovered yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b bg-muted/40 text-muted-foreground">
                  <th className="text-start px-4 py-2.5 font-medium">Server</th>
                  <th className="text-start px-4 py-2.5 font-medium">OS</th>
                  <th className="text-start px-4 py-2.5 font-medium">CPU / RAM</th>
                  <th className="text-start px-4 py-2.5 font-medium">Disk Free / Total</th>
                  <th className="text-start px-4 py-2.5 font-medium">Last Boot / Seen</th>
                  <th className="text-center px-4 py-2.5 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {data.servers.map((srv) => (
                  <tr key={srv.id} className="hover:bg-muted/10">
                    <td className="px-4 py-3">
                      <Link href={`/devices/${srv.id}`} className="font-semibold text-primary hover:underline">
                        {srv.hostname}
                      </Link>
                      <div className="font-mono text-[11px] text-muted-foreground">{srv.ipAddress ?? 'N/A'}</div>
                    </td>
                    <td className="px-4 py-3">
                      <div>{srv.operatingSystem ?? 'Unknown'}</div>
                      <div className="text-[11px] text-muted-foreground">{srv.domainName ?? srv.domainStatus}</div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1">
                        <Cpu className="size-3 text-muted-foreground" />
                        <span>
                          {srv.cpuCores ? `${srv.cpuCores} Cores` : 'CPU Unavailable'}
                          {srv.cpuUsage !== null ? ` (${srv.cpuUsage}%)` : ''}
                        </span>
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        {srv.totalMemory ? formatBytes(srv.totalMemory) : 'RAM Unavailable'}
                        {srv.ramUsage !== null ? ` (${srv.ramUsage}% used)` : ''}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1">
                        <HardDrive className="size-3 text-muted-foreground" />
                        <span>
                          {srv.diskFree != null && srv.diskTotal != null
                            ? `${formatBytes(srv.diskFree)} free / ${formatBytes(srv.diskTotal)}`
                            : 'Unavailable'}
                        </span>
                      </div>
                      <div className="text-[10px] text-muted-foreground mt-0.5">
                        {srv.eventLogErrors24h !== null ? `EventErr(24h): ${srv.eventLogErrors24h} • ` : ''}
                        {srv.pendingCriticalUpdates !== null ? `Pending Crit Patches: ${srv.pendingCriticalUpdates}` : 'Run diagnostics for event/patch summary'}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">
                      <div>Boot: {srv.lastBootAt ? timeAgo(new Date(srv.lastBootAt)) : 'Unavailable'}</div>
                      <div>Seen: {srv.lastSeenAt ? timeAgo(new Date(srv.lastSeenAt)) : 'Never'} ({srv.freshness})</div>
                    </td>
                    <td className="px-4 py-3 text-center">
                      <Badge variant={srv.onlineStatus === 'ONLINE' ? 'success' : 'secondary'} className="text-[10px]">
                        {srv.onlineStatus}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Rack & Switch Infrastructure + Recent Alerts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="border rounded-xl bg-card overflow-hidden">
          <div className="p-4 border-b bg-muted/20 flex items-center justify-between">
            <h2 className="font-semibold text-sm flex items-center gap-2">
              <Network className="size-4 text-primary" />
              Rack &amp; Switch Infrastructure ({data.infrastructure.length})
            </h2>
          </div>
          {data.infrastructure.length === 0 ? (
            <div className="p-8 text-center text-xs text-muted-foreground">
              No switches or routers registered yet.
            </div>
          ) : (
            <div className="divide-y max-h-80 overflow-y-auto text-xs">
              {data.infrastructure.map((inf) => (
                <div key={inf.id} className="p-3.5 flex items-center justify-between">
                  <div>
                    <div className="font-semibold">{inf.hostname || inf.managementIp}</div>
                    <div className="text-muted-foreground font-mono text-[11px]">
                      {inf.managementIp} • {inf.deviceType} • {inf.manufacturer || ''} {inf.model || ''}
                    </div>
                    <div className="text-[11px] text-muted-foreground">
                      Site: {inf.site || 'Unspecified'} | Rack: {inf.rack || 'Unspecified'}
                    </div>
                  </div>
                  <Badge variant={inf.status === 'ONLINE' ? 'success' : 'secondary'} className="text-[10px]">
                    {inf.status}
                  </Badge>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="border rounded-xl bg-card overflow-hidden">
          <div className="p-4 border-b bg-muted/20 flex items-center justify-between">
            <h2 className="font-semibold text-sm flex items-center gap-2">
              <AlertTriangle className="size-4 text-amber-500" />
              Infrastructure Alert History
            </h2>
          </div>
          {data.recentAlerts.length === 0 ? (
            <div className="p-8 text-center text-xs text-muted-foreground">
              No recent WARN or ERROR system events recorded.
            </div>
          ) : (
            <div className="divide-y max-h-80 overflow-y-auto text-xs">
              {data.recentAlerts.map((alert) => (
                <div key={alert.id} className="p-3.5 flex items-start justify-between gap-3">
                  <div className="space-y-0.5 min-w-0">
                    <div className="font-semibold">{alert.event}</div>
                    {alert.metadata && (
                      <div className="font-mono text-[11px] text-muted-foreground truncate">
                        {alert.metadata}
                      </div>
                    )}
                  </div>
                  <div className="text-end shrink-0">
                    <Badge variant={alert.severity === 'ERROR' ? 'destructive' : 'warning'} className="text-[10px]">
                      {alert.severity}
                    </Badge>
                    <div className="text-[10px] text-muted-foreground mt-1">
                      {timeAgo(new Date(alert.timestamp))}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

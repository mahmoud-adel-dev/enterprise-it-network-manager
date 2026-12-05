import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getSession } from '@/server/auth/session';
import { hasPermission } from '@/server/auth/rbac';
import {
  getSwitch,
  listSnapshots,
  listChanges,
  inspectSnapshot,
  compareSnapshots,
  compareSnapshotLines,
} from '@/server/services/switch-manager';
import { getSwitchMonitoringOverview } from '@/server/services/cisco-monitor';
import {
  buildSwitchRollbackChecklist,
  classifySwitchChangeImpact,
  validManagementIp,
  type ConfigSummary,
  type LineDiffEntry,
} from '@/lib/cisco-config';
import { detectCiscoCapabilities } from '@/lib/cisco-capabilities';
import { ActionForm, LiveInterfaces } from './switch-forms';

export const dynamic = 'force-dynamic';
const btn = 'border rounded px-3 py-2 font-medium';
const input = 'border rounded p-2 w-full';

export default async function SwitchPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ snapshot?: string; compare?: string }>;
}) {
  const s = await getSession();
  if (!s || !(await hasPermission(s.userId, 'network.manage'))) {
    return <p className="p-6">Network management permission required.</p>;
  }

  const { id } = await params;
  const q = await searchParams;
  let dev;
  try {
    dev = getSwitch(id);
  } catch {
    notFound();
  }

  const snapshots = listSnapshots(id);
  const changes = listChanges(id);
  const current = snapshots.find((x) => x.kind === 'RUNNING');
  const selected = snapshots.find((x) => x.id === q.snapshot) || current || snapshots[0];
  const permitted = validManagementIp(dev.management_ip, process.env.SWITCH_MANAGEMENT_IPS);
  const capabilities = detectCiscoCapabilities(dev.manufacturer, dev.model, null);
  const monitoring = getSwitchMonitoringOverview(id);

  let summary: ConfigSummary | undefined;
  let diff: string[] | undefined;
  let lineDiff: LineDiffEntry[] | undefined;
  let error = '';
  try {
    if (selected) summary = inspectSnapshot(id, selected.id);
    if (selected && q.compare) {
      diff = compareSnapshots(id, q.compare, selected.id);
      lineDiff = compareSnapshotLines(id, q.compare, selected.id);
    }
  } catch {
    error = 'Cannot read or compare this backup. Verify vault key and backup integrity.';
  }

  return (
    <main className="p-6 max-w-7xl space-y-5">
      <Link href="/network/switches" className="underline">
        All switches
      </Link>
      <h1 className="text-2xl font-bold">{dev.hostname || dev.management_ip}</h1>
      <p>
        {dev.manufacturer || 'Unknown vendor'} · {dev.model || 'Unknown model'} · {dev.management_ip} · Rack{' '}
        {dev.rack || 'Unknown'}
      </p>

      {/* Capability Profile & Transport Readiness */}
      <div className="border rounded-xl p-4 space-y-2 text-sm">
        <h2 className="font-bold">
          Detected capability profile: {capabilities.family} ({capabilities.os})
        </h2>
        <p className="text-xs text-muted-foreground">
          Protocols: SNMPv3={capabilities.protocols.snmpv3 ? 'Supported' : 'No'} · RESTCONF=
          {capabilities.protocols.restconf ? 'Supported' : 'No'} · NETCONF=
          {capabilities.protocols.netconf ? 'Supported' : 'No'} · HTTPS WebUI=
          {capabilities.protocols.httpsWebUi ? 'Supported' : 'No'}
        </p>
        <p className="text-xs text-muted-foreground">{capabilities.notes}</p>
        {monitoring && (
          <div className="text-xs pt-2 border-t space-y-1">
            <div>
              <strong>Poll Schedule:</strong> Every {monitoring.schedule.intervalSeconds}s · Observed Ports:{' '}
              {monitoring.ports.length} · Neighbor Links: {monitoring.links.length} · Last Seen:{' '}
              {monitoring.lastSeenAt ? new Date(monitoring.lastSeenAt).toISOString() : 'Never polled'}
            </div>
            {monitoring.readiness.blockedTransports.map((b) => (
              <div key={b.transport} className="text-amber-600 dark:text-amber-400">
                [{b.transport} Blocked] {b.reason}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Observed Ports / Neighbor Telemetry */}
      {monitoring && (monitoring.ports.length > 0 || monitoring.links.length > 0) && (
        <section className="border rounded-xl p-4 space-y-3 text-sm">
          <h2 className="font-bold">Observed Switch Ports &amp; Neighbor Links</h2>
          {monitoring.ports.length > 0 && (
            <div className="overflow-auto max-h-64">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b text-left">
                    <th className="py-1.5 px-2">Port</th>
                    <th className="py-1.5 px-2">Admin / Oper</th>
                    <th className="py-1.5 px-2">Speed / Trunk</th>
                    <th className="py-1.5 px-2">Access VLAN</th>
                    <th className="py-1.5 px-2">Description</th>
                    <th className="py-1.5 px-2">Observed</th>
                  </tr>
                </thead>
                <tbody>
                  {monitoring.ports.map((p) => (
                    <tr key={p.name} className="border-b">
                      <td className="py-1.5 px-2 font-mono">{p.name}</td>
                      <td className="py-1.5 px-2">
                        {p.admin_status ?? '—'} / {p.operational_status ?? '—'}
                      </td>
                      <td className="py-1.5 px-2">
                        {p.speed ? `${p.speed} Mbps` : '—'} {p.trunk_mode ? '(Trunk)' : ''}
                      </td>
                      <td className="py-1.5 px-2 font-mono">{p.access_vlan ?? '—'}</td>
                      <td className="py-1.5 px-2">{p.description ?? '—'}</td>
                      <td className="py-1.5 px-2 text-muted-foreground">
                        {p.last_updated_at ? new Date(p.last_updated_at).toISOString() : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {monitoring.links.length > 0 && (
            <div className="text-xs space-y-1">
              <div className="font-semibold">LLDP / CDP Neighbor Links</div>
              {monitoring.links.map((l, idx) => (
                <div key={idx} className="font-mono text-[11px]">
                  [{l.discovery_protocol} • {l.confidence}] {l.source_interface ?? '?'} →{' '}
                  {l.destination_hostname ?? 'Unknown'} ({l.destination_interface ?? '?'})
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      <div className="border rounded-xl p-4 space-y-2">
        <h2 className="font-bold">Management access</h2>
        {permitted ? (
          <a
            className="underline"
            href={'https://' + dev.management_ip + '/'}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open switch HTTPS Web Management
          </a>
        ) : (
          <p>Server administrator must explicitly approve this IP in SWITCH_MANAGEMENT_IPS.</p>
        )}
        <p className="text-sm">
          Use the real switch interface for authorized configuration changes. Verify its certificate. This application
          does not push unverified CLI mutations to any switch.
        </p>
      </div>

      {permitted && process.env.SWITCH_RESTCONF_ENABLED === 'true' && <LiveInterfaces id={id} />}

      {/* Encrypted Configuration Vault */}
      <section className="border rounded-xl p-4 space-y-3">
        <h2 className="font-bold">Encrypted configuration vault</h2>
        <p className="text-sm">
          Export a plain-text configuration from the Cisco Web Management interface. Running and startup exports are
          encrypted at rest and tracked separately.
        </p>
        {permitted && (
          <ActionForm id={id}>
            <input type="hidden" name="operation" value="import" />
            <label className="block">
              Configuration kind
              <select name="kind" className={input}>
                <option>RUNNING</option>
                <option>STARTUP</option>
              </select>
            </label>
            <label className="block">
              Configuration file (UTF-8, max 512 KiB)
              <input className={input} type="file" name="file" required accept=".cfg,.conf,.txt,text/plain" />
            </label>
            <button className={btn}>Import encrypted backup</button>
          </ActionForm>
        )}

        <div className="overflow-auto">
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th>Time</th>
                <th>Kind</th>
                <th>SHA-256 prefix</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {snapshots.map((x) => (
                <tr key={x.id} className="border-t">
                  <td>{new Date(x.created_at).toISOString()}</td>
                  <td>{x.kind}</td>
                  <td className="font-mono">{x.sha256.slice(0, 16)}</td>
                  <td className="space-x-3">
                    <Link className="underline" href={'?snapshot=' + x.id}>
                      View
                    </Link>
                    {permitted && (
                      <a className="underline" href={'/api/network/switch-config/' + x.id} download>
                        Export original
                      </a>
                    )}
                    {selected && selected.id !== x.id && (
                      <Link className="underline" href={'?snapshot=' + selected.id + '&compare=' + x.id}>
                        Compare
                      </Link>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {error && <p role="alert">{error}</p>}
        {summary && (
          <div className="space-y-3">
            <h3 className="font-semibold">
              Imported configuration summary: {selected?.kind} · {summary.hostname || 'Hostname not present'}
            </h3>
            {summary.warnings.map((w, i) => (
              <p key={i} className="text-xs text-muted-foreground">
                {w}
              </p>
            ))}
            <h4 className="font-semibold">VLANs explicitly configured</h4>
            <div className="flex flex-wrap gap-2">
              {summary.vlans.map((v) => (
                <span key={v.id} className="border rounded p-2">
                  {v.id} · {v.name || 'Unnamed'}
                </span>
              ))}
            </div>
            <h4 className="font-semibold">Interfaces in export (not live link state)</h4>
            <div className="overflow-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr>
                    <th>Interface</th>
                    <th>Description</th>
                    <th>Mode</th>
                    <th>Access VLAN</th>
                    <th>Native VLAN</th>
                    <th>Trunk VLANs</th>
                    <th>Shutdown</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.ports.map((p) => (
                    <tr key={p.name} className="border-t">
                      <td>{p.name}</td>
                      <td>{p.description || '—'}</td>
                      <td>{p.mode || 'Unknown'}</td>
                      <td>{p.accessVlan ?? 'Unknown'}</td>
                      <td>{p.nativeVlan ?? 'Unknown'}</td>
                      <td>{p.trunkVlans || 'Unknown'}</td>
                      <td>{p.shutdown === null ? 'Unspecified' : String(p.shutdown)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {diff && (
          <div className="space-y-2">
            <h3 className="font-semibold">Parsed configuration differences &amp; visual line diff</h3>
            {diff.length ? (
              diff.map((d, i) => (
                <p key={i} className="break-all font-mono text-xs border-t py-2">
                  {d}
                </p>
              ))
            ) : (
              <p className="text-xs">No difference in structured parser fields.</p>
            )}
            {lineDiff && lineDiff.length > 0 && (
              <div className="border rounded p-3 bg-muted/20 max-h-72 overflow-auto font-mono text-[11px] space-y-0.5">
                {lineDiff.map((entry, idx) => (
                  <div
                    key={idx}
                    className={
                      entry.kind === 'ADDED'
                        ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 px-1'
                        : entry.kind === 'REMOVED'
                          ? 'bg-red-500/15 text-red-600 dark:text-red-400 px-1'
                          : 'text-muted-foreground px-1'
                    }
                  >
                    {entry.kind === 'ADDED' ? '+ ' : entry.kind === 'REMOVED' ? '- ' : '  '}
                    {entry.text}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Change Control with Impact Classification & Rollback Safeguards */}
      <section className="border rounded-xl p-4 space-y-3">
        <h2 className="font-bold">Change control (impact-classified &amp; two-person reviewed)</h2>
        <p className="text-sm">
          Specify target ports, intended changes, impact, maintenance window, independent recovery access, and rollback
          plan. Trunk, management SVI, spanning-tree, and core switch changes automatically escalate safeguards.
        </p>
        {permitted && current && (
          <ActionForm id={id}>
            <input type="hidden" name="operation" value="propose" />
            <input type="hidden" name="baseline" value={current.id} />
            <label>
              Proposed change
              <textarea className={input} name="proposal" required minLength={10} maxLength={4000} rows={5} />
            </label>
            <button className={btn}>Submit for independent approval</button>
          </ActionForm>
        )}

        {changes.map((c) => {
          const impact = classifySwitchChangeImpact({
            switchHostname: dev.hostname,
            switchModel: dev.model,
            proposal: c.proposal,
          });
          const rollback = buildSwitchRollbackChecklist({
            switchHostname: dev.hostname,
            switchModel: dev.model,
            managementIp: dev.management_ip,
            baselineSnapshotId: c.baseline_id,
            impact,
          });

          return (
            <div key={c.id} className="border rounded p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-semibold">
                  {c.state} · {new Date(c.created_at).toISOString()}
                </p>
                <span className="text-xs font-mono px-2 py-0.5 rounded border">
                  IMPACT: {impact.level}
                </span>
              </div>
              <p className="whitespace-pre-wrap break-words text-sm">{c.proposal}</p>
              {impact.safeguardWarnings.length > 0 && (
                <div className="text-xs text-amber-600 dark:text-amber-400 space-y-0.5">
                  {impact.safeguardWarnings.map((w, idx) => (
                    <div key={idx}>⚠ {w}</div>
                  ))}
                </div>
              )}
              <div className="text-[11px] text-muted-foreground bg-muted/20 p-2 rounded space-y-0.5">
                <div className="font-semibold text-foreground">Rollback &amp; Verification Checklist:</div>
                {rollback.map((step, idx) => (
                  <div key={idx}>{step}</div>
                ))}
              </div>
              <p className="text-xs">
                Requester: {c.created_by} · Reviewer: {c.reviewed_by || 'Not reviewed'} · Baseline: {c.baseline_id} ·
                Verification export: {c.verification_id || 'None'}
              </p>
              {permitted && (c.state === 'PENDING' || c.state === 'APPROVED') && (
                <ActionForm id={id}>
                  <input type="hidden" name="operation" value="review" />
                  <input type="hidden" name="change" value={c.id} />
                  <input type="hidden" name="verification" value={current?.id || ''} />
                  <select name="decision" className={input}>
                    {s.userId !== c.created_by && c.state === 'PENDING' && (
                      <option value="APPROVE">Approve for manual execution</option>
                    )}
                    {s.userId !== c.created_by && c.state === 'APPROVED' && (
                      <option value="REVIEW">Record manual review of new running export</option>
                    )}
                    <option value="CANCEL">Cancel request</option>
                  </select>
                  <button className={btn}>Record decision</button>
                </ActionForm>
              )}
            </div>
          );
        })}
      </section>
    </main>
  );
}

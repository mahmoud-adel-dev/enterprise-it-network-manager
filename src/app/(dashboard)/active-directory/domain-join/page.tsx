import { db } from '@/server/db';
import * as schema from '@/server/db/schema';
import { desc, eq } from 'drizzle-orm';
import { Badge } from '@/components/ui/badge';
import { ShieldCheck, Info, Clock, XCircle, Loader2, Monitor } from 'lucide-react';
import { timeAgo } from '@/lib/utils';
import { domainReadiness } from '@/lib/domain-readiness';
import {
  getEnrollmentExternalIntegrationRequirements,
  resolveDeviceEnrollmentLifecycleState,
} from '@/lib/domain-enrollment-workflow';
import { WINDOWS_COMPATIBILITY_MATRIX } from '@/lib/windows-compat';
import { DomainJoinDialog } from './domain-join-dialog';
import { JobCancelButton } from './job-cancel-button';
import { VerifyJoinButton } from './verify-join-button';

export const metadata = { title: 'Domain Join — Endpoint Manager' };

function JobStatusBadge({ status }: { status: string }) {
  switch (status) {
    case 'AWAITING_MANUAL_JOIN':
      return <Badge variant="outline">Manual change request</Badge>;
    case 'PENDING':
      return <Badge variant="secondary" className="gap-1 text-[10px]"><Clock className="size-3" /> Queued</Badge>;
    case 'JOINING':
    case 'VALIDATING':
      return <Badge variant="default" className="gap-1 text-[10px] bg-blue-600"><Loader2 className="size-3 animate-spin" /> {status}</Badge>;
    case 'VERIFIED_MANUAL':
      return <Badge variant="success">Verified manual join</Badge>;
    case 'SUCCESS':
      return <Badge variant="outline">Legacy success (unverified)</Badge>;
    case 'FAILED':
      return <Badge variant="destructive" className="gap-1 text-[10px]"><XCircle className="size-3" /> Failed</Badge>;
    case 'CANCELLED':
      return <Badge variant="outline" className="text-[10px]">Cancelled</Badge>;
    default:
      return <Badge variant="outline" className="text-[10px]">{status}</Badge>;
  }
}

export default async function DomainJoinPage() {
  const adConfig = await db.select().from(schema.adConfiguration).where(eq(schema.adConfiguration.id, 'singleton')).get();

  const jobs = await db
    .select({
      id: schema.domainJoinJobs.id,
      targetOu: schema.domainJoinJobs.targetOu,
      status: schema.domainJoinJobs.status,
      errorMessage: schema.domainJoinJobs.errorMessage,
      createdAt: schema.domainJoinJobs.createdAt,
      startedAt: schema.domainJoinJobs.startedAt,
      completedAt: schema.domainJoinJobs.completedAt,
      device: {
        id: schema.devices.id,
        hostname: schema.devices.hostname,
        ipAddress: schema.devices.ipAddress,
        operatingSystem: schema.devices.operatingSystem,
      },
    })
    .from(schema.domainJoinJobs)
    .innerJoin(schema.devices, eq(schema.domainJoinJobs.deviceId, schema.devices.id))
    .orderBy(desc(schema.domainJoinJobs.createdAt));

  // Distinguish observed network devices from authenticated endpoint inventory & compute 12-state enrollment lifecycle.
  const [candidates, adComps] = await Promise.all([
    db.select().from(schema.devices).orderBy(schema.devices.hostname),
    db.select().from(schema.adComputers),
  ]);
  const adCompsNormalized = adComps.map((c) => ({ ...c, enabled: Boolean(c.enabled) }));
  const latestJobByDevice = new Map<string, (typeof jobs)[number]>();
  for (const j of jobs) {
    if (!latestJobByDevice.has(j.device.id)) latestJobByDevice.set(j.device.id, j);
  }

  const eligibleDevices = candidates
    .filter((d) => domainReadiness(d).length === 0)
    .map((d) => ({
      id: d.id,
      hostname: d.hostname,
      ipAddress: d.ipAddress,
      operatingSystem: d.operatingSystem,
      domainStatus: d.domainStatus,
    }));

  const lifecycleRows = candidates.map((d) => ({
    device: d,
    lifecycle: resolveDeviceEnrollmentLifecycleState({
      device: d,
      adConfig: adConfig
        ? {
            enabled: adConfig.enabled,
            domainFqdn: adConfig.domainFqdn,
            dcHost: adConfig.ldapEndpoint,
            computerOu: adConfig.computerOu,
            bindUsername: adConfig.serviceAccountUsername,
            useLdaps: adConfig.useLdaps,
          }
        : null,
      adComputers: adCompsNormalized,
      latestJob: latestJobByDevice.get(d.id) ?? null,
    }),
  }));

  const integrationNotice = getEnrollmentExternalIntegrationRequirements();
  const workgroup = candidates.filter((d) => d.agentInstalled && d.domainStatus === 'WORKGROUP');
  const observedOnly = candidates.filter((d) => !d.agentInstalled);
  const unknown = candidates.filter((d) => d.agentInstalled && d.domainStatus === 'UNKNOWN');
  return (
    <div className="p-6 space-y-6 max-w-7xl">
      <div className="flex justify-between items-start">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <ShieldCheck className="size-6 text-primary" />
            Active Directory Domain Join
          </h1>
          <p className="text-muted-foreground text-sm mt-1">
            Readiness screening and manual change requests. No automated join or reboot is available in this safety build.
          </p>
        </div>
        <DomainJoinDialog devices={eligibleDevices} defaultOu={adConfig?.computerOu || null} />
      </div>

      {/* Architectural Support Notice */}
      <div className="border border-border/80 rounded-xl p-4 bg-muted/20 flex items-start gap-3">
        <Info className="size-5 text-blue-500 shrink-0 mt-0.5" />
        <div className="text-xs space-y-1">
          <p className="font-semibold text-foreground">Domain Join Engine & Execution Mechanics</p>
          <p className="text-muted-foreground leading-relaxed">
            {integrationNotice.agentArchitectureConstraint} Supported execution paths: {integrationNotice.supportedExecutionMechanisms.join(' | ')}
          </p>
        </div>
      </div>

      {/* Configuration Summary Card */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="border rounded-xl p-4 bg-card">
          <h4 className="text-sm font-medium text-muted-foreground mb-1">Target Domain</h4>
          <p className="font-mono text-sm font-semibold">{adConfig?.domainFqdn || 'Not Configured'}</p>
        </div>
        <div className="border rounded-xl p-4 bg-card">
          <h4 className="text-sm font-medium text-muted-foreground mb-1">Default Computer OU</h4>
          <p className="font-mono text-xs truncate" title={adConfig?.computerOu || 'Default Domain Computers Container'}>
            {adConfig?.computerOu || 'Default Computers Container'}
          </p>
        </div>
        <div className="border rounded-xl p-4 bg-card">
          <h4 className="text-sm font-medium text-muted-foreground mb-1">Preliminary candidates</h4>
          <p className="text-2xl font-bold text-amber-500">{eligibleDevices.length}</p>
        </div>
      </div>

      <section className="border rounded-xl p-4 space-y-3">
        <h3 className="font-semibold">LAN enrollment triage</h3>
        <p className="text-sm text-muted-foreground">Network observations do not establish Windows edition, domain membership or administrative access. Local IT must identify and approve devices without an Agent. Windows 7 requires separate legacy review.</p>
        <p className="text-sm">Observed without Agent: {observedOnly.length} | Agent-reported workgroup: {workgroup.length} | Agent-reported unknown: {unknown.length}</p>
        <p className="text-sm text-muted-foreground">For approved local enrollment use scripts/Local-DomainEnrollment.ps1 from the project. It runs locally, defaults to read-only checks, and requires an explicit operator action to join. No remote join or automatic reboot is sent by this dashboard.</p>
        <div className="overflow-x-auto max-h-96">
          <table className="w-full text-sm">
            <thead><tr className="border-b text-left"><th className="p-2">Device</th><th className="p-2">Reported OS</th><th className="p-2">Lifecycle State</th><th className="p-2">Orchestration Action / Blocker</th></tr></thead>
            <tbody>{lifecycleRows.filter((r) => r.lifecycle.state !== 'VERIFIED').map(({ device: d, lifecycle }) => (
              <tr key={d.id} className="border-b">
                <td className="p-2">{d.hostname}<div className="text-xs text-muted-foreground">{d.ipAddress}</div></td>
                <td className="p-2">{d.operatingSystem || 'Unverified'} {d.operatingSystemEdition ? `(${d.operatingSystemEdition})` : ''}</td>
                <td className="p-2"><Badge variant={lifecycle.state === 'READY_FOR_APPROVAL' ? 'success' : lifecycle.state === 'FAILED' || lifecycle.state === 'RECOVERY_REQUIRED' ? 'destructive' : 'outline'} className="text-[10px] font-mono">{lifecycle.state}</Badge></td>
                <td className="p-2 text-xs">{lifecycle.detail}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </section>

      {/* Windows Compatibility Matrix */}
      <section className="border rounded-xl p-4 bg-card space-y-3">
        <h3 className="font-semibold text-sm">Windows Endpoint &amp; Agent Compatibility Matrix</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b bg-muted/40 text-muted-foreground">
                <th className="text-start px-3 py-2 font-medium">OS Family</th>
                <th className="text-start px-3 py-2 font-medium">Editions</th>
                <th className="text-start px-3 py-2 font-medium">.NET 8 Agent</th>
                <th className="text-start px-3 py-2 font-medium">AD Domain Join</th>
                <th className="text-start px-3 py-2 font-medium">Support Policy &amp; Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {WINDOWS_COMPATIBILITY_MATRIX.map((row) => (
                <tr key={row.family}>
                  <td className="px-3 py-2 font-semibold">{row.family}</td>
                  <td className="px-3 py-2 text-muted-foreground">{row.editions}</td>
                  <td className="px-3 py-2">
                    <Badge variant={row.agentSupport === 'FULL_DOTNET8' ? 'success' : 'destructive'} className="text-[10px]">
                      {row.agentSupport === 'FULL_DOTNET8' ? 'Supported' : 'Legacy (No .NET 8)'}
                    </Badge>
                  </td>
                  <td className="px-3 py-2">
                    <Badge variant={row.domainJoinSupport === 'SUPPORTED' ? 'success' : 'secondary'} className="text-[10px]">
                      {row.domainJoinSupport === 'SUPPORTED'
                        ? 'Eligible'
                        : row.domainJoinSupport === 'UNSUPPORTED_HOME'
                          ? 'Unsupported (Home)'
                          : 'Local IT Only'}
                    </Badge>
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">{row.workflowNotes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Job History Table */}
      <div className="space-y-3">
        <h3 className="font-semibold text-base flex items-center gap-2">
          <Clock className="size-4 text-primary" />
          Domain Join Task Queue & History
        </h3>

        {jobs.length === 0 ? (
          <div className="border rounded-xl p-16 text-center text-muted-foreground bg-muted/10">
            <ShieldCheck className="size-12 mx-auto mb-3 opacity-30" />
            <p className="font-medium text-lg text-foreground">No domain join requests submitted</p>
            <p className="text-sm mt-1">Select an eligible endpoint to record a manual change request.</p>
            <div className="mt-4 inline-block">
              <DomainJoinDialog devices={eligibleDevices} defaultOu={adConfig?.computerOu || null} />
            </div>
          </div>
        ) : (
          <div className="border rounded-xl overflow-hidden bg-card">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/40 text-muted-foreground">
                  <th className="text-left px-4 py-3 font-medium">Endpoint</th>
                  <th className="text-left px-4 py-3 font-medium">Target OU</th>
                  <th className="text-center px-4 py-3 font-medium">Status</th>
                  <th className="text-left px-4 py-3 font-medium">Error / Diagnostics</th>
                  <th className="text-left px-4 py-3 font-medium">Requested</th>
                  <th className="text-right px-4 py-3 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {jobs.map((job) => (
                  <tr key={job.id} className="hover:bg-muted/10 transition-colors">
                    <td className="px-4 py-3">
                      <div className="font-medium flex items-center gap-1.5">
                        <Monitor className="size-4 text-muted-foreground" />
                        {job.device.hostname}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {job.device.ipAddress || 'DHCP'} • {job.device.operatingSystem || 'Windows'}
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] text-muted-foreground max-w-xs truncate" title={job.targetOu || ''}>
                      {job.targetOu || 'Default Computers OU'}
                    </td>
                    <td className="px-4 py-3 text-center">
                      <JobStatusBadge status={job.status} />
                    </td>
                    <td className="px-4 py-3 text-xs text-destructive">
                      {job.errorMessage || '—'}
                    </td>
                    <td className="px-4 py-3 text-xs text-muted-foreground whitespace-nowrap">
                      {timeAgo(job.createdAt)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {job.status === 'AWAITING_MANUAL_JOIN' && (
                          <VerifyJoinButton jobId={job.id} hostname={job.device.hostname} />
                        )}
                        <JobCancelButton jobId={job.id} status={job.status} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

'use server';
import { db } from '@/server/db';
import * as schema from '@/server/db/schema';
import { eq, and, inArray } from 'drizzle-orm';
import { getSession } from '@/server/auth/session';
import { hasPermission } from '@/server/auth/rbac';
import {
  evaluateDomainEnrollmentPreflight,
  evaluatePostEnrollmentVerification,
} from '@/lib/domain-enrollment-workflow';
import { revalidatePath } from 'next/cache';
export interface DomainJoinResponse { success: boolean; error?: string; jobId?: string; }
export async function queueDomainJoinAction(formData: FormData): Promise<DomainJoinResponse> {
  const session = await getSession();
  if (!session || !(await hasPermission(session.userId, 'domain.join'))) return { success: false, error: 'Forbidden.' };
  const deviceId = String(formData.get('deviceId') ?? '').trim();
  const maintenanceWindow = String(formData.get('maintenanceWindow') ?? '').trim() || 'CHG-PILOT-WINDOW';
  const recoveryConfirmed = formData.get('recoveryConfirmed') === 'on';
  if (!recoveryConfirmed) return { success: false, error: 'Confirm an independent recovery path and approved maintenance window.' };
  try {
    const jobId = db.transaction(tx => {
      const d = tx.select().from(schema.devices).where(eq(schema.devices.id, deviceId)).get();
      if (!d) throw new Error('Device not found.');
      const cfg = tx.select().from(schema.adConfiguration).where(eq(schema.adConfiguration.id, 'singleton')).get();
      if (!cfg?.enabled || !cfg.domainFqdn || !cfg.computerOu) throw new Error('Configure the target domain and dedicated pilot OU first.');
      const adComps = tx.select().from(schema.adComputers).all().map((c) => ({
        ...c,
        enabled: Boolean(c.enabled),
      }));
      const preflight = evaluateDomainEnrollmentPreflight({
        device: d,
        adConfig: {
          enabled: cfg.enabled,
          domainFqdn: cfg.domainFqdn,
          dcHost: cfg.ldapEndpoint,
          computerOu: cfg.computerOu,
          bindUsername: cfg.serviceAccountUsername,
          useLdaps: cfg.useLdaps,
        },
        adComputers: adComps,
        maintenanceWindow,
        recoveryConfirmed,
      });
      if (!preflight.eligible) throw new Error(preflight.blockers.join(' '));
      const targetOu = String(formData.get('targetOu') ?? '').trim() || cfg.computerOu;
      if (targetOu.toLowerCase() !== cfg.computerOu.toLowerCase()) throw new Error('Only the configured pilot OU is permitted.');
      const old = tx.select({id:schema.domainJoinJobs.id}).from(schema.domainJoinJobs).where(and(eq(schema.domainJoinJobs.deviceId,deviceId), inArray(schema.domainJoinJobs.status,['PENDING','VALIDATING','JOINING','RESTART_REQUIRED','WAITING_FOR_RECONNECT','VERIFYING','AWAITING_MANUAL_JOIN']))).get();
      if (old) throw new Error('An open request already exists for this device.');
      const job = tx.insert(schema.domainJoinJobs).values({deviceId, targetOu, requestedBy:session.userId, status:'AWAITING_MANUAL_JOIN',errorMessage:`Manual enrollment window: ${maintenanceWindow}. Follow documented Local-DomainEnrollment.ps1 & Secure Channel checks.`}).returning({id:schema.domainJoinJobs.id}).get();
      tx.insert(schema.auditLogs).values({action:'DOMAIN_JOIN_MANUAL_REQUEST',userId:session.userId,usernameSnapshot:session.username,resourceType:'DOMAIN_JOIN_JOB',resourceId:job.id,metadata:JSON.stringify({domain:cfg.domainFqdn, targetOu, maintenanceWindow, recoveryConfirmed:true, preflightWarnings:preflight.warnings})}).run();
      return job.id;
    }, {behavior:'immediate'});
    revalidatePath('/active-directory/domain-join');
    return {success:true,jobId};
  } catch(err) { return {success:false,error:err instanceof Error ? err.message : 'Request failed.'}; }
}
export async function cancelDomainJoinAction(jobId: string): Promise<DomainJoinResponse> {
  const session = await getSession();
  if (!session || !(await hasPermission(session.userId, 'domain.join'))) return {success:false,error:'Forbidden.'};
  try {
    db.transaction(tx => {
      const changed=tx.update(schema.domainJoinJobs).set({status:'CANCELLED',errorMessage:'Administrative request cancelled; no endpoint change performed.',completedAt:new Date()}).where(and(eq(schema.domainJoinJobs.id,jobId),eq(schema.domainJoinJobs.status,'AWAITING_MANUAL_JOIN'))).returning({id:schema.domainJoinJobs.id}).get();
      if(!changed) throw new Error('Only a pending manual request can be cancelled here.');
      tx.insert(schema.auditLogs).values({action:'DOMAIN_JOIN_MANUAL_CANCELLED',userId:session.userId,resourceType:'DOMAIN_JOIN_JOB',resourceId:jobId}).run();
    }, {behavior:'immediate'});
    revalidatePath('/active-directory/domain-join'); return {success:true};
  } catch(err) {return {success:false,error:err instanceof Error ? err.message:'Cancellation failed.'};}
}

export async function verifyManualJoinAction(formData: FormData): Promise<DomainJoinResponse> {
  const session = await getSession();
  if (!session || !(await hasPermission(session.userId, 'domain.join'))) return {success:false,error:'Forbidden.'};
  const jobId=String(formData.get('jobId') ?? '');
  const ticket=String(formData.get('ticket') ?? '').trim();
  if (formData.get('secureChannelConfirmed') !== 'on' || !ticket || ticket.length > 120) return {success:false,error:'Record the approved ticket and confirm independent secure-channel and login checks.'};
  try {
    db.transaction(tx => {
      const job=tx.select().from(schema.domainJoinJobs).where(and(eq(schema.domainJoinJobs.id,jobId),eq(schema.domainJoinJobs.status,'AWAITING_MANUAL_JOIN'))).get();
      if(!job) throw new Error('Open manual request not found.');
      if(job.requestedBy===session.userId) throw new Error('A different authorized operator must verify the change.');
      const cfg=tx.select().from(schema.adConfiguration).where(eq(schema.adConfiguration.id,'singleton')).get();
      const d=tx.select().from(schema.devices).where(eq(schema.devices.id,job.deviceId)).get();
      const normalize=(v:string|null|undefined)=>v?.trim().toLowerCase().replace(/\.$/,'') ?? '';
      const originalAudit=tx.select({metadata:schema.auditLogs.metadata}).from(schema.auditLogs).where(and(eq(schema.auditLogs.resourceId,jobId),eq(schema.auditLogs.action,'DOMAIN_JOIN_MANUAL_REQUEST'))).get();
      const originalDomain=normalize(originalAudit?.metadata ? JSON.parse(originalAudit.metadata).domain : null);
      if(!cfg?.enabled || !originalDomain || normalize(cfg.domainFqdn)!==originalDomain || normalize(cfg.computerOu)!==normalize(job.targetOu)) throw new Error('Target configuration changed; review required.');
      const adComps = tx.select().from(schema.adComputers).all().map((c) => ({
        ...c,
        enabled: Boolean(c.enabled),
      }));
      const postCheck = evaluatePostEnrollmentVerification({
        requestCreatedAt: job.createdAt,
        requestedByUserId: job.requestedBy,
        verifyingUserId: session.userId,
        expectedDomainFqdn: cfg.domainFqdn ?? originalDomain,
        targetOu: job.targetOu ?? cfg.computerOu ?? '',
        device: d ?? null,
        matchingAdObjects: adComps,
        secureChannelConfirmed: formData.get('secureChannelConfirmed') === 'on',
        loginConfirmed: true,
        ticket,
      });
      if (!postCheck.verified) throw new Error(postCheck.failures.join(' '));
      tx.update(schema.domainJoinJobs).set({status:'VERIFIED_MANUAL',errorMessage:null,completedAt:new Date()}).where(and(eq(schema.domainJoinJobs.id,jobId),eq(schema.domainJoinJobs.status,'AWAITING_MANUAL_JOIN'))).run();
      tx.insert(schema.auditLogs).values({action:'DOMAIN_JOIN_MANUAL_VERIFIED',userId:session.userId,usernameSnapshot:session.username,resourceType:'DOMAIN_JOIN_JOB',resourceId:jobId,metadata:JSON.stringify({ticket,operatorAttestedSecureChannel:true,operatorAttestedLogin:true,adDn:postCheck.matchedDn,lastSeenAt:d?.lastSeenAt?.toISOString(),lastBootAt:d?.lastBootAt?.toISOString()})}).run();
    },{behavior:'immediate'});
    revalidatePath('/active-directory/domain-join');return {success:true};
  }catch(err){return {success:false,error:err instanceof Error?err.message:'Verification failed.'};}
}

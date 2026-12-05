import { type NextRequest, NextResponse } from 'next/server';
import { db } from '@/server/db';
import * as schema from '@/server/db/schema';
import { eq, and, gt, inArray } from 'drizzle-orm';
import { authenticateAgent } from '@/server/auth/agent-auth';
import { recordSystemEvent } from '@/server/services/audit';
import {
  canTransitionDeploymentTarget,
  evaluateLeaseExpiration,
  isTerminalJobState,
  mapDeploymentTargetToJobState,
} from '@/lib/job-state-machine';

function errorResponse(code: string, message: string, status: number) {
  return NextResponse.json({ code, message }, { status });
}

// Final terminal statuses
const TERMINAL_STATUSES = new Set([
  'SUCCESS', 'FAILED', 'CANCELLED', 'DEAD_LETTER',
]);

// Valid agent-reported statuses
const VALID_STATUSES = new Set([
  'ACKNOWLEDGED', 'DOWNLOADING', 'VERIFYING_PACKAGE',
  'INSTALLING', 'VERIFYING_INSTALLATION', 'SUCCESS',
  'FAILED', 'REBOOT_REQUIRED',
]);

export async function handleStatusUpdate(
  req: NextRequest,
  params: Promise<{ id: string }>,
) {
  const device = await authenticateAgent(req.headers.get('authorization'));
  if (!device) return errorResponse('AGENT_UNAUTHORIZED', 'Invalid agent credentials.', 401);
  if (device.approvalStatus !== 'APPROVED' || device.managementStatus !== 'MANAGED') return errorResponse('ENDPOINT_NOT_MANAGED', 'Endpoint not approved for jobs.', 403);

  const { id: targetId } = await params;

  let body: {
    leaseToken: string;
    status: string;
    observedAt: string;
    exitCode?: number;
    errorCode?: string;
    errorMessage?: string;
    rebootRequired?: boolean;
    diagnostics?: string;
  };

  try {
    body = await req.json();
  } catch {
    return errorResponse('INVALID_REQUEST', 'Invalid JSON body.', 400);
  }

  if (!body || typeof body.leaseToken !== 'string' || !VALID_STATUSES.has(body.status)) {
    return errorResponse('INVALID_STATUS', `Invalid status: ${body?.status}`, 400);
  }

  // Find the target and verify lease ownership
  const target = await db
    .select()
    .from(schema.deploymentTargets)
    .where(
      and(
        eq(schema.deploymentTargets.id, targetId),
        eq(schema.deploymentTargets.deviceId, device.id),
        eq(schema.deploymentTargets.leaseToken, body.leaseToken),
        gt(schema.deploymentTargets.leaseExpiresAt,new Date()),
      ),
    )
    .get();

  if (!target) {
    return errorResponse('JOB_NOT_FOUND', 'Job not found or lease invalid.', 404);
  }

  // Verify lease expiration explicitly against job state machine
  const leaseCheck = evaluateLeaseExpiration({
    status: mapDeploymentTargetToJobState(target.status),
    attempts: target.attempts,
    maxAttempts: target.maxAttempts,
    leaseExpiresAt: target.leaseExpiresAt,
  });
  if (leaseCheck.expired) {
    return errorResponse('STALE_LEASE', leaseCheck.reason ?? 'Lease expired.', 409);
  }

  // Don't allow re-updating terminal statuses (idempotency guard)
  if (TERMINAL_STATUSES.has(target.status) || isTerminalJobState(mapDeploymentTargetToJobState(target.status))) {
    return target.status === body.status
      ? NextResponse.json({ ok: true, idempotent: true, note: 'Already in the requested terminal state.' })
      : errorResponse('TERMINAL_STATE_CONFLICT', 'Terminal state differs from the reported result.', 409);
  }

  // Map agent status to our internal status
  const statusMap: Record<string, string> = {
    ACKNOWLEDGED: 'DOWNLOADING',
    DOWNLOADING: 'DOWNLOADING',
    VERIFYING_PACKAGE: 'VERIFYING_PACKAGE',
    INSTALLING: 'INSTALLING',
    VERIFYING_INSTALLATION: 'VERIFYING_INSTALLATION',
    SUCCESS: 'SUCCESS',
    FAILED: 'FAILED',
    REBOOT_REQUIRED: 'INSTALLING', // stays installing until reboot confirms
  };

  const newStatus = statusMap[body.status] ?? body.status;
  if (!canTransitionDeploymentTarget(target.status, newStatus)) {
    return errorResponse(
      'INVALID_TRANSITION',
      `State transition ${target.status} -> ${newStatus} is not permitted.`,
      409,
    );
  }

  const isTerminal = body.status === 'SUCCESS' || body.status === 'FAILED';

  // Uncertain or failed remote execution reaching max attempts transitions to DEAD_LETTER
  const finalStatus =
    newStatus === 'FAILED' && target.attempts >= target.maxAttempts ? 'DEAD_LETTER' : newStatus;
  const changed = await db.update(schema.deploymentTargets).set({
    status: finalStatus, exitCode: body.exitCode,
    errorCode: typeof body.errorCode === 'string' ? body.errorCode.slice(0,100) : undefined,
    errorMessage: typeof body.errorMessage === 'string' ? body.errorMessage.slice(0,2000) : undefined,
    diagnostics: typeof body.diagnostics === 'string' ? body.diagnostics.slice(0,10000) : undefined,
    completedAt: isTerminal ? new Date() : undefined,
    nextAttemptAt: null,
  }).where(and(eq(schema.deploymentTargets.id,targetId),eq(schema.deploymentTargets.deviceId,device.id),eq(schema.deploymentTargets.leaseToken,body.leaseToken),gt(schema.deploymentTargets.leaseExpiresAt,new Date()),eq(schema.deploymentTargets.status,target.status),inArray(schema.deploymentTargets.status,['DOWNLOADING','VERIFYING_PACKAGE','INSTALLING','VERIFYING_INSTALLATION']))).returning({id:schema.deploymentTargets.id});
  if (!changed.length) return errorResponse('STALE_LEASE','Job no longer active.',409);

  // Update job aggregate counts
  if (isTerminal || finalStatus === 'RETRY_PENDING') {
    const allTargets = await db
      .select({ id: schema.deploymentTargets.id, status: schema.deploymentTargets.status })
      .from(schema.deploymentTargets)
      .where(eq(schema.deploymentTargets.deploymentJobId, target.deploymentJobId));

    const counts = allTargets.reduce(
      (acc, t) => {
        const s = t.id === targetId ? finalStatus : t.status;
        if (s === 'SUCCESS') acc.success++;
        else if (s === 'FAILED' || s === 'DEAD_LETTER' || s === 'EXPIRED') acc.failed++;
        else if (s === 'QUEUED' || s === 'RETRY_PENDING') acc.queued++;
        else if (['DOWNLOADING', 'INSTALLING', 'VERIFYING_PACKAGE', 'VERIFYING_INSTALLATION'].includes(s)) acc.running++;
        return acc;
      },
      { success: 0, failed: 0, queued: 0, running: 0 },
    );

    const jobDone = counts.queued === 0 && counts.running === 0;

    await db
      .update(schema.deploymentJobs)
      .set({
        successCount: counts.success,
        failureCount: counts.failed,
        queuedCount: counts.queued,
        runningCount: counts.running,
        status: jobDone ? (counts.failed > 0 ? 'FAILED' : 'COMPLETED') : 'RUNNING',
        completedAt: jobDone ? new Date() : undefined,
      })
      .where(and(eq(schema.deploymentJobs.id, target.deploymentJobId), inArray(schema.deploymentJobs.status, ['QUEUED', 'RUNNING'])));

    await recordSystemEvent({
      event: body.status === 'SUCCESS' ? 'DEPLOYMENT_SUCCESS' : 'DEPLOYMENT_FAILED',
      deviceId: device.id,
      resourceType: 'DEPLOYMENT_TARGET',
      resourceId: targetId,
      metadata: { exitCode: body.exitCode, errorCode: body.errorCode, jobId: target.deploymentJobId },
      severity: body.status === 'FAILED' ? 'WARN' : 'INFO',
    });
  }

  return NextResponse.json({ ok: true });
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return handleStatusUpdate(req, params);
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return handleStatusUpdate(req, params);
}

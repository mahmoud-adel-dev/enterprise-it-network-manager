import 'server-only';
import { db } from '@/server/db';
import * as schema from '@/server/db/schema';
import { eq, and, inArray } from 'drizzle-orm';
import { recordSystemEvent } from '@/server/services/audit';
import {
  canTransitionDeploymentTarget,
  computeBackoffMs,
} from '@/lib/job-state-machine';

export async function createDeploymentJob(params: {
  name: string;
  applicationPackageId: string;
  createdByUserId: string;
  targetDeviceIds: string[];
  targetGroupIds?: string[];
}) {
  const { name, applicationPackageId, createdByUserId, targetDeviceIds, targetGroupIds } = params;

  // Resolve target devices (direct + groups)
  const deviceIds = new Set<string>(targetDeviceIds);

  if (targetGroupIds && targetGroupIds.length > 0) {
    for (const groupId of targetGroupIds) {
      const members = await db
        .select({ deviceId: schema.deviceGroupMembers.deviceId })
        .from(schema.deviceGroupMembers)
        .where(eq(schema.deviceGroupMembers.groupId, groupId));
      for (const m of members) deviceIds.add(m.deviceId);
    }
  }

  if (deviceIds.size === 0) {
    throw new Error('Deployment must have at least one target device.');
  }

  // Create the job
  const [job] = await db.insert(schema.deploymentJobs).values({
    name,
    applicationPackageId,
    createdBy: createdByUserId,
    status: 'QUEUED',
    targetType: 'INDIVIDUAL',
    targetDefinition: JSON.stringify({ deviceIds: Array.from(deviceIds) }),
    totalTargets: deviceIds.size,
    queuedCount: deviceIds.size,
    successCount: 0,
    failureCount: 0,
    runningCount: 0,
  }).returning({ id: schema.deploymentJobs.id });

  if (!job) throw new Error('Failed to create deployment job.');

  // Create targets (bulk insert)
  const targetValues = Array.from(deviceIds).map((deviceId) => ({
    deploymentJobId: job.id,
    deviceId,
    status: 'QUEUED' as const,
    attempts: 0,
    maxAttempts: 3,
  }));

  // SQLite has limits on max variables per query (usually 32766 or 999). Batch inserts if needed.
  const BATCH_SIZE = 100;
  for (let i = 0; i < targetValues.length; i += BATCH_SIZE) {
    const batch = targetValues.slice(i, i + BATCH_SIZE);
    await db.insert(schema.deploymentTargets).values(batch);
  }

  await recordSystemEvent({
    event: 'DEPLOYMENT_CREATED',
    resourceType: 'DEPLOYMENT_JOB',
    resourceId: job.id,
    metadata: { name, packageId: applicationPackageId, targetCount: targetValues.length },
  });

  return job;
}

export async function cancelDeploymentJob(jobId: string, canceledByUserId: string) {
  const counts = db.transaction((tx) => {
    const job = tx
      .select()
      .from(schema.deploymentJobs)
      .where(eq(schema.deploymentJobs.id, jobId))
      .get();

    if (!job) throw new Error('Job not found.');
    if (job.status !== 'QUEUED' && job.status !== 'RUNNING') {
      throw new Error('Cannot cancel a completed or failed job.');
    }

    // Atomically cancel only non-terminal targets inside BEGIN IMMEDIATE
    tx.update(schema.deploymentTargets)
      .set({
        status: 'CANCELLED',
        leaseToken: null,
        leaseExpiresAt: null,
        errorMessage: 'Deployment cancelled by administrator.',
        completedAt: new Date(),
      })
      .where(
        and(
          eq(schema.deploymentTargets.deploymentJobId, jobId),
          inArray(schema.deploymentTargets.status, [
            'QUEUED',
            'DOWNLOADING',
            'INSTALLING',
            'VERIFYING_PACKAGE',
            'VERIFYING_INSTALLATION',
            'RETRY_PENDING',
          ]),
        ),
      )
      .run();

    const allTargets = tx
      .select({ status: schema.deploymentTargets.status })
      .from(schema.deploymentTargets)
      .where(eq(schema.deploymentTargets.deploymentJobId, jobId))
      .all();

    const agg = allTargets.reduce(
      (acc, t) => {
        if (t.status === 'SUCCESS') acc.success++;
        else if (t.status === 'FAILED' || t.status === 'DEAD_LETTER' || t.status === 'EXPIRED') acc.failed++;
        else if (t.status === 'CANCELLED') acc.cancelled++;
        return acc;
      },
      { success: 0, failed: 0, cancelled: 0 },
    );

    tx.update(schema.deploymentJobs)
      .set({
        status: 'CANCELLED',
        successCount: agg.success,
        failureCount: agg.failed + agg.cancelled,
        queuedCount: 0,
        runningCount: 0,
        completedAt: new Date(),
      })
      .where(eq(schema.deploymentJobs.id, jobId))
      .run();

    return agg;
  }, { behavior: 'immediate' });

  await recordSystemEvent({
    event: 'DEPLOYMENT_CANCELLED',
    resourceType: 'DEPLOYMENT_JOB',
    resourceId: jobId,
    metadata: { canceledBy: canceledByUserId, counts },
    severity: 'WARN',
  });
}

export async function requeueFailedDeploymentTarget(targetId: string, requestedByUserId: string) {
  const target = await db
    .select()
    .from(schema.deploymentTargets)
    .where(eq(schema.deploymentTargets.id, targetId))
    .get();

  if (!target) throw new Error('Deployment target not found.');
  if (!canTransitionDeploymentTarget(target.status, 'QUEUED')) {
    throw new Error(`Target in state ${target.status} cannot be re-queued without resetting attempts.`);
  }
  if (target.attempts >= target.maxAttempts) {
    throw new Error('Target has reached maxAttempts and is in dead-letter state; create a new deployment job.');
  }

  const backoffMs = computeBackoffMs(Math.max(1, target.attempts));
  const nextAttemptAt = new Date(Date.now() + backoffMs);

  await db
    .update(schema.deploymentTargets)
    .set({
      status: 'RETRY_PENDING',
      leaseToken: null,
      leaseExpiresAt: null,
      nextAttemptAt,
      errorMessage: `Manually re-queued by administrator (${backoffMs}ms backoff).`,
    })
    .where(eq(schema.deploymentTargets.id, targetId));

  await recordSystemEvent({
    event: 'DEPLOYMENT_TARGET_REQUEUED',
    deviceId: target.deviceId,
    resourceType: 'DEPLOYMENT_TARGET',
    resourceId: targetId,
    metadata: { requestedBy: requestedByUserId, backoffMs, attempts: target.attempts },
  });

  return { targetId, nextAttemptAt: nextAttemptAt.toISOString(), backoffMs };
}

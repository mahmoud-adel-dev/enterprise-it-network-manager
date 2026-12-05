import { type NextRequest, NextResponse } from 'next/server';
import { db } from '@/server/db';
import * as schema from '@/server/db/schema';
import { eq, and, inArray, or, isNull, lte, lt } from 'drizzle-orm';
import { authenticateAgent } from '@/server/auth/agent-auth';
import {
  canTransitionDeploymentTarget,
  computeNextPollDelaySeconds,
} from '@/lib/job-state-machine';

function errorResponse(code: string, message: string, status: number) {
  return NextResponse.json({ code, message }, { status });
}

export async function GET(req: NextRequest) {
  const device = await authenticateAgent(req.headers.get('authorization'));
  if (!device) return errorResponse('AGENT_UNAUTHORIZED', 'Invalid agent credentials.', 401);

  // Lab-only software delivery. No commands are dispatched by default.
  const nextPollDelaySeconds = computeNextPollDelaySeconds(60, 0.2);
  if (
    process.env['LAB_ENABLE_SOFTWARE_DEPLOYMENT'] !== 'true' ||
    device.approvalStatus !== 'APPROVED' ||
    device.managementStatus !== 'MANAGED'
  ) {
    return NextResponse.json({ jobs: [], nextPollDelaySeconds });
  }
  const url = new URL(req.url);
  const requested = Number(url.searchParams.get('limit') ?? '1');
  const limit = Number.isSafeInteger(requested) ? Math.max(1, Math.min(requested, 1)) : 1;

  const LEASE_DURATION_MS = 10 * 60 * 60 * 1000; // lab lease; never automatically replay uncertain execution
  const now = new Date();
  const leaseExpiry = new Date(now.getTime() + LEASE_DURATION_MS);

  // Find queued deployment targets ready for execution (respecting backoff & maxAttempts)
  const targets = await db
    .select({
      target: schema.deploymentTargets,
      job: schema.deploymentJobs,
      pkg: schema.applicationPackages,
    })
    .from(schema.deploymentTargets)
    .innerJoin(schema.deploymentJobs, eq(schema.deploymentTargets.deploymentJobId, schema.deploymentJobs.id))
    .innerJoin(schema.applicationPackages, eq(schema.deploymentJobs.applicationPackageId, schema.applicationPackages.id))
    .where(
      and(
        eq(schema.deploymentTargets.deviceId, device.id),
        inArray(schema.deploymentTargets.status, ['QUEUED', 'RETRY_PENDING']),
        or(isNull(schema.deploymentTargets.nextAttemptAt), lte(schema.deploymentTargets.nextAttemptAt, now)),
        lt(schema.deploymentTargets.attempts, schema.deploymentTargets.maxAttempts),
        inArray(schema.deploymentJobs.status, ['QUEUED', 'RUNNING']),
        eq(schema.applicationPackages.approved, true),
        eq(schema.applicationPackages.enabled, true),
      ),
    )
    .limit(limit);

  const jobs = [];
  for (const { target, job, pkg } of targets) {
    if (!canTransitionDeploymentTarget(target.status, 'DOWNLOADING')) continue;

    // Issue a lease token to prevent duplicate execution
    const leaseToken = crypto.randomUUID();

    const claimed = db.transaction((tx) => {
      const updated = tx
        .update(schema.deploymentTargets)
        .set({
          status: 'DOWNLOADING',
          leaseToken,
          leaseExpiresAt: leaseExpiry,
          startedAt: target.startedAt ?? now,
          attempts: target.attempts + 1,
          lastAttemptAt: now,
          nextAttemptAt: null,
        })
        .where(
          and(
            eq(schema.deploymentTargets.id, target.id),
            inArray(schema.deploymentTargets.status, ['QUEUED', 'RETRY_PENDING']),
            eq(schema.deploymentTargets.deviceId, device.id),
          ),
        )
        .returning({ id: schema.deploymentTargets.id })
        .all();

      if (!updated.length) return updated;

      if (job.status === 'QUEUED') {
        tx.update(schema.deploymentJobs)
          .set({ status: 'RUNNING', startedAt: job.startedAt ?? now })
          .where(and(eq(schema.deploymentJobs.id, job.id), eq(schema.deploymentJobs.status, 'QUEUED')))
          .run();
      }
      return updated;
    }, { behavior: 'immediate' });
    if (!claimed.length) continue;

    const detectionRule = JSON.parse(pkg.detectionRule);
    const installerArgs = JSON.parse(pkg.installerArguments ?? '[]');
    const successExitCodes = JSON.parse(pkg.successExitCodes ?? '[0,3010]');

    jobs.push({
      id: target.id,
      type: 'INSTALL_APPLICATION',
      leaseToken,
      leaseExpiresAt: leaseExpiry.toISOString(),
      payload: {
        packageId: pkg.id,
        fileName: pkg.installerFileName,
        installerType: pkg.installerType,
        sha256: pkg.sha256,
        fileSize: pkg.fileSize,
        installerArguments: installerArgs,
        detectionRule,
        successExitCodes,
        timeoutMinutes: pkg.timeoutMinutes ?? 120,
        allowKillOnTimeout: false,
      },
    });
  }

  return NextResponse.json({ jobs, nextPollDelaySeconds });
}

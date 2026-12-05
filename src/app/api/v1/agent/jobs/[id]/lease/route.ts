import { type NextRequest, NextResponse } from 'next/server';
import { db } from '@/server/db';
import * as schema from '@/server/db/schema';
import { and, eq, gt, inArray } from 'drizzle-orm';
import { authenticateAgent } from '@/server/auth/agent-auth';
import {
  evaluateLeaseExpiration,
  computeRenewedLeaseExpiry,
  mapDeploymentTargetToJobState,
} from '@/lib/job-state-machine';

const MAX_EXTENSION_MINUTES = 120;

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const device = await authenticateAgent(req.headers.get('authorization'));
  if (!device) {
    return NextResponse.json(
      { code: 'AGENT_UNAUTHORIZED', message: 'Invalid agent credentials.' },
      { status: 401 },
    );
  }

  if (device.approvalStatus !== 'APPROVED' || device.managementStatus !== 'MANAGED') {
    return NextResponse.json({ code: 'ENDPOINT_NOT_MANAGED' }, { status: 403 });
  }
  const { id: targetId } = await params;

  let body: { leaseToken?: string; extendMinutes?: number };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { code: 'INVALID_REQUEST', message: 'Invalid JSON body.' },
      { status: 400 },
    );
  }

  if (!body?.leaseToken || typeof body.leaseToken !== 'string') {
    return NextResponse.json(
      { code: 'LEASE_TOKEN_REQUIRED', message: 'leaseToken is required.' },
      { status: 400 },
    );
  }

  const extendMinutes = Math.max(
    5,
    Math.min(
      MAX_EXTENSION_MINUTES,
      typeof body.extendMinutes === 'number' && Number.isFinite(body.extendMinutes)
        ? Math.round(body.extendMinutes)
        : 30,
    ),
  );

  const existing = await db
    .select()
    .from(schema.deploymentTargets)
    .where(
      and(
        eq(schema.deploymentTargets.id, targetId),
        eq(schema.deploymentTargets.deviceId, device.id),
        eq(schema.deploymentTargets.leaseToken, body.leaseToken),
      ),
    )
    .get();

  if (!existing) {
    return NextResponse.json(
      { code: 'LEASE_NOT_FOUND', message: 'Active lease not found for this device.' },
      { status: 404 },
    );
  }

  const expiryCheck = evaluateLeaseExpiration({
    status: mapDeploymentTargetToJobState(existing.status),
    attempts: existing.attempts,
    maxAttempts: existing.maxAttempts,
    leaseExpiresAt: existing.leaseExpiresAt,
  });

  if (expiryCheck.expired) {
    return NextResponse.json(
      {
        code: 'LEASE_EXPIRED',
        message: expiryCheck.reason ?? 'Lease has already expired; cannot renew.',
      },
      { status: 409 },
    );
  }

  const now = new Date();
  if (!existing.leaseExpiresAt || existing.leaseExpiresAt.getTime() <= now.getTime()) {
    return NextResponse.json({ code: 'LEASE_EXPIRED' }, { status: 409 });
  }
  const nextExpiry = computeRenewedLeaseExpiry(existing.leaseExpiresAt, now, extendMinutes);

  const renewed = await db
    .update(schema.deploymentTargets)
    .set({
      leaseExpiresAt: nextExpiry,
      lastAttemptAt: now,
    })
    .where(
      and(
        eq(schema.deploymentTargets.id, targetId),
        eq(schema.deploymentTargets.deviceId, device.id),
        eq(schema.deploymentTargets.leaseToken, body.leaseToken),
        gt(schema.deploymentTargets.leaseExpiresAt, now),
        eq(schema.deploymentTargets.leaseExpiresAt, existing.leaseExpiresAt),
        inArray(schema.deploymentTargets.status, [
          'DOWNLOADING',
          'VERIFYING_PACKAGE',
          'INSTALLING',
          'VERIFYING_INSTALLATION',
        ]),
      ),
    )
    .returning({ id: schema.deploymentTargets.id });

  if (!renewed.length) {
    return NextResponse.json(
      { code: 'STALE_LEASE', message: 'Job lease could not be renewed.' },
      { status: 409 },
    );
  }

  return NextResponse.json({
    ok: true,
    targetId,
    leaseExpiresAt: nextExpiry.toISOString(),
    extendMinutes,
  });
}

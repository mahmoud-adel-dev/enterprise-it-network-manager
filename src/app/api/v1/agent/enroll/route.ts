import { type NextRequest, NextResponse } from 'next/server';
import { db } from '@/server/db';
import * as schema from '@/server/db/schema';
import { eq, and, sql, or, isNull, gt } from 'drizzle-orm';
import { hashAgentToken, generateAgentToken } from '@/server/auth/agent-auth';
import { checkPersistentRateLimit } from '@/server/services/security-integrity';
import { auditAction, recordSystemEvent } from '@/server/services/audit';
import { v4 as uuidv4 } from 'uuid';

function errorResponse(code: string, message: string, status: number) {
  return NextResponse.json({ code, message }, { status });
}

export async function POST(req: NextRequest) {
  const sourceIp = req.headers.get('x-forwarded-for') ?? req.headers.get('x-real-ip') ?? 'local';
  const rate = checkPersistentRateLimit(`enroll:${sourceIp}`, 30, 60 * 1000);
  if (!rate.allowed) {
    return errorResponse('RATE_LIMITED', 'Too many enrollment requests. Retry shortly.', 429);
  }

  // Validate enrollment token
  const enrollmentToken = req.headers.get('x-enrollment-token');
  if (!enrollmentToken) {
    return errorResponse('ENROLLMENT_TOKEN_REQUIRED', 'Enrollment token is required.', 401);
  }

  // Look up enrollment token (stored as bcrypt hash in DB)
  const bcrypt = await import('bcryptjs');
  const tokens = await db
    .select()
    .from(schema.enrollmentTokens)
    .where(eq(schema.enrollmentTokens.enabled, true));

  let matchedToken: typeof schema.enrollmentTokens.$inferSelect | null = null;
  for (const t of tokens) {
    if (!t.expiresAt || t.expiresAt > new Date()) {
      if (!t.maxUses || t.useCount < t.maxUses) {
        const valid = await bcrypt.compare(enrollmentToken, t.token);
        if (valid) {
          matchedToken = t;
          break;
        }
      }
    }
  }

  if (!matchedToken) {
    await auditAction({
      action: 'AGENT_ENROLLMENT_FAILED',
      success: false,
      sourceIp: req.headers.get('x-forwarded-for') ?? undefined,
      metadata: { reason: 'INVALID_ENROLLMENT_TOKEN' },
    });
    return errorResponse('ENROLLMENT_TOKEN_INVALID', 'Invalid or expired enrollment token.', 401);
  }

  let body: {
    deviceUuid: string;
    hostname: string;
    fqdn?: string;
    agentVersion: string;
    operatingSystem: string;
    osBuild: string;
    architecture: string;
    serialNumber?: string;
    networkInterfaces?: unknown[];
  };

  try {
    body = await req.json();
  } catch {
    return errorResponse('INVALID_REQUEST', 'Invalid JSON body.', 400);
  }

  if (
    !body.deviceUuid ||
    !body.hostname ||
    !body.agentVersion ||
    typeof body.deviceUuid !== 'string' ||
    typeof body.hostname !== 'string' ||
    body.hostname.length > 255
  ) {
    return errorResponse('INVALID_REQUEST', 'Missing or invalid required fields.', 400);
  }

  // Check for re-enrollment (same deviceUuid)
  const existing = await db
    .select()
    .from(schema.devices)
    .where(eq(schema.devices.deviceUuid, body.deviceUuid))
    .get();

  const agentId = uuidv4();
  const { rawToken } = generateAgentToken(agentId);
  const hashedToken = await hashAgentToken(rawToken.split(':')[1]!);

  const heartbeatIntervalSeconds =
    parseInt(process.env['AGENT_HEARTBEAT_INTERVAL'] ?? '60', 10);

  if (existing) return errorResponse('ALREADY_ENROLLED','Existing identity requires an approved recovery procedure.',409);
  let deviceId: string;
  try {
    deviceId = db.transaction(tx => {
      const now = new Date();
      const consumed = tx.update(schema.enrollmentTokens).set({useCount:sql`${schema.enrollmentTokens.useCount}+1`,usedAt:now}).where(and(eq(schema.enrollmentTokens.id,matchedToken!.id),eq(schema.enrollmentTokens.enabled,true),eq(schema.enrollmentTokens.token,matchedToken!.token),or(isNull(schema.enrollmentTokens.expiresAt),gt(schema.enrollmentTokens.expiresAt,now)),or(isNull(schema.enrollmentTokens.maxUses),sql`${schema.enrollmentTokens.useCount} < ${schema.enrollmentTokens.maxUses}`))).returning({id:schema.enrollmentTokens.id}).get();
      if(!consumed) throw new Error('Token no longer available.');
      const d = tx.insert(schema.devices).values({deviceUuid:body.deviceUuid,hostname:body.hostname,fqdn:body.fqdn,operatingSystem:body.operatingSystem,osBuild:body.osBuild,architecture:body.architecture,serialNumber:body.serialNumber,agentId,agentToken:hashedToken,agentInstalled:true,agentVersion:body.agentVersion,domainStatus:'UNKNOWN',managementStatus:'PENDING_APPROVAL',approvalStatus:'PENDING',onlineStatus:'ONLINE',lastSeenAt:now}).returning({id:schema.devices.id}).get();
      tx.update(schema.enrollmentTokens).set({usedByDeviceId:d.id}).where(eq(schema.enrollmentTokens.id,matchedToken!.id)).run();
      return d.id;
    },{behavior:'immediate'});
  } catch { return errorResponse('ENROLLMENT_CONFLICT','Enrollment could not be committed; contact an administrator.',409); }
  await recordSystemEvent({event:'DEVICE_ENROLLED',deviceId,metadata:{hostname:body.hostname,agentVersion:body.agentVersion}});

  await auditAction({
    action: 'AGENT_ENROLLED',
    resourceType: 'DEVICE',
    resourceId: deviceId,
    success: true,
    sourceIp: req.headers.get('x-forwarded-for') ?? undefined,
    metadata: { hostname: body.hostname, agentVersion: body.agentVersion, isReEnrollment: !!existing },
  });

  return NextResponse.json({
    agentId,
    deviceId,
    accessToken: rawToken,
    expiresAt: null,
    heartbeatIntervalSeconds,
  });
}

import 'server-only';
import { db } from '@/server/db';
import * as schema from '@/server/db/schema';
import { sanitizeAuditMetadata } from '@/lib/security-integrity';
import { insertChainedAuditLogAtomic } from '@/server/services/security-integrity';

interface AuditParams {
  action: string;
  userId?: string;
  usernameSnapshot?: string;
  resourceType?: string;
  resourceId?: string;
  success?: boolean;
  sourceIp?: string;
  userAgent?: string;
  metadata?: Record<string, unknown>;
  errorCode?: string;
}

export async function auditAction(params: AuditParams): Promise<void> {
  try {
    insertChainedAuditLogAtomic(params);
  } catch (error) {
    // Never let audit logging failure break the main flow
    console.error('[AUDIT] Failed to record audit log:', error);
  }
}

export async function recordSystemEvent(params: {
  event: string;
  deviceId?: string;
  resourceType?: string;
  resourceId?: string;
  metadata?: Record<string, unknown>;
  severity?: 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';
}): Promise<void> {
  try {
    await db.insert(schema.systemEvents).values({
      event: params.event,
      deviceId: params.deviceId,
      resourceType: params.resourceType,
      resourceId: params.resourceId,
      metadata: params.metadata ? JSON.stringify(sanitizeAuditMetadata(params.metadata)) : undefined,
      severity: params.severity ?? 'INFO',
    });
  } catch (error) {
    console.error('[EVENTS] Failed to record system event:', error);
  }
}

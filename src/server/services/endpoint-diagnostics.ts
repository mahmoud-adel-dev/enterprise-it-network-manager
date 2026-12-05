import 'server-only';
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { getSqlite } from '@/server/db';
import { auditAction, recordSystemEvent } from '@/server/services/audit';
import {
  type DiagnosticReportPayload,
  type DiagnosticType,
  isAllowedDiagnosticType,
  validateDiagnosticCorrelation,
} from '@/lib/endpoint-diagnostics';

export interface EndpointDiagnosticRecord {
  id: string;
  deviceId: string;
  diagnosticType: DiagnosticType;
  status: 'PENDING' | 'DISPATCHED' | 'COMPLETED' | 'FAILED';
  requestedBy: string;
  requestedAt: number;
  completedAt: number | null;
  maintenanceWindow: string | null;
  reason: string | null;
  result: DiagnosticReportPayload | null;
}

function hasTable(sqlite: Database.Database, tableName: string): boolean {
  const row = sqlite
    .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
    .get(tableName) as { ok?: number } | undefined;
  return Boolean(row?.ok);
}

export async function requestEndpointDiagnostic(params: {
  deviceId: string;
  diagnosticType: DiagnosticType;
  requestedByUserId: string;
  requestedByUsername: string;
  reason?: string;
  maintenanceWindow?: string;
  sqlite?: Database.Database;
}): Promise<{ id: string; diagnosticType: DiagnosticType; status: 'PENDING' }> {
  if (!isAllowedDiagnosticType(params.diagnosticType)) {
    throw new Error('Requested diagnostic operation is not in the security allowlist.');
  }

  const sqlite = params.sqlite ?? getSqlite();
  const device = sqlite
    .prepare('SELECT id, hostname, agent_installed, approval_status, management_status FROM devices WHERE id = ?')
    .get(params.deviceId) as
    | { id: string; hostname: string; agent_installed: number; approval_status: string; management_status: string }
    | undefined;

  if (!device) {
    throw new Error('Endpoint not found.');
  }
  if (!device.agent_installed || device.approval_status !== 'APPROVED' || device.management_status !== 'MANAGED') {
    throw new Error('Diagnostics require an approved, enrolled corporate endpoint Agent.');
  }

  const id = randomUUID();
  const now = Date.now();
  const reason = params.reason?.trim().slice(0, 300) || null;
  const maintenanceWindow = params.maintenanceWindow?.trim().slice(0, 120) || null;

  if (hasTable(sqlite, 'endpoint_diagnostics')) {
    sqlite
      .prepare(
        `INSERT INTO endpoint_diagnostics
          (id, device_id, diagnostic_type, status, requested_by, requested_at, maintenance_window, reason)
         VALUES (?, ?, ?, 'PENDING', ?, ?, ?, ?)`,
      )
      .run(id, params.deviceId, params.diagnosticType, params.requestedByUserId, now, maintenanceWindow, reason);
  } else {
    // Graceful compatibility path before 0003 migration is applied to production DB
    sqlite
      .prepare(
        `INSERT INTO system_events (id, timestamp, event, device_id, resource_type, resource_id, metadata, severity)
         VALUES (?, ?, 'ENDPOINT_DIAGNOSTIC_RECORD', ?, 'ENDPOINT_DIAGNOSTIC', ?, ?, 'INFO')`,
      )
      .run(
        id,
        now,
        params.deviceId,
        id,
        JSON.stringify({
          id,
          deviceId: params.deviceId,
          diagnosticType: params.diagnosticType,
          status: 'PENDING',
          requestedBy: params.requestedByUserId,
          requestedAt: now,
          completedAt: null,
          maintenanceWindow,
          reason,
          result: null,
        }),
      );
  }

  await auditAction({
    action: 'ENDPOINT_DIAGNOSTIC_REQUESTED',
    userId: params.requestedByUserId,
    usernameSnapshot: params.requestedByUsername,
    resourceType: 'DEVICE',
    resourceId: params.deviceId,
    metadata: {
      diagnosticId: id,
      diagnosticType: params.diagnosticType,
      hostname: device.hostname,
      maintenanceWindow,
    },
  });

  return { id, diagnosticType: params.diagnosticType, status: 'PENDING' };
}

export function getPendingDiagnosticsForDevice(
  deviceId: string,
  sqlite: Database.Database = getSqlite(),
): Array<{ id: string; diagnosticType: DiagnosticType; requestedAt: string }> {
  if (hasTable(sqlite, 'endpoint_diagnostics')) {
    const rows = sqlite
      .prepare(
        `SELECT id, diagnostic_type, requested_at
         FROM endpoint_diagnostics
         WHERE device_id = ? AND status IN ('PENDING', 'DISPATCHED')
         ORDER BY requested_at ASC
         LIMIT 5`,
      )
      .all(deviceId) as Array<{ id: string; diagnostic_type: DiagnosticType; requested_at: number }>;

    if (rows.length > 0) {
      const mark = sqlite.prepare("UPDATE endpoint_diagnostics SET status = 'DISPATCHED' WHERE id = ? AND device_id = ? AND status = 'PENDING'");
      for (const row of rows) mark.run(row.id, deviceId);
    }

    return rows.map((r) => ({
      id: r.id,
      diagnosticType: r.diagnostic_type,
      requestedAt: new Date(r.requested_at).toISOString(),
    }));
  }

  const events = sqlite
    .prepare(
      `SELECT id, metadata, timestamp FROM system_events
       WHERE device_id = ? AND event = 'ENDPOINT_DIAGNOSTIC_RECORD'
       ORDER BY timestamp DESC LIMIT 20`,
    )
    .all(deviceId) as Array<{ id: string; metadata: string | null; timestamp: number }>;

  const pending: Array<{ id: string; diagnosticType: DiagnosticType; requestedAt: string }> = [];
  for (const ev of events) {
    if (!ev.metadata) continue;
    try {
      const parsed = JSON.parse(ev.metadata) as EndpointDiagnosticRecord;
      if (parsed.status === 'PENDING' || parsed.status === 'DISPATCHED') {
        pending.push({
          id: parsed.id,
          diagnosticType: parsed.diagnosticType,
          requestedAt: new Date(parsed.requestedAt).toISOString(),
        });
      }
    } catch {
      // Ignore malformed legacy row
    }
  }
  return pending.slice(0, 5);
}

export class DiagnosticCorrelationError extends Error {
  constructor() { super('Diagnostic request is unknown, mismatched, stale, or already completed.'); this.name = 'DiagnosticCorrelationError'; }
}

export async function recordEndpointDiagnosticResult(params: {
  deviceId: string;
  payload: DiagnosticReportPayload;
  sqlite?: Database.Database;
}): Promise<{ id: string; recordedAt: string }> {
  const sqlite = params.sqlite ?? getSqlite();
  const now = Date.now();
  const recordId = params.payload.requestId;
  if (!recordId) throw new DiagnosticCorrelationError();
  const resultStatus = params.payload.collectionStatus === 'FAILED' ? 'FAILED' : 'COMPLETED';
  const updated = sqlite.transaction(() => {
    if (hasTable(sqlite, 'endpoint_diagnostics')) {
      const existing = sqlite.prepare(
        'SELECT id, device_id AS deviceId, diagnostic_type AS diagnosticType, status, requested_at AS requestedAt FROM endpoint_diagnostics WHERE id = ? AND device_id = ?',
      ).get(recordId, params.deviceId) as { id: string; deviceId: string; diagnosticType: string; status: string; requestedAt: number } | undefined;
      if (!validateDiagnosticCorrelation(existing, params.deviceId, params.payload, now)) return false;
      return sqlite.prepare(`UPDATE endpoint_diagnostics SET status = ?, completed_at = ?, result_json = ?
        WHERE id = ? AND device_id = ? AND status IN ('PENDING', 'DISPATCHED')`)
        .run(resultStatus, now, JSON.stringify(params.payload), recordId, params.deviceId).changes === 1;
    }
    const existing = sqlite.prepare("SELECT metadata FROM system_events WHERE id = ? AND device_id = ? AND event = 'ENDPOINT_DIAGNOSTIC_RECORD'")
      .get(recordId, params.deviceId) as { metadata: string | null } | undefined;
    if (!existing?.metadata) return false;
    const prev = JSON.parse(existing.metadata) as EndpointDiagnosticRecord;
    if (!validateDiagnosticCorrelation(prev, params.deviceId, params.payload, now)) return false;
    prev.status = resultStatus;
    prev.completedAt = now;
    prev.result = params.payload;
    return sqlite.prepare('UPDATE system_events SET metadata = ? WHERE id = ? AND device_id = ?')
      .run(JSON.stringify(prev), recordId, params.deviceId).changes === 1;
  }).immediate();
  if (!updated) throw new DiagnosticCorrelationError();

  await recordSystemEvent({
    event: resultStatus === 'FAILED' ? 'ENDPOINT_DIAGNOSTIC_FAILED' : 'ENDPOINT_DIAGNOSTIC_COMPLETED',
    deviceId: params.deviceId,
    resourceType: 'DEVICE',
    resourceId: params.deviceId,
    metadata: {
      diagnosticId: recordId,
      diagnosticType: params.payload.diagnosticType,
      observedAt: params.payload.observedAt,
    },
  });

  return { id: recordId, recordedAt: new Date(now).toISOString() };
}

export function listEndpointDiagnosticHistory(
  deviceId: string,
  limit = 15,
  sqlite: Database.Database = getSqlite(),
): EndpointDiagnosticRecord[] {
  const safeLimit = Math.max(1, Math.min(limit, 50));
  if (hasTable(sqlite, 'endpoint_diagnostics')) {
    const rows = sqlite
      .prepare(
        `SELECT id, device_id, diagnostic_type, status, requested_by, requested_at, completed_at, maintenance_window, reason, result_json
         FROM endpoint_diagnostics
         WHERE device_id = ?
         ORDER BY requested_at DESC
         LIMIT ?`,
      )
      .all(deviceId, safeLimit) as Array<{
      id: string;
      device_id: string;
      diagnostic_type: DiagnosticType;
      status: EndpointDiagnosticRecord['status'];
      requested_by: string;
      requested_at: number;
      completed_at: number | null;
      maintenance_window: string | null;
      reason: string | null;
      result_json: string | null;
    }>;

    return rows.map((r) => ({
      id: r.id,
      deviceId: r.device_id,
      diagnosticType: r.diagnostic_type,
      status: r.status,
      requestedBy: r.requested_by,
      requestedAt: r.requested_at,
      completedAt: r.completed_at,
      maintenanceWindow: r.maintenance_window,
      reason: r.reason,
      result: r.result_json ? (JSON.parse(r.result_json) as DiagnosticReportPayload) : null,
    }));
  }

  const events = sqlite
    .prepare(
      `SELECT metadata FROM system_events
       WHERE device_id = ? AND event = 'ENDPOINT_DIAGNOSTIC_RECORD'
       ORDER BY timestamp DESC LIMIT ?`,
    )
    .all(deviceId, safeLimit) as Array<{ metadata: string | null }>;

  const records: EndpointDiagnosticRecord[] = [];
  for (const ev of events) {
    if (!ev.metadata) continue;
    try {
      records.push(JSON.parse(ev.metadata) as EndpointDiagnosticRecord);
    } catch {
      // ignore malformed
    }
  }
  return records;
}

import 'server-only';
import { randomUUID } from 'node:crypto';
import { getSqlite } from '@/server/db';
import {
  AUDIT_GENESIS_HASH,
  type AuditChainVerificationResult,
  type AuditIntegrityEnvelope,
  computeAuditChainHash,
  extractIntegrityMetadata,
  isEncryptedSecretEnvelope,
  sanitizeAuditMetadata,
  verifyAuditLogChain,
} from '@/lib/security-integrity';
import { loginRateLimiter } from '@/lib/rate-limiter';
import {
  inspectKeySeparationHealth,
  openVersionedSecret,
  reencryptVersionedSecret,
  sealVersionedSecret,
} from '@/lib/key-vault';
import type Database from 'better-sqlite3';

const inMemoryRevokedSessions = new Map<string, number>();

const PHASE2_REQUIRED_TABLES = [
  'revoked_sessions',
  'rate_limit_buckets',
  'endpoint_diagnostics',
  'switch_metrics_history',
] as const;

function hasTable(sqlite: Database.Database, tableName: string): boolean {
  try {
    const row = sqlite
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
      .get(tableName) as { ok?: number } | undefined;
    return Boolean(row?.ok);
  } catch {
    return false;
  }
}

export interface SecurityMigrationStatus {
  migration0003Applied: boolean;
  presentTables: string[];
  missingTables: string[];
  unavailableUntilMigrated: string[];
}

export function getSecurityMigrationStatus(
  sqlite: Database.Database = getSqlite(),
): SecurityMigrationStatus {
  const presentTables: string[] = [];
  const missingTables: string[] = [];
  for (const tbl of PHASE2_REQUIRED_TABLES) {
    if (hasTable(sqlite, tbl)) presentTables.push(tbl);
    else missingTables.push(tbl);
  }

  const unavailableUntilMigrated: string[] = [];
  if (missingTables.includes('revoked_sessions')) {
    unavailableUntilMigrated.push('Native revoked_sessions table missing (using durable app_settings security watermark fallback).');
  }
  if (missingTables.includes('rate_limit_buckets')) {
    unavailableUntilMigrated.push('Persistent cross-process SQLite rate limiting unavailable until 0003 migration is applied.');
  }
  if (missingTables.includes('endpoint_diagnostics')) {
    unavailableUntilMigrated.push('Dedicated endpoint_diagnostics relational table unavailable (using system_events compatibility records).');
  }
  if (missingTables.includes('switch_metrics_history')) {
    unavailableUntilMigrated.push('Dedicated switch_metrics_history table unavailable (using system_events telemetry snapshots).');
  }

  return {
    migration0003Applied: missingTables.length === 0,
    presentTables,
    missingTables,
    unavailableUntilMigrated,
  };
}

export function revokeSessionId(
  sessionId: string,
  userId?: string,
  reason = 'USER_LOGOUT',
  expiresAtMs = Date.now() + 7 * 24 * 60 * 60 * 1000,
  sqlite: Database.Database = getSqlite(),
): void {
  if (!sessionId) return;
  inMemoryRevokedSessions.set(sessionId, expiresAtMs);
  if (inMemoryRevokedSessions.size > 10000) {
    const now = Date.now();
    for (const [k, exp] of inMemoryRevokedSessions.entries()) {
      if (exp < now) inMemoryRevokedSessions.delete(k);
    }
  }

  if (hasTable(sqlite, 'revoked_sessions')) {
    sqlite
      .prepare(
        `INSERT INTO revoked_sessions (session_id, user_id, reason, revoked_at, expires_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET reason = excluded.reason, revoked_at = excluded.revoked_at, expires_at = MAX(revoked_sessions.expires_at, excluded.expires_at)`,
      )
      .run(sessionId, userId ?? null, reason, Date.now(), expiresAtMs);
    return;
  }

  // Fail-closed durable persistence fallback in app_settings so process restarts never silently bypass revocation
  if (hasTable(sqlite, 'app_settings')) {
    sqlite
      .prepare(
        `INSERT INTO app_settings (key, value, description, updated_at, updated_by)
         VALUES (?, ?, 'Fallback revoked session record pre-0003', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(`security.revoked_session.${sessionId}`, JSON.stringify({ userId: userId ?? null, reason, expiresAtMs }), Date.now(), userId ?? 'system');
  } else {
    throw new Error('SECURITY_REVOCATION_UNAVAILABLE: Neither revoked_sessions nor app_settings table is available.');
  }
}

export function isSessionRevoked(
  sessionId: string | undefined,
  userId?: string,
  issuedAtSec?: number,
  sqlite: Database.Database = getSqlite(),
): boolean {
  if (!sessionId) return true; // Fail closed on tokens missing a sessionId
  const now = Date.now();
  const memExp = inMemoryRevokedSessions.get(sessionId);
  if (memExp !== undefined && memExp >= now) {
    return true;
  }

  if (hasTable(sqlite, 'revoked_sessions')) {
    const row = sqlite
      .prepare('SELECT 1 AS revoked FROM revoked_sessions WHERE session_id = ? AND expires_at >= ? LIMIT 1')
      .get(sessionId, now) as { revoked?: number } | undefined;
    if (row?.revoked) return true;

    if (userId && typeof issuedAtSec === 'number') {
      const bulk = sqlite
        .prepare(
          `SELECT revoked_at FROM revoked_sessions
           WHERE user_id = ? AND session_id LIKE 'ALL:%'
           ORDER BY revoked_at DESC LIMIT 1`,
        )
        .get(userId) as { revoked_at?: number } | undefined;
      if (bulk?.revoked_at && issuedAtSec * 1000 <= bulk.revoked_at) {
        return true;
      }
    }
    // Check legacy durable revocation records as well: applying migration must not resurrect old sessions.
  }

  // Durable pre-0003 bridge in app_settings so restarts never drop revocations
  if (hasTable(sqlite, 'app_settings')) {
    const sRow = sqlite
      .prepare('SELECT value FROM app_settings WHERE key = ? LIMIT 1')
      .get(`security.revoked_session.${sessionId}`) as { value?: string } | undefined;
    if (sRow?.value) {
      try {
        const parsed = JSON.parse(sRow.value) as { expiresAtMs?: number };
        if (!parsed.expiresAtMs || parsed.expiresAtMs >= now) return true;
      } catch {
        return true;
      }
    }
    if (userId && typeof issuedAtSec === 'number') {
      const uRow = sqlite
        .prepare('SELECT value FROM app_settings WHERE key = ? LIMIT 1')
        .get(`security.user_revoked_before.${userId}`) as { value?: string } | undefined;
      if (uRow?.value) {
        const revokedAt = Number(uRow.value);
        if (Number.isFinite(revokedAt) && issuedAtSec * 1000 <= revokedAt) return true;
      }
    }
    return false;
  }

  // Missing both revoked_sessions and app_settings -> fail closed!
  return !hasTable(sqlite, 'revoked_sessions');
}

export function revokeAllUserSessions(
  userId: string,
  reason = 'ADMIN_REVOCATION',
  sqlite: Database.Database = getSqlite(),
): void {
  if (!userId) return;
  const now = Date.now();
  if (hasTable(sqlite, 'revoked_sessions')) {
    sqlite
      .prepare(
        `INSERT INTO revoked_sessions (session_id, user_id, reason, revoked_at, expires_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(`ALL:${userId}:${now}`, userId, reason, now, now + 30 * 24 * 60 * 60 * 1000);
    return;
  }

  if (hasTable(sqlite, 'app_settings')) {
    sqlite
      .prepare(
        `INSERT INTO app_settings (key, value, description, updated_at, updated_by)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(`security.user_revoked_before.${userId}`, String(now), `Bulk revocation (${reason}) pre-0003`, now, 'admin');
    return;
  }

  throw new Error('SECURITY_REVOCATION_UNAVAILABLE: Unable to persist user session revocation.');
}

export function checkPersistentRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now = Date.now(),
  sqlite: Database.Database = getSqlite(),
): { allowed: boolean; remaining: number; retryAfterMs: number; persisted: boolean; migrationRequired?: boolean } {
  const normalizedKey = key.trim() || 'unknown';

  if (!hasTable(sqlite, 'rate_limit_buckets')) {
    const mem = loginRateLimiter.check(normalizedKey, limit, windowMs, now);
    return { ...mem, persisted: false, migrationRequired: true };
  }

  const cutoff = now - windowMs;
  const tx = sqlite.transaction(() => {
    sqlite.prepare('DELETE FROM rate_limit_buckets WHERE expires_at < ?').run(now);
    const existing = sqlite
      .prepare('SELECT timestamps_json FROM rate_limit_buckets WHERE bucket_key = ?')
      .get(normalizedKey) as { timestamps_json?: string } | undefined;

    let active: number[] = [];
    if (existing?.timestamps_json) {
      try {
        const parsed = JSON.parse(existing.timestamps_json) as unknown[];
        active = parsed.filter((n): n is number => typeof n === 'number' && n > cutoff);
      } catch {
        active = [];
      }
    }

    if (active.length >= limit) {
      const oldest = active[0] ?? now;
      return {
        allowed: false,
        remaining: 0,
        retryAfterMs: Math.max(0, oldest + windowMs - now),
        persisted: true,
      };
    }

    active.push(now);
    sqlite
      .prepare(
        `INSERT INTO rate_limit_buckets (bucket_key, timestamps_json, expires_at, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(bucket_key) DO UPDATE SET
           timestamps_json = excluded.timestamps_json,
           expires_at = excluded.expires_at,
           updated_at = excluded.updated_at`,
      )
      .run(normalizedKey, JSON.stringify(active), now + windowMs, now);

    return {
      allowed: true,
      remaining: Math.max(0, limit - active.length),
      retryAfterMs: 0,
      persisted: true,
    };
  });

  return tx();
}

export function buildChainedAuditMetadata(
  params: {
    id: string;
    timestampMs: number;
    action: string;
    userId?: string;
    resourceType?: string;
    resourceId?: string;
    success: boolean;
    metadata?: Record<string, unknown>;
  },
  sqlite: Database.Database = getSqlite(),
): string {
  const cleanMeta = params.metadata ? sanitizeAuditMetadata(params.metadata) : {};
  const metadataCanonical = Object.keys(cleanMeta).length > 0 ? JSON.stringify(cleanMeta) : '';

  let prevHash = AUDIT_GENESIS_HASH;
  let seq = 1;

  try {
    const lastRows = sqlite
      .prepare('SELECT metadata FROM audit_logs ORDER BY timestamp DESC, rowid DESC LIMIT 10')
      .all() as Array<{ metadata: string | null }>;
    for (const row of lastRows) {
      const { integrity } = extractIntegrityMetadata(row.metadata);
      if (integrity) {
        prevHash = integrity.hash;
        seq = integrity.seq + 1;
        break;
      }
    }
  } catch {
    // Genesis fallback
  }

  const hash = computeAuditChainHash({
    prevHash,
    id: params.id,
    timestampMs: params.timestampMs,
    action: params.action,
    userId: params.userId ?? null,
    resourceType: params.resourceType ?? null,
    resourceId: params.resourceId ?? null,
    success: params.success,
    metadataCanonical,
  });

  const integrity: AuditIntegrityEnvelope = {
    algo: 'sha256-chain-v1',
    seq,
    prevHash,
    hash,
    timestampMs: params.timestampMs,
  };

  return JSON.stringify({
    ...cleanMeta,
    __integrity: integrity,
  });
}

/**
 * Atomically reads the latest hash-chain head and inserts the new audit row inside
 * SQLite BEGIN IMMEDIATE so concurrent async writes cannot fork or corrupt seq/prevHash.
 */
export function insertChainedAuditLogAtomic(
  params: {
    id?: string;
    timestampMs?: number;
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
  },
  sqlite: Database.Database = getSqlite(),
): string {
  const id = params.id ?? randomUUID();
  const timestampMs = params.timestampMs ?? Date.now();
  const success = params.success ?? true;

  const atomicWrite = sqlite.transaction(() => {
    const chainedMeta = buildChainedAuditMetadata(
      {
        id,
        timestampMs,
        action: params.action,
        userId: params.userId,
        resourceType: params.resourceType,
        resourceId: params.resourceId,
        success,
        metadata: params.metadata,
      },
      sqlite,
    );

    sqlite
      .prepare(
        `INSERT INTO audit_logs
          (id, timestamp, user_id, username_snapshot, action, resource_type, resource_id, success, source_ip, user_agent, metadata, error_code)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        timestampMs,
        params.userId ?? null,
        params.usernameSnapshot ?? null,
        params.action,
        params.resourceType ?? null,
        params.resourceId ?? null,
        success ? 1 : 0,
        params.sourceIp ?? null,
        params.userAgent ? params.userAgent.slice(0, 512) : null,
        chainedMeta,
        params.errorCode ?? null,
      );
  });

  atomicWrite.immediate();
  return id;
}

export function verifyAuditChainFromDb(
  limit = 500,
  sqlite: Database.Database = getSqlite(),
): AuditChainVerificationResult {
  const rows = sqlite
    .prepare(
      `SELECT id, timestamp, action, user_id, resource_type, resource_id, success, metadata
       FROM audit_logs
       ORDER BY timestamp DESC, rowid DESC
       LIMIT ?`,
    )
    .all(Math.max(1, Math.min(limit, 5000))) as Array<{
    id: string;
    timestamp: number;
    action: string;
    user_id: string | null;
    resource_type: string | null;
    resource_id: string | null;
    success: number;
    metadata: string | null;
  }>;

  const oldestFirst = rows.reverse().map((r) => ({
    id: r.id,
    timestampMs: Number(r.timestamp),
    action: r.action,
    userId: r.user_id,
    resourceType: r.resource_type,
    resourceId: r.resource_id,
    success: Boolean(r.success),
    metadata: r.metadata,
  }));

  return verifyAuditLogChain(oldestFirst);
}

export interface SecretInventoryAudit {
  keySeparation: ReturnType<typeof inspectKeySeparationHealth>;
  networkDevicesSnmp: { totalWithCommunity: number; encryptedV2: number; encryptedV1: number; plaintext: number };
  adConfiguration: { total: number; encryptedV2: number; encryptedV1: number; plaintext: number };
  snmpCredentialsTable: { total: number; encryptedV2: number; encryptedV1: number; plaintext: number };
}

export function auditLegacyPlaintextSecrets(
  sqlite: Database.Database = getSqlite(),
): SecretInventoryAudit {
  const devRows = sqlite
    .prepare('SELECT snmp_community FROM network_devices WHERE snmp_community IS NOT NULL')
    .all() as Array<{ snmp_community: string | null }>;
  const networkDevicesSnmp = { totalWithCommunity: 0, encryptedV2: 0, encryptedV1: 0, plaintext: 0 };
  for (const r of devRows) {
    const cls = isEncryptedSecretEnvelope(r.snmp_community);
    if (cls === 'empty') continue;
    networkDevicesSnmp.totalWithCommunity++;
    if (cls === 'v2') networkDevicesSnmp.encryptedV2++;
    else if (cls === 'legacy-v1') networkDevicesSnmp.encryptedV1++;
    else networkDevicesSnmp.plaintext++;
  }

  const adRows = sqlite
    .prepare("SELECT value AS bind_password_enc FROM app_settings WHERE key = 'ad.service_account_password'")
    .all() as Array<{ bind_password_enc: string | null }>;
  const adConfiguration = { total: 0, encryptedV2: 0, encryptedV1: 0, plaintext: 0 };
  for (const r of adRows) {
    const cls = isEncryptedSecretEnvelope(r.bind_password_enc);
    if (cls === 'empty') continue;
    adConfiguration.total++;
    if (cls === 'v2') adConfiguration.encryptedV2++;
    else if (cls === 'legacy-v1') adConfiguration.encryptedV1++;
    else adConfiguration.plaintext++;
  }

  const credRows = sqlite
    .prepare('SELECT community, auth_passphrase, priv_passphrase FROM snmp_credentials')
    .all() as Array<{ community: string | null; auth_passphrase: string | null; priv_passphrase: string | null }>;
  const snmpCredentialsTable = { total: 0, encryptedV2: 0, encryptedV1: 0, plaintext: 0 };
  for (const r of credRows) {
    for (const val of [r.community, r.auth_passphrase, r.priv_passphrase]) {
      const cls = isEncryptedSecretEnvelope(val);
      if (cls === 'empty') continue;
      snmpCredentialsTable.total++;
      if (cls === 'v2') snmpCredentialsTable.encryptedV2++;
      else if (cls === 'legacy-v1') snmpCredentialsTable.encryptedV1++;
      else snmpCredentialsTable.plaintext++;
    }
  }

  return {
    keySeparation: inspectKeySeparationHealth(),
    networkDevicesSnmp,
    adConfiguration,
    snmpCredentialsTable,
  };
}

/**
 * Encrypts plaintext SNMP/AD credentials or rotates v1 -> v2 envelopes inside an explicit transaction.
 * Intended for CLI migration / admin maintenance tasks — never runs implicitly against production DB on import.
 */
export function migrateAndRotateStoredSecrets(
  sqlite: Database.Database = getSqlite(),
  env: Record<string, string | undefined> = process.env,
): { rotatedSnmpDevices: number; rotatedAdConfigs: number; rotatedSnmpCredentials: number } {
  let rotatedSnmpDevices = 0;
  let rotatedAdConfigs = 0;
  let rotatedSnmpCredentials = 0;

  const tx = sqlite.transaction(() => {
    const devRows = sqlite
      .prepare('SELECT id, management_ip, snmp_community FROM network_devices WHERE snmp_community IS NOT NULL')
      .all() as Array<{ id: string; management_ip: string; snmp_community: string }>;
    for (const row of devRows) {
      const cls = isEncryptedSecretEnvelope(row.snmp_community);
      if (cls === 'plaintext') {
        const sealed = sealVersionedSecret(
          row.snmp_community,
          'snmp-credentials',
          `snmp.community:${row.management_ip.trim()}`,
          env,
        );
        sqlite.prepare('UPDATE network_devices SET snmp_community = ? WHERE id = ?').run(sealed, row.id);
        rotatedSnmpDevices++;
      } else if (cls === 'legacy-v1' || cls === 'v2') {
        const res = reencryptVersionedSecret(
          row.snmp_community,
          'snmp-credentials',
          `snmp.community:${row.management_ip.trim()}`,
          env,
        );
        if (res.rotated !== row.snmp_community) {
          sqlite.prepare('UPDATE network_devices SET snmp_community = ? WHERE id = ?').run(res.rotated, row.id);
          rotatedSnmpDevices++;
        }
      }
    }

    const adRows = sqlite
      .prepare("SELECT key, value AS bind_password_enc FROM app_settings WHERE key = 'ad.service_account_password' AND value IS NOT NULL")
      .all() as Array<{ key: string; bind_password_enc: string }>;
    for (const row of adRows) {
      const cls = isEncryptedSecretEnvelope(row.bind_password_enc);
      if (cls === 'plaintext') {
        const sealed = sealVersionedSecret(
          row.bind_password_enc,
          'ad-credentials',
          'ad.service_account_password.v1',
          env,
        );
        sqlite.prepare('UPDATE app_settings SET value = ?, updated_at = ? WHERE key = ?').run(sealed, Date.now(), row.key);
        rotatedAdConfigs++;
      } else if (cls === 'legacy-v1' || cls === 'v2') {
        const opened = openVersionedSecret(
          row.bind_password_enc,
          'ad-credentials',
          'ad.service_account_password.v1',
          env,
        );
        const sealed = sealVersionedSecret(
          opened.plaintext,
          'ad-credentials',
          'ad.service_account_password.v1',
          env,
        );
        sqlite.prepare('UPDATE app_settings SET value = ?, updated_at = ? WHERE key = ?').run(sealed, Date.now(), row.key);
        rotatedAdConfigs++;
      }
    }

    const credRows = sqlite
      .prepare('SELECT id, label, community, auth_passphrase, priv_passphrase FROM snmp_credentials')
      .all() as Array<{
      id: string;
      label: string;
      community: string | null;
      auth_passphrase: string | null;
      priv_passphrase: string | null;
    }>;
    for (const row of credRows) {
      let changed = false;
      const rotateField = (val: string | null, field: string): string | null => {
        if (!val) return null;
        const cls = isEncryptedSecretEnvelope(val);
        const ctx = `snmp.cred:${row.id}:${field}`;
        if (cls === 'plaintext') {
          changed = true;
          return sealVersionedSecret(val, 'snmp-credentials', ctx, env);
        }
        if (cls === 'legacy-v1') {
          changed = true;
          const opened = openVersionedSecret(val, 'snmp-credentials', ctx, env);
          return sealVersionedSecret(opened.plaintext, 'snmp-credentials', ctx, env);
        }
        return val;
      };
      const nextComm = rotateField(row.community, 'community');
      const nextAuth = rotateField(row.auth_passphrase, 'auth_key');
      const nextPriv = rotateField(row.priv_passphrase, 'priv_key');
      if (changed) {
        sqlite
          .prepare('UPDATE snmp_credentials SET community = ?, auth_passphrase = ?, priv_passphrase = ? WHERE id = ?')
          .run(nextComm, nextAuth, nextPriv, row.id);
        rotatedSnmpCredentials++;
      }
    }
  });

  tx();
  return { rotatedSnmpDevices, rotatedAdConfigs, rotatedSnmpCredentials };
}

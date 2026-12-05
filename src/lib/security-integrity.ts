import { createHash } from 'node:crypto';

export const AUDIT_GENESIS_HASH = '0'.repeat(64);

const SENSITIVE_FIELD_NAMES = new Set(
  [
    'password',
    'passwordHash',
    'bindPassword',
    'bindPasswordEnc',
    'token',
    'secret',
    'credential',
    'authToken',
    'accessToken',
    'refreshToken',
    'apiKey',
    'privateKey',
    'snmpCommunity',
    'community',
    'authPassphrase',
    'privPassphrase',
    'authKey',
    'privKey',
    'authorization',
    'cookie',
    'set-cookie',
    'agentToken',
    'enrollmentToken',
    'leaseToken',
  ].map((k) => k.toLowerCase()),
);

const SENSITIVE_KEY_PATTERN =
  /password|secret|credential|token|passphrase|private.?key|priv.?key|auth.?key|community|authorization|cookie/i;

const INLINE_BEARER_PATTERN = /(Bearer\s+)[A-Za-z0-9\-._~+/=:]{8,}/gi;

export function sanitizeAuditValue(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.replace(INLINE_BEARER_PATTERN, '$1[REDACTED]');
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeAuditValue(item));
  }
  if (typeof value === 'object' && value !== null) {
    return sanitizeAuditMetadata(value as Record<string, unknown>);
  }
  return value;
}

export function sanitizeAuditMetadata(obj: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    // Allow our own integrity digest metadata block cleanly
    if (key === '__integrity') {
      result[key] = value;
      continue;
    }
    if (SENSITIVE_FIELD_NAMES.has(key.toLowerCase()) || SENSITIVE_KEY_PATTERN.test(key)) {
      result[key] = '[REDACTED]';
      continue;
    }
    result[key] = sanitizeAuditValue(value);
  }
  return result;
}

export interface AuditChainRecordInput {
  prevHash: string;
  id: string;
  timestampMs: number;
  action: string;
  userId?: string | null;
  resourceType?: string | null;
  resourceId?: string | null;
  success: boolean;
  metadataCanonical: string;
}

export function computeAuditChainHash(input: AuditChainRecordInput): string {
  const canonical = JSON.stringify({
    prevHash: input.prevHash || AUDIT_GENESIS_HASH,
    id: input.id,
    timestampMs: input.timestampMs,
    action: input.action,
    userId: input.userId ?? null,
    resourceType: input.resourceType ?? null,
    resourceId: input.resourceId ?? null,
    success: Boolean(input.success),
    metadataCanonical: input.metadataCanonical,
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export interface AuditIntegrityEnvelope {
  algo: 'sha256-chain-v1';
  seq: number;
  prevHash: string;
  hash: string;
  timestampMs: number;
}

export interface AuditVerificationEntry {
  id: string;
  timestampMs: number;
  action: string;
  userId?: string | null;
  resourceType?: string | null;
  resourceId?: string | null;
  success: boolean;
  metadata?: string | null;
}

export interface AuditChainVerificationResult {
  valid: boolean;
  totalInspected: number;
  chainedRecords: number;
  legacyUnchainedRecords: number;
  brokenAtId: string | null;
  brokenReason: string | null;
  latestHash: string | null;
}

export function extractIntegrityMetadata(rawMetadata: string | null | undefined): {
  integrity: AuditIntegrityEnvelope | null;
  metadataWithoutIntegrity: Record<string, unknown> | null;
} {
  if (!rawMetadata) return { integrity: null, metadataWithoutIntegrity: null };
  try {
    const parsed = JSON.parse(rawMetadata) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') {
      return { integrity: null, metadataWithoutIntegrity: null };
    }
    const rawInt = parsed.__integrity as Partial<AuditIntegrityEnvelope> | undefined;
    const integrity =
      rawInt &&
      rawInt.algo === 'sha256-chain-v1' &&
      typeof rawInt.hash === 'string' &&
      typeof rawInt.prevHash === 'string' &&
      typeof rawInt.seq === 'number'
        ? (rawInt as AuditIntegrityEnvelope)
        : null;
    const rest: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (k !== '__integrity') rest[k] = v;
    }
    return {
      integrity,
      metadataWithoutIntegrity: Object.keys(rest).length > 0 ? rest : null,
    };
  } catch {
    return { integrity: null, metadataWithoutIntegrity: null };
  }
}

/**
 * Verifies an ordered (oldest -> newest) slice of audit log entries.
 * Legacy rows inserted before chain adoption are counted separately unless a chained row appears after them
 * and breaks linkage with its preceding chained row.
 */
export function verifyAuditLogChain(entriesOldestFirst: AuditVerificationEntry[]): AuditChainVerificationResult {
  let chainedRecords = 0;
  let legacyUnchainedRecords = 0;
  let expectedPrevHash: string | null = null;
  let latestHash: string | null = null;

  for (const entry of entriesOldestFirst) {
    const { integrity, metadataWithoutIntegrity } = extractIntegrityMetadata(entry.metadata);
    if (!integrity) {
      if (chainedRecords > 0) {
        return {
          valid: false,
          totalInspected: entriesOldestFirst.length,
          chainedRecords,
          legacyUnchainedRecords,
          brokenAtId: entry.id,
          brokenReason: 'Unchained record encountered after hash-chained audit segment started.',
          latestHash,
        };
      }
      legacyUnchainedRecords++;
      continue;
    }

    if (expectedPrevHash !== null && integrity.prevHash !== expectedPrevHash) {
      return {
        valid: false,
        totalInspected: entriesOldestFirst.length,
        chainedRecords,
        legacyUnchainedRecords,
        brokenAtId: entry.id,
        brokenReason: `Previous hash mismatch (expected ${expectedPrevHash.slice(0, 12)}..., got ${integrity.prevHash.slice(0, 12)}...).`,
        latestHash,
      };
    }

    const metadataCanonical = metadataWithoutIntegrity ? JSON.stringify(metadataWithoutIntegrity) : '';
    const recomputed = computeAuditChainHash({
      prevHash: integrity.prevHash,
      id: entry.id,
      timestampMs: integrity.timestampMs || entry.timestampMs,
      action: entry.action,
      userId: entry.userId ?? null,
      resourceType: entry.resourceType ?? null,
      resourceId: entry.resourceId ?? null,
      success: entry.success,
      metadataCanonical,
    });

    if (recomputed !== integrity.hash) {
      return {
        valid: false,
        totalInspected: entriesOldestFirst.length,
        chainedRecords,
        legacyUnchainedRecords,
        brokenAtId: entry.id,
        brokenReason: 'SHA-256 digest mismatch — audit row payload may have been modified.',
        latestHash,
      };
    }

    chainedRecords++;
    expectedPrevHash = integrity.hash;
    latestHash = integrity.hash;
  }

  return {
    valid: true,
    totalInspected: entriesOldestFirst.length,
    chainedRecords,
    legacyUnchainedRecords,
    brokenAtId: null,
    brokenReason: null,
    latestHash,
  };
}

/**
 * Classifies whether a stored secret string is an AES-256-GCM encrypted envelope vs legacy plaintext.
 */
export function isEncryptedSecretEnvelope(value: string | null | undefined): 'v2' | 'legacy-v1' | 'plaintext' | 'empty' {
  if (!value || !value.trim()) return 'empty';
  const trimmed = value.trim();
  if (trimmed.startsWith('v2:')) {
    const parts = trimmed.slice(3).split(':');
    if (parts.length >= 2 && parts[1].split('.').length === 3) {
      return 'v2';
    }
  }
  const dotParts = trimmed.split('.');
  if (dotParts.length === 3) {
    try {
      const iv = Buffer.from(dotParts[0], 'base64');
      const tag = Buffer.from(dotParts[1], 'base64');
      if (iv.length === 12 && tag.length === 16 && dotParts[2].length > 0) {
        return 'legacy-v1';
      }
    } catch {
      // Not base64 AES-GCM
    }
  }
  return 'plaintext';
}

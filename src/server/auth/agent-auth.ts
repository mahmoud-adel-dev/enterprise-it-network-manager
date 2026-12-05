import 'server-only';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { db } from '@/server/db';
import * as schema from '@/server/db/schema';
import { eq } from 'drizzle-orm';
import bcrypt from 'bcryptjs';

const TOKEN_HASH_ROUNDS = 10;
const VERIFIED_CACHE_TTL_MS = 2 * 60 * 1000; // 2-minute bounded window for rotated/revoked defense-in-depth
const VERIFIED_CACHE_MAX_ENTRIES = 2000;
const EPHEMERAL_FALLBACK_KEY = randomBytes(32);

interface CachedVerification {
  digest: Buffer;
  storedHashDigest: Buffer;
  expiresAt: number;
}

const verifiedTokenCache = new Map<string, CachedVerification>();
let cacheHits = 0;
let cacheMisses = 0;

function getCacheHmacKey(): Buffer | string {
  const secret = process.env['AUTH_SECRET'];
  return secret && secret.length >= 32 ? secret : EPHEMERAL_FALLBACK_KEY;
}

function sha256Buffer(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function computeVerificationDigest(agentId: string, secret: string, bcryptHash: string): Buffer {
  return createHmac('sha256', getCacheHmacKey())
    .update(`${agentId}:${bcryptHash}:${secret}`)
    .digest();
}

export function invalidateAgentAuthCache(agentId?: string): void {
  if (!agentId) {
    verifiedTokenCache.clear();
    return;
  }
  verifiedTokenCache.delete(agentId);
}

export function getAgentAuthCacheStats(): { entries: number; hits: number; misses: number } {
  return {
    entries: verifiedTokenCache.size,
    hits: cacheHits,
    misses: cacheMisses,
  };
}

/**
 * Hash an agent bearer token for storage.
 * We use bcrypt so brute-force is expensive even if DB is leaked.
 */
export async function hashAgentToken(token: string): Promise<string> {
  return bcrypt.hash(token, TOKEN_HASH_ROUNDS);
}

export async function verifyAgentToken(token: string, hash: string): Promise<boolean> {
  return bcrypt.compare(token, hash);
}

/**
 * Generates an agent bearer token synchronously as `${agentId}:${secret}`.
 * Caller persists `await hashAgentToken(secret)` in SQLite.
 */
export function generateAgentToken(agentId: string): {
  agentId: string;
  secret: string;
  rawToken: string;
} {
  const secret = randomBytes(32).toString('base64url');
  const rawToken = `${agentId}:${secret}`;
  return { agentId, secret, rawToken };
}

/**
 * Validates an Agent Bearer token given a live DB row fetcher.
 * Separated so isolated concurrent unit & stress tests can exercise identical
 * HMAC cache hit/miss, rotation invalidation, and rejection logic against temp SQLite DBs.
 */
export async function authenticateAgentWithLookup(
  authHeader: string | null,
  lookupByAgentId: (
    agentId: string,
  ) => Promise<typeof schema.devices.$inferSelect | null | undefined> | typeof schema.devices.$inferSelect | null | undefined,
  now = Date.now(),
): Promise<typeof schema.devices.$inferSelect | null> {
  if (!authHeader?.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7);
  if (!token) return null;

  const colonIdx = token.indexOf(':');
  if (colonIdx <= 0) return null;

  const agentId = token.slice(0, colonIdx);
  const secret = token.slice(colonIdx + 1);
  if (!agentId || !secret) return null;

  const device = await lookupByAgentId(agentId);

  if (!device?.agentToken) {
    verifiedTokenCache.delete(agentId);
    return null;
  }
  if (
    device.managementStatus === 'RETIRED' ||
    device.managementStatus === 'UNMANAGED' ||
    device.approvalStatus === 'REJECTED'
  ) {
    verifiedTokenCache.delete(agentId);
    return null;
  }

  const cached = verifiedTokenCache.get(agentId);
  const storedHashDigest = sha256Buffer(device.agentToken);

  // Full stored-hash equality check guarantees cross-process credential rotation invalidation immediately
  if (
    cached &&
    cached.expiresAt > now &&
    cached.storedHashDigest.length === storedHashDigest.length &&
    timingSafeEqual(cached.storedHashDigest, storedHashDigest)
  ) {
    const candidateDigest = computeVerificationDigest(agentId, secret, device.agentToken);
    if (
      candidateDigest.length === cached.digest.length &&
      timingSafeEqual(candidateDigest, cached.digest)
    ) {
      cacheHits++;
      return device;
    }
    verifiedTokenCache.delete(agentId);
  }

  cacheMisses++;
  const valid = await verifyAgentToken(secret, device.agentToken);
  if (!valid) return null;

  if (verifiedTokenCache.size >= VERIFIED_CACHE_MAX_ENTRIES) {
    const oldestKey = verifiedTokenCache.keys().next().value;
    if (oldestKey !== undefined) verifiedTokenCache.delete(oldestKey);
  }

  verifiedTokenCache.set(agentId, {
    digest: computeVerificationDigest(agentId, secret, device.agentToken),
    storedHashDigest,
    expiresAt: now + VERIFIED_CACHE_TTL_MS,
  });

  return device;
}

/**
 * Validate the Agent Bearer token from the Authorization header against SQLite devices table.
 */
export async function authenticateAgent(
  authHeader: string | null,
): Promise<typeof schema.devices.$inferSelect | null> {
  return authenticateAgentWithLookup(authHeader, (agentId) =>
    db
      .select()
      .from(schema.devices)
      .where(eq(schema.devices.agentId, agentId))
      .get(),
  );
}

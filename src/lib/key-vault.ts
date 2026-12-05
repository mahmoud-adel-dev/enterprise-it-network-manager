import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
} from 'node:crypto';
import { openConfig, sealConfig } from './switch-vault';

export type EncryptionDomain = 'switch-config' | 'ad-credentials' | 'snmp-credentials';

export interface KeyRingEntry {
  keyId: string;
  key: Buffer;
  sourceEnv: string;
  separatedFromAuth: boolean;
}

export interface KeySeparationStatus {
  domain: EncryptionDomain;
  activeKeyId: string;
  sourceEnv: string;
  separatedFromAuth: boolean;
  previousKeysCount: number;
  warning: string | null;
}

const DOMAIN_CONFIG: Record<
  EncryptionDomain,
  {
    primaryEnvs: string[];
    previousEnvs: string[];
    contextPrefix: string;
    hkdfSalt: string;
  }
> = {
  'switch-config': {
    primaryEnvs: ['SWITCH_CONFIG_KEY', 'ENCRYPTION_MASTER_KEY'],
    previousEnvs: ['SWITCH_CONFIG_KEY_PREVIOUS'],
    contextPrefix: 'switch-config',
    hkdfSalt: 'em-vault-switch-config-v2',
  },
  'ad-credentials': {
    primaryEnvs: ['AD_CONFIG_KEY', 'ENCRYPTION_MASTER_KEY'],
    previousEnvs: ['AD_CONFIG_KEY_PREVIOUS'],
    contextPrefix: 'ad.service_account_password.v1',
    hkdfSalt: 'em-vault-ad-credentials-v2',
  },
  'snmp-credentials': {
    primaryEnvs: ['SNMP_CONFIG_KEY', 'ENCRYPTION_MASTER_KEY', 'SWITCH_CONFIG_KEY'],
    previousEnvs: ['SNMP_CONFIG_KEY_PREVIOUS', 'SWITCH_CONFIG_KEY_PREVIOUS'],
    contextPrefix: 'snmp.community',
    hkdfSalt: 'em-vault-snmp-credentials-v2',
  },
};

function isUsableSecret(value: string | undefined): value is string {
  return Boolean(
    value &&
      value.trim().length >= 32 &&
      !value.trim().startsWith('REPLACE_WITH_'),
  );
}

function normalizeSecretBuffer(secret: string, domain: EncryptionDomain, saltOverride?: string): Buffer {
  const trimmed = secret.trim();
  // Exact 64-hex key preserves direct 32-byte key compatibility when used directly,
  // while domain-scoped HKDF isolates keys when derived from ENCRYPTION_MASTER_KEY or multi-purpose secrets.
  if (/^[0-9a-fA-F]{64}$/.test(trimmed) && !saltOverride) {
    return Buffer.from(trimmed, 'hex');
  }
  const derived = hkdfSync(
    'sha256',
    Buffer.from(trimmed, 'utf8'),
    Buffer.from(saltOverride ?? DOMAIN_CONFIG[domain].hkdfSalt, 'utf8'),
    Buffer.from(`enterprise-it-manager:${domain}:v2`, 'utf8'),
    32,
  );
  return Buffer.from(derived);
}

function legacyDomainShaKey(domain: EncryptionDomain, secret: string): Buffer | null {
  if (domain === 'ad-credentials') {
    return createHash('sha256').update(`ad-vault:${secret}`).digest();
  }
  if (domain === 'snmp-credentials') {
    return createHash('sha256').update(`snmp-vault:${secret}`).digest();
  }
  return /^[0-9a-fA-F]{64}$/.test(secret.trim()) ? Buffer.from(secret.trim(), 'hex') : null;
}

function parsePreviousEntries(raw: string | undefined, domain: EncryptionDomain, envName: string): KeyRingEntry[] {
  if (!raw || !raw.trim()) return [];
  const entries: KeyRingEntry[] = [];
  for (const part of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
    const colonIdx = part.indexOf(':');
    const hasExplicitId = colonIdx > 0 && colonIdx < 24 && !part.startsWith('http');
    const keyId = hasExplicitId ? part.slice(0, colonIdx).trim() : `prev-${entries.length + 1}`;
    const secret = hasExplicitId ? part.slice(colonIdx + 1).trim() : part;
    if (!isUsableSecret(secret)) continue;
    entries.push({
      keyId,
      key: normalizeSecretBuffer(secret, domain, DOMAIN_CONFIG[domain].hkdfSalt),
      sourceEnv: envName,
      separatedFromAuth: envName !== 'AUTH_SECRET',
    });
  }
  return entries;
}

export function resolveDomainKeyRing(
  domain: EncryptionDomain,
  env: Record<string, string | undefined> = process.env,
): {
  primary: KeyRingEntry;
  fallbacks: KeyRingEntry[];
  warning: string | null;
} {
  const cfg = DOMAIN_CONFIG[domain];
  let primary: KeyRingEntry | null = null;
  let warning: string | null = null;

  for (const envName of cfg.primaryEnvs) {
    const val = env[envName];
    if (isUsableSecret(val)) {
      const useMasterDerivation = envName === 'ENCRYPTION_MASTER_KEY' || !/^[0-9a-fA-F]{64}$/.test(val.trim());
      primary = {
        keyId: envName.toLowerCase().replace(/_/g, '-'),
        key: normalizeSecretBuffer(val, domain, useMasterDerivation ? cfg.hkdfSalt : undefined),
        sourceEnv: envName,
        separatedFromAuth: true,
      };
      break;
    }
  }

  // Controlled fallback only for AD/SNMP backward compatibility if dedicated encryption key env is absent
  if (!primary && domain !== 'switch-config') {
    const legacyFallback = env['AUTH_SECRET'];
    if (isUsableSecret(legacyFallback)) {
      primary = {
        keyId: 'legacy-auth-fallback',
        key: normalizeSecretBuffer(legacyFallback, domain, cfg.hkdfSalt),
        sourceEnv: 'AUTH_SECRET',
        separatedFromAuth: false,
      };
      warning = `Using AUTH_SECRET fallback for ${domain}; configure ENCRYPTION_MASTER_KEY or ${cfg.primaryEnvs[0]} to separate signing and encryption keys.`;
    }
  }

  if (!primary) {
    throw new Error(
      `No encryption key configured for ${domain}. Set ${cfg.primaryEnvs[0]} or ENCRYPTION_MASTER_KEY (at least 32 characters).`,
    );
  }

  const fallbacks: KeyRingEntry[] = [];
  for (const prevEnv of cfg.previousEnvs) {
    fallbacks.push(...parsePreviousEntries(env[prevEnv], domain, prevEnv));
  }

  // Also allow decrypting v1 legacy SHA-256 blobs produced under AUTH_SECRET / SWITCH_CONFIG_KEY
  for (const legacyEnv of [cfg.primaryEnvs[0], 'ENCRYPTION_MASTER_KEY', 'SWITCH_CONFIG_KEY', 'AUTH_SECRET']) {
    const raw = env[legacyEnv];
    if (!isUsableSecret(raw)) continue;
    const legacyKey = legacyDomainShaKey(domain, raw);
    if (legacyKey) {
      fallbacks.push({
        keyId: `legacy-v1-${legacyEnv.toLowerCase()}`,
        key: legacyKey,
        sourceEnv: legacyEnv,
        separatedFromAuth: legacyEnv !== 'AUTH_SECRET',
      });
    }
    const hkdfKey = normalizeSecretBuffer(raw, domain, cfg.hkdfSalt);
    fallbacks.push({
      keyId: `compat-${legacyEnv.toLowerCase()}`,
      key: hkdfKey,
      sourceEnv: legacyEnv,
      separatedFromAuth: legacyEnv !== 'AUTH_SECRET',
    });
  }

  return { primary, fallbacks, warning };
}

export function sealVersionedSecret(
  plaintext: string,
  domain: EncryptionDomain,
  context: string,
  env: Record<string, string | undefined> = process.env,
): string {
  const { primary } = resolveDomainKeyRing(domain, env);
  const iv = randomBytes(12);
  const aad = `${primary.keyId}:${context}`;
  const cipher = createCipheriv('aes-256-gcm', primary.key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const payload = [iv, cipher.getAuthTag(), encrypted].map((b) => b.toString('base64')).join('.');
  return `v2:${primary.keyId}:${payload}`;
}

export function openVersionedSecret(
  envelope: string,
  domain: EncryptionDomain,
  context: string,
  env: Record<string, string | undefined> = process.env,
): { plaintext: string; keyId: string; format: 'v2' | 'legacy-v1' } {
  const { primary, fallbacks } = resolveDomainKeyRing(domain, env);
  const allEntries = [primary, ...fallbacks];

  if (envelope.startsWith('v2:')) {
    const firstSep = envelope.indexOf(':', 3);
    if (firstSep === -1) {
      throw new Error('Malformed v2 encrypted envelope.');
    }
    const keyId = envelope.slice(3, firstSep);
    const body = envelope.slice(firstSep + 1);
    const parts = body.split('.');
    if (parts.length !== 3) {
      throw new Error('Invalid v2 encrypted payload structure.');
    }
    const [iv, tag, encrypted] = parts.map((p) => Buffer.from(p, 'base64'));
    if (iv.length !== 12 || tag.length !== 16) {
      throw new Error('Invalid v2 AES-GCM nonce or authentication tag.');
    }

    const candidates = [
      ...allEntries.filter((e) => e.keyId === keyId),
      ...allEntries.filter((e) => e.keyId !== keyId),
    ];
    for (const candidate of candidates) {
      try {
        const decipher = createDecipheriv('aes-256-gcm', candidate.key, iv);
        decipher.setAAD(Buffer.from(`${keyId}:${context}`, 'utf8'));
        decipher.setAuthTag(tag);
        const plaintext = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
        return { plaintext, keyId: candidate.keyId, format: 'v2' };
      } catch {
        // Try next candidate key in key ring
      }
    }
    throw new Error(`Unable to decrypt v2 secret for domain ${domain} with keyId=${keyId}.`);
  }

  // Legacy 3-part format (`iv.tag.ciphertext`)
  for (const candidate of allEntries) {
    try {
      const plaintext = openConfig(envelope, candidate.key, context);
      return { plaintext, keyId: candidate.keyId, format: 'legacy-v1' };
    } catch {
      // Try next key in ring
    }
  }
  throw new Error(`Unable to decrypt legacy secret for domain ${domain}.`);
}

export function reencryptVersionedSecret(
  envelope: string,
  domain: EncryptionDomain,
  context: string,
  env: Record<string, string | undefined> = process.env,
): { rotated: string; previousFormat: 'v2' | 'legacy-v1'; previousKeyId: string; newKeyId: string } {
  const opened = openVersionedSecret(envelope, domain, context, env);
  const { primary } = resolveDomainKeyRing(domain, env);
  const rotated = sealVersionedSecret(opened.plaintext, domain, context, env);
  return {
    rotated,
    previousFormat: opened.format,
    previousKeyId: opened.keyId,
    newKeyId: primary.keyId,
  };
}

export function inspectKeySeparationHealth(
  env: Record<string, string | undefined> = process.env,
): KeySeparationStatus[] {
  const domains: EncryptionDomain[] = ['switch-config', 'ad-credentials', 'snmp-credentials'];
  return domains.map((domain) => {
    try {
      const ring = resolveDomainKeyRing(domain, env);
      const prevCount = ring.fallbacks.filter((f) => f.keyId.startsWith('prev-') || f.sourceEnv.endsWith('_PREVIOUS')).length;
      return {
        domain,
        activeKeyId: ring.primary.keyId,
        sourceEnv: ring.primary.sourceEnv,
        separatedFromAuth: ring.primary.separatedFromAuth,
        previousKeysCount: prevCount,
        warning: ring.warning,
      };
    } catch (err) {
      return {
        domain,
        activeKeyId: 'unconfigured',
        sourceEnv: 'NONE',
        separatedFromAuth: false,
        previousKeysCount: 0,
        warning: err instanceof Error ? err.message : 'Unconfigured',
      };
    }
  });
}

// Re-export legacy switch-vault primitives for convenience
export { sealConfig, openConfig };

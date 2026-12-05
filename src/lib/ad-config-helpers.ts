const IPV4_REGEX = /^(\d{1,3}\.){3}\d{1,3}$/;

export function isIpv4Address(value: string): boolean {
  const trimmed = value.trim();
  if (!IPV4_REGEX.test(trimmed)) return false;
  return trimmed.split('.').every((part) => {
    const n = Number(part);
    return n >= 0 && n <= 255;
  });
}

/**
 * Derives LDAP Base DN from a domain FQDN (e.g. "corp.example.com" -> "DC=corp,DC=example,DC=com").
 * Returns null if input is an IP address or empty.
 */
export function domainToBaseDn(domainOrIp: string): string | null {
  const cleaned = domainOrIp.trim().replace(/^ldaps?:\/\//i, '').split(':')[0]?.split('/')[0]?.trim() ?? '';
  if (!cleaned || isIpv4Address(cleaned)) return null;
  const labels = cleaned.split('.').map((s) => s.trim()).filter(Boolean);
  if (labels.length === 0) return null;
  return labels.map((label) => `DC=${label}`).join(',');
}

/**
 * Extracts a domain FQDN from an LDAP Base DN (e.g. "DC=corp,DC=local" -> "corp.local").
 */
export function baseDnToDomain(baseDn: string): string | null {
  const dcs = baseDn
    .split(',')
    .map((part) => part.trim())
    .filter((part) => /^dc=/i.test(part))
    .map((part) => part.slice(3).trim())
    .filter(Boolean);
  return dcs.length > 0 ? dcs.join('.') : null;
}

/**
 * Builds a canonical LDAP/LDAPS endpoint URL from a domain name, IP, or partial URL.
 */
export function buildLdapEndpoint(hostOrUrl: string, useLdaps: boolean): string {
  const trimmed = hostOrUrl.trim();
  if (!trimmed) return '';

  if (/^ldaps?:\/\//i.test(trimmed)) {
    const withoutProto = trimmed.replace(/^ldaps?:\/\//i, '');
    const proto = useLdaps ? 'ldaps://' : 'ldap://';
    if (withoutProto.includes(':')) {
      return `${proto}${withoutProto}`;
    }
    return `${proto}${withoutProto}:${useLdaps ? 636 : 389}`;
  }

  const cleanHost = trimmed.split('/')[0] ?? trimmed;
  if (cleanHost.includes(':')) {
    return `${useLdaps ? 'ldaps://' : 'ldap://'}${cleanHost}`;
  }
  return `${useLdaps ? 'ldaps://' : 'ldap://'}${cleanHost}:${useLdaps ? 636 : 389}`;
}

/**
 * Extracts the host/IP portion from an LDAP URL for display in the simple form.
 */
export function extractHostFromEndpoint(endpoint: string | null | undefined): string {
  if (!endpoint) return '';
  return endpoint
    .trim()
    .replace(/^ldaps?:\/\//i, '')
    .split('/')[0]
    ?.split(':')[0] ?? '';
}

/**
 * Normalizes an AD administrator username for LDAP bind.
 * If a bare username like "Administrator" is entered and a domain FQDN is available,
 * returns UPN format ("Administrator@corp.local").
 */
export function normalizeAdminBindUsername(username: string, domainFqdn?: string | null): string {
  const trimmed = username.trim();
  if (!trimmed) return '';
  if (trimmed.includes('@') || trimmed.includes('\\') || trimmed.includes('=')) {
    return trimmed;
  }
  const cleanDomain = domainFqdn?.trim();
  if (cleanDomain && !isIpv4Address(cleanDomain) && cleanDomain.includes('.')) {
    return `${trimmed}@${cleanDomain}`;
  }
  return trimmed;
}


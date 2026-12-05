export interface DiscoveredNetworkHost {
  ip: string;
  mac?: string;
  hostname?: string;
  vendor?: string;
}

const IPV4_PATTERN = /(?:^|[\s(])((?:\d{1,3}\.){3}\d{1,3})(?=$|[\s)])/g;
const MAC_PATTERN = /(?:^|[^0-9a-f])([0-9a-f]{2}(?:[:-][0-9a-f]{2}){5})(?![0-9a-f])/i;

export function normalizeMacAddress(value: string | undefined): string | undefined {
  if (!value) return undefined;

  const hex = value.replace(/[^0-9a-f]/gi, '');
  if (hex.length !== 12) return undefined;

  const normalized = hex.match(/.{2}/g)?.join(':').toUpperCase();
  if (!normalized || normalized === '00:00:00:00:00:00' || normalized === 'FF:FF:FF:FF:FF:FF') {
    return undefined;
  }

  // The low bit of the first octet marks multicast/group addresses, not host NICs.
  if ((Number.parseInt(hex.slice(0, 2), 16) & 1) === 1) return undefined;

  return normalized;
}

export function parseNeighborTable(output: string): Map<string, string> {
  const neighbors = new Map<string, string>();

  for (const line of output.split(/\r?\n/)) {
    const mac = normalizeMacAddress(line.match(MAC_PATTERN)?.[1]);
    if (!mac) continue;

    for (const match of line.matchAll(IPV4_PATTERN)) {
      const ip = match[1];
      if (ip && isValidIpv4(ip)) neighbors.set(ip, mac);
    }
  }

  return neighbors;
}

export function parseNmapXml(output: string): DiscoveredNetworkHost[] {
  const hosts: DiscoveredNetworkHost[] = [];
  const hostBlocks = output.match(/<host\b[\s\S]*?<\/host>/g) ?? [];

  for (const block of hostBlocks) {
    const statusTag = block.match(/<status\b[^>]*>/)?.[0];
    if (!statusTag || getXmlAttribute(statusTag, 'state') !== 'up') continue;

    const addressTags = block.match(/<address\b[^>]*\/?\s*>/g) ?? [];
    const ipv4Tag = addressTags.find((tag) => getXmlAttribute(tag, 'addrtype') === 'ipv4');
    const macTag = addressTags.find((tag) => getXmlAttribute(tag, 'addrtype') === 'mac');
    const ip = ipv4Tag ? getXmlAttribute(ipv4Tag, 'addr') : undefined;

    if (!ip || !isValidIpv4(ip)) continue;

    const hostnameTag = block.match(/<hostname\b[^>]*\/?\s*>/)?.[0];
    const mac = normalizeMacAddress(macTag ? getXmlAttribute(macTag, 'addr') : undefined);
    const hostname = hostnameTag ? getXmlAttribute(hostnameTag, 'name') : undefined;
    const vendor = macTag ? getXmlAttribute(macTag, 'vendor') : undefined;

    hosts.push({
      ip,
      ...(mac ? { mac } : {}),
      ...(hostname ? { hostname } : {}),
      ...(vendor ? { vendor } : {}),
    });
  }

  return hosts;
}

function getXmlAttribute(tag: string, name: string): string | undefined {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const value = tag.match(new RegExp(`\\b${escapedName}="([^"]*)"`))?.[1];
  return value ? decodeXmlEntities(value) : undefined;
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function isValidIpv4(value: string): boolean {
  const parts = value.split('.');
  return parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

/**
 * Classifies ping stdout across English, Arabic, German, French, Spanish Windows & Linux/macOS outputs.
 * Windows ping.exe exits with code 0 on "Destination host unreachable", so exit code alone causes false positives.
 */
export function classifyPingOutput(
  output: string,
  targetIp: string,
): 'ALIVE' | 'UNREACHABLE' | 'TIMED_OUT' | 'UNKNOWN' {
  if (!output || !isValidIpv4(targetIp)) return 'UNKNOWN';
  const escapedIp = targetIp.replace(/\./g, '\\.');
  // Exact IPv4 boundary so 192.168.1.2 never false-matches 192.168.1.22
  const exactTargetIp = new RegExp(`(^|[^\\d.])${escapedIp}(?=$|[^\\d.])`);
  const ttlPattern = /\bttl\s*=\s*\d+/i;
  const errorLinePattern =
    /\b(unreachable|timed out|failure|general failure|transmit failed)\b|تعذر الوصول|انتهت مهلة|فشل|nicht erreichbar|zeitüberschreitung|impossible de joindre|délai d'attente|inaccesible|tiempo de espera/i;
  const timeoutPattern =
    /\btimed out\b|انتهت مهلة|zeitüberschreitung|délai d'attente|tiempo de espera/i;
  const unreachablePattern =
    /\bunreachable\b|تعذر الوصول|nicht erreichbar|impossible de joindre|inaccesible/i;

  let sawTimeout = false;
  let sawUnreachable = false;

  for (const line of output.split(/\r?\n/)) {
    if (timeoutPattern.test(line)) {
      sawTimeout = true;
      continue;
    }
    if (unreachablePattern.test(line)) {
      sawUnreachable = true;
      continue;
    }
    if (errorLinePattern.test(line)) continue;

    // A genuine ICMP echo reply from targetIp contains both exact targetIp and TTL=<n>
    if (exactTargetIp.test(line) && ttlPattern.test(line)) {
      return 'ALIVE';
    }
  }

  if (sawUnreachable) return 'UNREACHABLE';
  if (sawTimeout) return 'TIMED_OUT';
  return 'UNKNOWN';
}

export function isPingReplyAlive(output: string, targetIp: string): boolean {
  return classifyPingOutput(output, targetIp) === 'ALIVE';
}

export function isIpInCidr(ip: string, cidr: string): boolean {
  if (!isValidIpv4(ip)) return false;
  const [baseIp, prefixStr] = cidr.trim().split('/');
  if (!baseIp || !isValidIpv4(baseIp)) return false;
  const prefix = Number(prefixStr);
  if (Number.isNaN(prefix) || prefix < 0 || prefix > 32) return false;

  const toNum = (addr: string) => {
    const p = addr.split('.').map(Number);
    return (((p[0]! << 24) | (p[1]! << 16) | (p[2]! << 8) | p[3]!) >>> 0);
  };

  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  return ((toNum(ip) & mask) >>> 0) === ((toNum(baseIp) & mask) >>> 0);
}

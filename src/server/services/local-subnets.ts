import 'server-only';
import * as os from 'os';

export interface DetectedLanSubnet {
  interfaceName: string;
  ipAddress: string;
  netmask: string;
  macAddress: string;
  cidr: string;
  interfaceCidr: string;
}

function ipv4ToUint32(ip: string): number | null {
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => {
    if (!/^\d{1,3}$/.test(p)) return -1;
    const n = Number(p);
    return n >= 0 && n <= 255 ? n : -1;
  });
  if (nums.some((n) => n < 0)) return null;
  return (((nums[0]! << 24) | (nums[1]! << 16) | (nums[2]! << 8) | nums[3]!) >>> 0);
}

function uint32ToIpv4(num: number): string {
  return `${(num >>> 24) & 255}.${(num >>> 16) & 255}.${(num >>> 8) & 255}.${num & 255}`;
}

function isPrivateRfc1918(ipNum: number): boolean {
  const octet1 = (ipNum >>> 24) & 255;
  const octet2 = (ipNum >>> 16) & 255;
  if (octet1 === 10) return true; // 10.0.0.0/8
  if (octet1 === 172 && octet2 >= 16 && octet2 <= 31) return true; // 172.16.0.0/12
  if (octet1 === 192 && octet2 === 168) return true; // 192.168.0.0/16
  return false;
}

function netmaskToPrefix(netmask: string): number | null {
  const maskNum = ipv4ToUint32(netmask);
  if (maskNum === null) return null;
  let prefix = 0;
  let seenZero = false;
  for (let bit = 31; bit >= 0; bit--) {
    const isSet = ((maskNum >>> bit) & 1) === 1;
    if (isSet) {
      if (seenZero) return null;
      prefix++;
    } else {
      seenZero = true;
    }
  }
  return prefix;
}

/**
 * Canonicalizes an IPv4 CIDR string (e.g. converts "192.168.1.1/24" -> "192.168.1.0/24").
 * Returns null if the input is not a valid IPv4 CIDR.
 */
export function canonicalizeIpv4Cidr(input: string): string | null {
  const trimmed = input.trim();
  const match = /^(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})\/(\d{1,2})$/.exec(trimmed);
  if (!match) return null;

  const ipNum = ipv4ToUint32(match[1]!);
  const prefix = Number(match[2]);
  if (ipNum === null || Number.isNaN(prefix) || prefix < 8 || prefix > 32) return null;

  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  const networkNum = (ipNum & mask) >>> 0;
  return `${uint32ToIpv4(networkNum)}/${prefix}`;
}

/**
 * Automatically detects active private RFC1918 IPv4 LAN subnets attached to this host.
 * Broad interfaces (< /24) are scoped to the host's immediate /24 block for safe scanning.
 */
export function detectLocalLanSubnets(): DetectedLanSubnet[] {
  const interfaces = os.networkInterfaces();
  const detected: DetectedLanSubnet[] = [];
  const seenCidrs = new Set<string>();

  // Prefer physical-looking adapters; retain virtual adapters for explicit selection.
  const isVirtual = (name: string) => /vethernet|hyper-v|vmware|virtualbox|loopback|docker|wsl|tunnel|vpn/i.test(name);
  const ordered = Object.entries(interfaces).sort(([a], [b]) => Number(isVirtual(a)) - Number(isVirtual(b)));
  for (const [interfaceName, entries] of ordered) {
    if (!entries) continue;

    for (const entry of entries) {
      if (entry.family !== 'IPv4' || entry.internal) continue;

      const ipNum = ipv4ToUint32(entry.address);
      if (ipNum === null || !isPrivateRfc1918(ipNum)) continue;

      const rawPrefix =
        entry.cidr && entry.cidr.includes('/')
          ? Number(entry.cidr.split('/')[1])
          : netmaskToPrefix(entry.netmask);

      if (rawPrefix === null || Number.isNaN(rawPrefix) || rawPrefix < 8 || rawPrefix > 32) {
        continue;
      }

      const ifaceMask = rawPrefix === 0 ? 0 : (~0 << (32 - rawPrefix)) >>> 0;
      const ifaceNetwork = (ipNum & ifaceMask) >>> 0;
      const interfaceCidr = `${uint32ToIpv4(ifaceNetwork)}/${rawPrefix}`;

      // Scope scan subnet to /24../32 to respect max-254-host LAN safety policy
      const scanPrefix = rawPrefix >= 24 ? rawPrefix : 24;
      const scanMask = (~0 << (32 - scanPrefix)) >>> 0;
      const scanNetwork = (ipNum & scanMask) >>> 0;
      const cidr = `${uint32ToIpv4(scanNetwork)}/${scanPrefix}`;

      if (seenCidrs.has(cidr)) continue;
      seenCidrs.add(cidr);

      detected.push({
        interfaceName,
        ipAddress: entry.address,
        netmask: entry.netmask,
        macAddress: entry.mac,
        cidr,
        interfaceCidr,
      });
    }
  }

  return detected;
}

/**
 * Resolves the effective allowed CIDR allowlist:
 * - If DISCOVERY_ALLOWED_CIDRS is explicitly configured with CIDRs, uses it strictly.
 * - If DISCOVERY_ALLOWED_CIDRS is empty, "AUTO", "TRUE", or starts with "AUTO " (e.g. "AUTO true"),
 *   automatically allows the server's detected local RFC1918 subnets.
 */
export function resolveAllowedDiscoveryCidrs(): string {
  const configured = (process.env.DISCOVERY_ALLOWED_CIDRS ?? '').trim();
  const normalized = configured.toUpperCase();
  const isAutoMode =
    !configured ||
    normalized === 'AUTO' ||
    normalized.startsWith('AUTO ') ||
    normalized === 'TRUE' ||
    normalized === '1' ||
    normalized === 'YES';

  if (!isAutoMode) {
    return configured;
  }

  const localSubnets = detectLocalLanSubnets();
  return localSubnets.map((s) => s.cidr).join(',');
}

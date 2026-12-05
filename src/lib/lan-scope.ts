/** Fail closed: only explicitly approved RFC1918 IPv4 scopes, max /24 per run. */
function parse(value: string): { start: number; end: number; prefix: number } | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(value.trim());
  if (!m || m.slice(1).some(part => String(Number(part)) !== part)) return null;
  const octets = m.slice(1, 5).map(Number), prefix = Number(m[5]);
  if (octets.some(n => n > 255) || prefix < 8 || prefix > 32) return null;
  const address = octets.reduce((a, n) => a * 256 + n, 0);
  const size = 2 ** (32 - prefix), start = Math.floor(address / size) * size;
  if (start !== address) return null;
  return {start, end: start + size - 1, prefix};
}
const privateRanges = ['10.0.0.0/8','172.16.0.0/12','192.168.0.0/16'].map(s => parse(s)!);
function contains(a: {start:number;end:number}, b: {start:number;end:number}): boolean { return a.start <= b.start && a.end >= b.end; }
export function validateLanScope(cidr: string, configured: string | undefined): string | null {
  const target = parse(cidr);
  if (!target || target.prefix < 24) return 'Use a canonical IPv4 subnet from /24 to /32; split larger approved networks into /24 scopes.';
  if (!privateRanges.some(r => contains(r,target))) return 'Only private corporate IPv4 ranges are supported.';
  const approved = (configured ?? '').split(',').map(s => s.trim()).filter(Boolean).map(parse);
  if (!approved.length || approved.some(r => !r || !privateRanges.some(p => contains(p,r)))) return 'Configure DISCOVERY_ALLOWED_CIDRS with valid approved private subnets on the server.';
  if (!approved.some(r => r && contains(r,target))) return 'Subnet is not in the approved discovery allowlist.';
  return null;
}
export function lanHostCount(cidr: string): number {
  const target = parse(cidr);
  if (!target || target.prefix < 24) return 0;
  const total = target.end - target.start + 1;
  return target.prefix >= 31 ? total : total - 2;
}

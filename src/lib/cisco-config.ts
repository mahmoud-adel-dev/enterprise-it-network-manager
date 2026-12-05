/** Conservative parser for text exports from Cisco IOS-style switches. No CLI execution. */
export const MAX_CONFIG_BYTES = 512 * 1024;
export type PortConfig = { name: string; description: string | null; mode: string | null; accessVlan: number | null; nativeVlan: number | null; trunkVlans: string | null; shutdown: boolean | null };
export type ConfigSummary = { hostname: string | null; vlans: { id: number; name: string | null }[]; ports: PortConfig[]; warnings: string[] };
const vlanId = (s: string) => /^\d{1,4}$/.test(s) && Number(s) >= 1 && Number(s) <= 4094 ? Number(s) : null;
const interfaceName = /^(?:[A-Za-z][A-Za-z-]*)(?:\s*)\d+(?:[/.:-]\d+)*$/;
export function parseCiscoConfig(text: string): ConfigSummary {
  if (!text.trim() || Buffer.byteLength(text, 'utf8') > MAX_CONFIG_BYTES || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ufffd]/.test(text)) throw new Error('Use a plain UTF-8 Cisco configuration export (maximum 512 KiB).');
  const out: ConfigSummary = {hostname:null, vlans:[], ports:[], warnings:[]};
  let port: PortConfig | null = null, vlan: ConfigSummary['vlans'][number] | null = null;
  const ports = new Set<string>(), vlans = new Set<number>();
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const line = raw.trim();
    if (line.startsWith('!') || !/^\s/.test(raw)) { port=null; vlan=null; }
    let m: RegExpExecArray | null;
    if ((m=/^hostname\s+([A-Za-z0-9_.-]{1,253})$/i.exec(line))) out.hostname=m[1];
    else if ((m=/^interface\s+(.+)$/i.exec(line)) && interfaceName.test(m[1])) {
      if (ports.has(m[1])) {out.warnings.push('Duplicate interface block: '+m[1]); continue;}
      ports.add(m[1]); port={name:m[1],description:null,mode:null,accessVlan:null,nativeVlan:null,trunkVlans:null,shutdown:null}; out.ports.push(port);
    } else if ((m=/^vlan\s+(\d+)$/i.exec(line))) {
      const id=vlanId(m[1]); if(id!==null && !vlans.has(id)){vlans.add(id); vlan={id,name:null};out.vlans.push(vlan);}
    } else if (port) {
      if ((m=/^description\s+(.{1,200})$/i.exec(line))) port.description=m[1];
      else if ((m=/^switchport mode (access|trunk|dynamic auto|dynamic desirable|general)$/i.exec(line))) port.mode=m[1].toLowerCase();
      else if ((m=/^switchport access vlan (\d+)$/i.exec(line))) port.accessVlan=vlanId(m[1]);
      else if ((m=/^switchport trunk native vlan (\d+)$/i.exec(line))) port.nativeVlan=vlanId(m[1]);
      else if ((m=/^switchport trunk allowed vlan ([\d,-]{1,250}|all|none)$/i.exec(line))) port.trunkVlans=m[1];
      else if (/^shutdown$/i.test(line)) port.shutdown=true;
      else if (/^no shutdown$/i.test(line)) port.shutdown=false;
    } else if(vlan && (m=/^name\s+([\w .-]{1,100})$/i.exec(line))) vlan.name=m[1];
  }
  if(!out.hostname && !out.ports.length && !out.vlans.length) throw new Error('No recognizable IOS-style configuration found. Other Cisco formats require a model-specific parser.');
  if(!out.ports.length) out.warnings.push('No explicit interface blocks detected.');
  if(!out.vlans.length) out.warnings.push('No explicit VLAN definitions detected; some switches store VLANs separately.');
  out.warnings.push('Imported text only. Unspecified settings and live link state are unknown.');
  return out;
}
export function summaryDiff(before: ConfigSummary, after: ConfigSummary): string[] {
  const flatten = (s: ConfigSummary) => new Map<string,string>([['hostname',JSON.stringify(s.hostname)],...s.vlans.map(v=>['VLAN '+v.id,JSON.stringify(v)] as [string,string]),...s.ports.map(p=>['Interface '+p.name,JSON.stringify(p)] as [string,string])]);
  const a=flatten(before), b=flatten(after);
  return [...new Set([...a.keys(),...b.keys()])].sort().filter(k=>a.get(k)!==b.get(k)).map(k=>`${k}: ${a.get(k)??'not present'} → ${b.get(k)??'not present'}`);
}
export function validManagementIp(ip: string, allowed: string | undefined): boolean {
  const oct=ip.split('.'); if(oct.length!==4 || oct.some(x=>!/^\d{1,3}$/.test(x)||String(Number(x))!==x||Number(x)>255))return false;
  const [a,b]=oct.map(Number);
  return (a===10 || a===172 && b>=16 && b<=31 || a===192 && b===168) && (allowed??'').split(',').map(x=>x.trim()).includes(ip);
}

export function searchCiscoConfig(text: string, query: string, maxMatches = 100): Array<{ lineNumber: number; line: string }> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const matches: Array<{ lineNumber: number; line: string }> = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.toLowerCase().includes(q)) {
      matches.push({ lineNumber: i + 1, line: line.trimEnd() });
      if (matches.length >= maxMatches) break;
    }
  }
  return matches;
}

export function detectConfigDrift(baselineText: string, runningText: string): {
  hasDrift: boolean;
  differences: string[];
} {
  const baseline = parseCiscoConfig(baselineText);
  const running = parseCiscoConfig(runningText);
  const differences = summaryDiff(baseline, running);
  return {
    hasDrift: differences.length > 0,
    differences,
  };
}

export type SwitchChangeImpactLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface SwitchChangeImpactAssessment {
  level: SwitchChangeImpactLevel;
  safeguardWarnings: string[];
  protectedTargetsTouched: string[];
  requiresOutOfBandRecovery: boolean;
}

export function classifySwitchChangeImpact(params: {
  switchHostname: string | null;
  switchModel: string | null;
  proposal: string;
  diffLines?: string[];
}): SwitchChangeImpactAssessment {
  const haystack = `${params.switchHostname ?? ''} ${params.switchModel ?? ''} ${params.proposal} ${(params.diffLines ?? []).join(' ')}`.toLowerCase();
  const protectedTargetsTouched: string[] = [];
  const safeguardWarnings: string[] = [];

  if (/\bcore\b|\b9[35]00\b|distribution/i.test(`${params.switchHostname ?? ''} ${params.switchModel ?? ''}`)) {
    protectedTargetsTouched.push('Core / Distribution Switch');
    safeguardWarnings.push('Target device is classified as Core/Distribution infrastructure; schedule off-hours maintenance window.');
  }
  if (/\btrunk\b|switchport mode trunk|allowed vlan|port-channel|uplink/i.test(haystack)) {
    protectedTargetsTouched.push('Uplink / Trunk / Port-Channel');
    safeguardWarnings.push('Change touches trunk/uplink configuration; improper allowed-VLAN replacement can sever switch management connectivity.');
  }
  if (/interface vlan|mgmt|management|ip default-gateway|ip route/i.test(haystack)) {
    protectedTargetsTouched.push('Management SVI / Routing');
    safeguardWarnings.push('Change modifies management SVI or default gateway; verify console/out-of-band access before applying.');
  }
  if (/spanning-tree|no vlan|shutdown/i.test(haystack)) {
    protectedTargetsTouched.push('STP / VLAN Deletion / Port Shutdown');
    safeguardWarnings.push('Spanning-tree, VLAN removal, or interface shutdown can cause immediate LAN outage.');
  }

  let level: SwitchChangeImpactLevel = 'LOW';
  if (protectedTargetsTouched.length >= 2 || protectedTargetsTouched.includes('Core / Distribution Switch')) {
    level = 'CRITICAL';
  } else if (protectedTargetsTouched.length === 1) {
    level = 'HIGH';
  } else if (/vlan|access|interface/i.test(haystack)) {
    level = 'MEDIUM';
  }

  return {
    level,
    safeguardWarnings,
    protectedTargetsTouched,
    requiresOutOfBandRecovery: level === 'CRITICAL' || level === 'HIGH',
  };
}

export function buildSwitchRollbackChecklist(params: {
  switchHostname: string | null;
  switchModel?: string | null;
  managementIp: string;
  baselineSnapshotId: string;
  impact: SwitchChangeImpactAssessment;
}): string[] {
  const host = params.switchHostname || params.managementIp;
  const modelUpper = (params.switchModel ?? '').toUpperCase();
  const isSmb = /CBS|SG[235]50/.test(modelUpper);
  const isIosXe = /9[235]00|CAT9K|IOS-XE/.test(modelUpper);

  if (isSmb) {
    return [
      `1. Export and seal both RUNNING and STARTUP backups for ${host} (baseline ${params.baselineSnapshotId.slice(0, 8)}).`,
      '2. Perform changes strictly in Cisco Business WebUI Running Configuration without copying to Startup Configuration first.',
      '3. For trunk/uplink changes, verify additive VLAN membership rather than overwriting active native/management VLANs.',
      '4. Non-disruptive recovery: use local WebUI/console Backup & Restore of Startup file — do NOT blindly power-cycle switch unless WebUI is unreachable via local console.',
      '5. Export verified Running Configuration back into Endpoint Manager to close two-person review.',
    ];
  }

  return [
    `1. Verify baseline RUNNING & STARTUP snapshots (${params.baselineSnapshotId.slice(0, 8)}) and save a local archive copy on ${host}: copy running-config flash:baseline-${params.baselineSnapshotId.slice(0, 8)}.cfg.`,
    isIosXe
      ? `2. Preferred non-disruptive IOS-XE rollback: configure confirm / revert timer (configure terminal revert timer 5) and restore without rebooting via: configure replace flash:baseline-${params.baselineSnapshotId.slice(0, 8)}.cfg force.`
      : `2. Preferred non-disruptive IOS 15.x rollback: keep startup-config untouched and revert in-place using configure replace flash:baseline-${params.baselineSnapshotId.slice(0, 8)}.cfg or exact negation commands from the visual diff (avoid full switch reload unless SVI/management reachability is severed and no console access exists).`,
    params.impact.requiresOutOfBandRecovery
      ? '3. CRITICAL/HIGH safeguard: test from console or secondary uplink port before editing trunk allowed VLAN lists (always use `switchport trunk allowed vlan add/remove`) or management SVIs.'
      : `3. Verify access interface status, Spanning-Tree state, and MAC table learning on ${host}.`,
    '4. Export fresh running-config after verification before committing copy running-config startup-config.',
  ];
}

export interface LineDiffEntry {
  kind: 'SAME' | 'REMOVED' | 'ADDED';
  text: string;
}

export function computeLineDiff(beforeText: string, afterText: string, maxLines = 250): LineDiffEntry[] {
  const aLines = beforeText.split(/\r?\n/);
  const bLines = afterText.split(/\r?\n/);
  const bSet = new Set(bLines);
  const aSet = new Set(aLines);
  const out: LineDiffEntry[] = [];

  for (const line of aLines) {
    if (!line.trim()) continue;
    if (!bSet.has(line)) out.push({ kind: 'REMOVED', text: line });
  }
  for (const line of bLines) {
    if (!line.trim()) continue;
    out.push({ kind: aSet.has(line) ? 'SAME' : 'ADDED', text: line });
    if (out.length >= maxLines) break;
  }
  return out;
}

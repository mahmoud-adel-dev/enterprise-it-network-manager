import 'server-only';
import { db } from '@/server/db';
import * as schema from '@/server/db/schema';
import { eq, and } from 'drizzle-orm';
import { validateLanScope, lanHostCount } from '@/lib/lan-scope';
import { recordSystemEvent } from '@/server/services/audit';
import { resolveAllowedDiscoveryCidrs } from '@/server/services/local-subnets';
import {
  type DiscoveredNetworkHost,
  isIpInCidr,
  isPingReplyAlive,
  normalizeMacAddress,
  parseNeighborTable,
  parseNmapXml,
} from '@/server/services/discovery-network';
import * as dns from 'dns';
import * as net from 'net';
import * as os from 'os';
import * as cp from 'child_process';
import { promisify } from 'util';

const execFile = promisify(cp.execFile);

export async function runNetworkDiscovery(runId: string) {
  const run = await db
    .select({ run: schema.discoveryRuns, scope: schema.networkScopes })
    .from(schema.discoveryRuns)
    .innerJoin(schema.networkScopes, eq(schema.discoveryRuns.scopeId, schema.networkScopes.id))
    .where(eq(schema.discoveryRuns.id, runId))
    .get();

  if (!run) return;

  try {
    const claimed = db.update(schema.discoveryRuns).set({status:'RUNNING',startedAt:new Date()}).where(and(eq(schema.discoveryRuns.id,runId),eq(schema.discoveryRuns.status,'PENDING'))).returning({id:schema.discoveryRuns.id}).get();
    if (!claimed) return;

    // Parse CIDR targets
    const targets = run.scope.cidr.split(',').map((s) => s.trim()).filter(Boolean);

    let hostsResponded = 0;
    let hostsChecked = 0;
    let saveErrors = 0;
    if (targets.length !== 1) throw new Error('Exactly one approved subnet per run is required.');

    const allowedCidrs = resolveAllowedDiscoveryCidrs();
    for (const target of targets) {
      if (process.env.DISCOVERY_ENABLED !== 'true') throw new Error('Discovery disabled.');
      const scopeError = validateLanScope(target, allowedCidrs);
      if (scopeError) throw new Error(scopeError);

      // 1. Perform Ping Sweep using Nmap (if installed) or Native Socket/Ping Fallback
      const activeHosts = new Map<string, DiscoveredNetworkHost>();
      try {
        const { stdout } = await execFile('nmap', ['-sn', '-T4', '-oX', '-', target], {
          timeout: 30000,
          windowsHide: true,
          maxBuffer: 10 * 1024 * 1024,
        });
        for (const host of parseNmapXml(stdout)) {
          activeHosts.set(host.ip, host);
        }
      } catch (e: unknown) {
        const warnMsg = e instanceof Error ? e.message : 'Sweep error';
        console.warn('[Discovery] Nmap sweep not available or timed out, executing native sweep fallback:', warnMsg);
        // Fallback: sweep using native socket/ping probes
        const candidateIps = parseCidrToIps(target, 254);
        const BATCH_SIZE = 25;
        for (let i = 0; i < candidateIps.length; i += BATCH_SIZE) {
          const batch = candidateIps.slice(i, i + BATCH_SIZE);
          const probeResults = await Promise.all(batch.map((ip) => probeHostAlive(ip)));
          for (let j = 0; j < batch.length; j++) {
            if (probeResults[j]) {
              const ip = batch[j]!;
              activeHosts.set(ip, { ip });
            }
          }
        }
      }

      hostsChecked += lanHostCount(target);

      // Read the neighbor cache after probing so native fallback scans capture ARP-reachable hosts & MACs.
      const neighborMacs = await readNeighborMacAddresses();
      for (const [ip, mac] of neighborMacs.entries()) {
        if (isIpInCidr(ip, target) && !activeHosts.has(ip)) {
          activeHosts.set(ip, { ip, mac });
        }
      }

      const localNics = getLocalNicMap();
      const localTelemetry = getLocalOsTelemetry();
      for (const [ip, host] of activeHosts.entries()) {
        const localNic = localNics.get(ip);
        if (localNic) {
          if (!host.mac && localNic.mac) host.mac = localNic.mac;
          if (!host.hostname && localNic.hostname) host.hostname = localNic.hostname;
        }
      }

      // 2. Classify active hosts and resolve hostnames.
      const classifiedHosts: Array<{
        host: DiscoveredNetworkHost;
        classification: Awaited<ReturnType<typeof classifyDevice>>;
      }> = [];

      for (const host of activeHosts.values()) {
        try {
          const [classification, resolvedHostname] = await Promise.all([
            classifyDevice(host.ip),
            host.hostname ? Promise.resolve(host.hostname) : resolveHostname(host.ip),
          ]);
          if (resolvedHostname && !host.hostname) {
            host.hostname = resolvedHostname;
          }
          classifiedHosts.push({ host, classification });
        } catch (scanErr) {
          console.error(`Failed to classify ${host.ip}:`, scanErr);
        }
      }

      for (const { host, classification } of classifiedHosts) {
        const isLocalHost = localNics.has(host.ip);
        const macAddress = normalizeMacAddress(host.mac) ?? neighborMacs.get(host.ip) ?? localNics.get(host.ip)?.mac;
        const hostname = host.hostname;
        const vendor = host.vendor;

        try {
          await db.insert(schema.discoveryResults).values({
            runId,
            ipAddress: host.ip,
            macAddress,
            hostname,
            vendor,
            responseMethod: classification.snmp ? 'SNMP' : macAddress ? 'ARP' : 'ICMP',
          });

          // Check if it exists in devices table
          const existing = await db
            .select({
              id: schema.devices.id,
              hostname: schema.devices.hostname,
              agentInstalled: schema.devices.agentInstalled,
              macAddress: schema.devices.macAddress,
              operatingSystem: schema.devices.operatingSystem,
              osClassification: schema.devices.osClassification,
            })
            .from(schema.devices)
            .where(eq(schema.devices.ipAddress, host.ip))
            .get();

          const osFields = isLocalHost
            ? localTelemetry
            : {
                operatingSystem: classification.os,
              };

          if (!existing && classification.type !== 'SWITCH' && classification.type !== 'ROUTER') {
             // Provisionally add unmanaged device
             await db.insert(schema.devices).values({
               deviceUuid: crypto.randomUUID(),
               hostname: hostname || `Unknown-${host.ip.replace(/\./g, '-')}`,
               ipAddress: host.ip,
               macAddress,
               ...osFields,
               domainStatus: 'UNKNOWN',
               managementStatus: 'DISCOVERED',
               onlineStatus: 'ONLINE',
               approvalStatus: 'PENDING',
               firstSeenAt: new Date(),
               lastSeenAt: new Date(),
             });
          } else if (
            existing &&
            !existing.agentInstalled &&
            (!existing.macAddress || !macAddress || normalizeMacAddress(existing.macAddress) === macAddress)
          ) {
            const shouldUpdateHostname = Boolean(hostname && existing.hostname.startsWith('Unknown-'));
            await db
              .update(schema.devices)
              .set({
                onlineStatus: 'ONLINE',
                lastSeenAt: new Date(),
                ...(macAddress && !existing.macAddress ? { macAddress } : {}),
                ...(shouldUpdateHostname ? { hostname } : {}),
                ...(isLocalHost ? localTelemetry : {}),
              })
              .where(and(eq(schema.devices.id, existing.id), eq(schema.devices.agentInstalled, false)));
          }

          hostsResponded++;
        } catch (scanErr) {
           saveErrors++;
           console.error(`Failed to save scan result for ${host.ip}:`, scanErr);
        }
      }
    }

    await db.update(schema.discoveryRuns).set({
      status: saveErrors ? 'FAILED' : 'COMPLETED',
      completedAt: new Date(),
      hostsChecked, hostsResponded,
      errors: saveErrors ? JSON.stringify([`${saveErrors} result writes failed; review partial results.`]) : null,
    }).where(and(eq(schema.discoveryRuns.id, runId),eq(schema.discoveryRuns.status,'RUNNING')));

    await recordSystemEvent({
      event: saveErrors ? 'DISCOVERY_ERROR' : 'DISCOVERY_COMPLETED',
      metadata: { runId, hostsResponded, subnets: targets },
    });

  } catch (error: unknown) {
    const errorMsg = error instanceof Error ? error.message : 'Unknown discovery error';
    await db.update(schema.discoveryRuns).set({
      status: 'FAILED',
      errors: JSON.stringify([errorMsg]),
      completedAt: new Date(),
    }).where(and(eq(schema.discoveryRuns.id, runId),eq(schema.discoveryRuns.status,'RUNNING')));
  }
}

// Basic classification engine
async function classifyDevice(ip: string): Promise<{
  type: string;
  os?: string;
  snmp: boolean;
}> {
  // Try port 445 (SMB/Windows)
  // Try port 22 (SSH/Linux/Mac/Switches)
  const [isWindows, isSsh] = await Promise.all([
    checkPort(ip, 445),
    checkPort(ip, 22),
  ]);
  // Try port 161 (SNMP) - Normally requires UDP check

  let type = 'UNKNOWN';
  let os = 'Unknown';

  if (isWindows) {
    type = 'WORKSTATION';
    os = 'Windows';
  } else if (isSsh) {
    type = 'SERVER';
    os = 'Linux/Network OS';
  }

  // TODO: Add proper SNMP querying (e.g., using net-snmp node module)
  // to fetch sysDescr and sysName for deep classification of switches/routers

  return {
    type,
    os,
    snmp: false,
  };
}

function checkPort(ip: string, port: number, timeoutMs = 1000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(timeoutMs);

    socket.on('connect', () => {
      socket.destroy();
      resolve(true);
    });

    socket.on('timeout', () => {
      socket.destroy();
      resolve(false);
    });

    socket.on('error', () => {
      resolve(false);
    });

    socket.connect(port, ip);
  });
}

function parseCidrToIps(cidr: string, maxHosts = 254): string[] {
  const [baseIp, prefixStr] = cidr.split('/');
  const prefix = parseInt(prefixStr || '32', 10);
  if (!baseIp || isNaN(prefix) || prefix < 16 || prefix > 32) return [];

  const parts = baseIp.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => isNaN(p) || p < 0 || p > 255)) return [];

  const ipNum = ((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]!;
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  const network = (ipNum & mask) >>> 0;
  const broadcast = (network | ~mask) >>> 0;

  const ips: string[] = [];
  if (prefix >= 31) {
    for (let i = network; i <= broadcast; i++) {
      ips.push(`${(i >>> 24) & 255}.${(i >>> 16) & 255}.${(i >>> 8) & 255}.${i & 255}`);
    }
  } else {
    for (let i = network + 1; i < broadcast && ips.length < maxHosts; i++) {
      ips.push(`${(i >>> 24) & 255}.${(i >>> 16) & 255}.${(i >>> 8) & 255}.${i & 255}`);
    }
  }
  return ips;
}

async function probeHostAlive(ip: string): Promise<boolean> {
  // Test common ports concurrently for fast discovery
  const ports = [445, 135, 80, 22, 443, 3389, 8080];
  const portChecks = ports.map((p) => checkPort(ip, p, 400));
  const results = await Promise.all(portChecks);
  if (results.some(Boolean)) return true;

  // Fallback to ping command (2 probes with longer timeout for Wi-Fi devices)
  try {
    const pingArgs = process.platform === 'win32'
      ? ['-n', '2', '-w', '600', ip]
      : process.platform === 'darwin'
        ? ['-c', '2', '-W', '1000', ip]
        : ['-c', '2', '-W', '1', ip];
    const { stdout } = await execFile('ping', pingArgs, { timeout: 2500, windowsHide: true });
    return isPingReplyAlive(stdout, ip);
  } catch (err: unknown) {
    const stdout = (err as { stdout?: string } | null)?.stdout;
    return stdout ? isPingReplyAlive(stdout, ip) : false;
  }
}

function getLocalNicMap(): Map<string, { mac?: string; hostname: string }> {
  const map = new Map<string, { mac?: string; hostname: string }>();
  const hostname = os.hostname();
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal) {
        map.set(entry.address, {
          mac: normalizeMacAddress(entry.mac),
          hostname,
        });
      }
    }
  }
  return map;
}

function getLocalOsTelemetry() {
  const release = os.release();
  const version = typeof os.version === 'function' ? os.version() : `${os.type()} ${release}`;
  const buildParts = release.split('.');
  const buildNum = buildParts.length >= 3 ? Number(buildParts[2]) : NaN;
  const verLower = version.toLowerCase();

  let osClassification = 'other';
  if (process.platform === 'win32') {
    if (verLower.includes('server')) osClassification = 'windowsserver';
    else if (verLower.includes('windows 11') || (!Number.isNaN(buildNum) && buildNum >= 22000)) {
      osClassification = 'windows11';
    } else if (verLower.includes('windows 10') || verLower.includes('windows')) {
      osClassification = 'windows10';
    }
  }

  let operatingSystemEdition: string | undefined;
  if (verLower.includes('enterprise')) operatingSystemEdition = 'Enterprise';
  else if (verLower.includes('pro')) operatingSystemEdition = 'Pro';
  else if (verLower.includes('home')) operatingSystemEdition = 'Home';
  else if (verLower.includes('standard')) operatingSystemEdition = 'Standard';

  return {
    operatingSystem: version,
    operatingSystemEdition,
    osVersion: release,
    osBuild: !Number.isNaN(buildNum) ? String(buildNum) : undefined,
    osClassification,
    architecture: os.arch(),
    cpu: os.cpus()[0]?.model,
    cpuCores: os.cpus().length,
    totalMemory: os.totalmem(),
  };
}

async function resolveHostname(ip: string, timeoutMs = 350): Promise<string | undefined> {
  try {
    const names = await Promise.race([
      dns.promises.reverse(ip),
      new Promise<string[]>((_, reject) => setTimeout(() => reject(new Error('timeout')), timeoutMs)),
    ]);
    return names[0] || undefined;
  } catch {
    return undefined;
  }
}

async function readNeighborMacAddresses(): Promise<Map<string, string>> {
  const commands = process.platform === 'win32'
    ? [{ file: 'arp', args: ['-a'] }]
    : process.platform === 'linux'
      ? [
          { file: 'ip', args: ['neigh', 'show'] },
          { file: 'arp', args: ['-an'] },
        ]
      : [{ file: 'arp', args: ['-an'] }];

  const neighbors = new Map<string, string>();

  for (const command of commands) {
    try {
      const { stdout } = await execFile(command.file, command.args, {
        timeout: 5000,
        windowsHide: true,
        maxBuffer: 2 * 1024 * 1024,
      });
      for (const [ip, mac] of parseNeighborTable(stdout)) {
        neighbors.set(ip, mac);
      }
    } catch {
      // Some minimal Linux hosts do not ship both iproute2 and net-tools.
    }
  }

  return neighbors;
}

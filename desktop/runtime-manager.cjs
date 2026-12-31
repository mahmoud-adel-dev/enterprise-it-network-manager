'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');

const APP_VERSION = '2.0.0';
const BUILD_NUMBER = '20261205.3';
const RELEASE_DATE = '2026-12-05';

function resolvePaths(isPackaged, userDataPath) {
  const packagedResources = process.resourcesPath || (
    fs.existsSync(path.resolve(__dirname, '..', 'runtime', 'node', 'node.exe'))
      ? path.resolve(__dirname, '..')
      : null
  );
  const resourcesRoot = (isPackaged || packagedResources)
    ? path.join(packagedResources || process.resourcesPath, 'runtime')
    : path.resolve(__dirname, '..', 'build', 'app-runtime');

  const agentRoot = (isPackaged || packagedResources)
    ? path.join(packagedResources || process.resourcesPath, 'agent')
    : path.resolve(__dirname, '..', 'release');

  const nodeExe = path.join(resourcesRoot, 'node', 'node.exe');
  const appDir = path.join(resourcesRoot, 'app');
  const serverJs = path.join(appDir, 'server.js');
  const workerJs = path.join(appDir, 'scripts', 'worker.cjs');
  const migrateJs = path.join(appDir, 'scripts', 'migrate-standalone.cjs');
  const serviceHostExe = path.join(resourcesRoot, 'service', 'EITServiceHost.exe');

  const machineDataDir = path.join(
    process.env.ProgramData || 'C:\\ProgramData',
    'EnterpriseITNetworkManager',
  );
  const desktopUserDir = path.join(
    process.env.LOCALAPPDATA || path.dirname(userDataPath),
    'EnterpriseITNetworkManager',
  );

  return {
    resourcesRoot,
    agentRoot,
    nodeExe,
    appDir,
    serverJs,
    workerJs,
    migrateJs,
    serviceHostExe,
    machineDataDir,
    desktopUserDir,
  };
}

function getDefaultDataDir(paths) {
  const machineCfg = path.join(paths.machineDataDir, 'config', 'runtime.json');
  if (fs.existsSync(machineCfg)) return paths.machineDataDir;
  const pointerFile = path.join(paths.desktopUserDir, 'config', 'pointer.json');
  if (fs.existsSync(pointerFile)) {
    try {
      const ptr = JSON.parse(fs.readFileSync(pointerFile, 'utf8'));
      if (ptr.dataDir && fs.existsSync(ptr.dataDir)) return ptr.dataDir;
    } catch { /* fall through */ }
  }
  const userCfg = path.join(paths.desktopUserDir, 'config', 'runtime.json');
  if (fs.existsSync(userCfg)) return paths.desktopUserDir;
  return null;
}

function ensureDataSubdirs(dataDir) {
  const subdirs = ['database', 'config', 'logs', 'backups', 'packages', 'certificates', 'runtime', 'temp'];
  fs.mkdirSync(dataDir, { recursive: true });
  for (const s of subdirs) {
    fs.mkdirSync(path.join(dataDir, s), { recursive: true });
  }
}

function parseEnvFile(filePath) {
  const out = {};
  if (!fs.existsSync(filePath)) return out;
  for (const raw of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim().replace(/^"|"$/g, '');
  }
  return out;
}

function getLocalIpv4Addresses() {
  const ips = new Set();
  const nets = os.networkInterfaces();
  for (const entries of Object.values(nets)) {
    for (const info of entries || []) {
      if (info && info.family === 'IPv4' && info.address) {
        ips.add(info.address);
      }
    }
  }
  return Array.from(ips);
}

function writeWizardConfiguration(paths, payload) {
  const installMode = payload.installMode === 'SERVER_SERVICE' ? 'SERVER_SERVICE' : 'DESKTOP';
  const rawDataDir = String(payload.dataDir || '').trim();
  const dataDir = rawDataDir
    ? path.resolve(rawDataDir)
    : installMode === 'SERVER_SERVICE'
      ? paths.machineDataDir
      : paths.desktopUserDir;

  const port = Number(payload.port || 3443);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('Select a valid TCP port between 1024 and 65535.');
  }

  const requestedHost = String(payload.hostname || (installMode === 'SERVER_SERVICE' ? '0.0.0.0' : '127.0.0.1')).trim();
  const localIps = getLocalIpv4Addresses();
  const allowedSpecial = new Set(['127.0.0.1', 'localhost', '0.0.0.0', '::', '::1']);
  if (net.isIP(requestedHost) && !allowedSpecial.has(requestedHost) && !localIps.includes(requestedHost)) {
    throw new Error(
      `Cannot bind local server to "${requestedHost}" because it is not assigned to any active network adapter on this PC. ` +
      `Use 127.0.0.1 (this PC only), 0.0.0.0 (all local LAN adapters), or one of this PC's IPs: ${localIps.join(', ')}.`,
    );
  }

  ensureDataSubdirs(dataDir);
  const pointerDir = path.join(paths.desktopUserDir, 'config');
  fs.mkdirSync(pointerDir, { recursive: true });
  fs.writeFileSync(path.join(pointerDir, 'pointer.json'), JSON.stringify({ dataDir }, null, 2));

  // Optional import of existing SQLite DB before initialization
  if (payload.setupMode === 'import' && payload.importSourcePath) {
    const src = path.resolve(String(payload.importSourcePath).trim());
    const dst = path.join(dataDir, 'database', 'endpoint-manager.sqlite');
    if (!fs.existsSync(src)) {
      throw new Error(`Import SQLite file not found: ${src}`);
    }
    if (path.resolve(src).toLowerCase() !== path.resolve(dst).toLowerCase()) {
      fs.copyFileSync(src, dst);
    }
  }

  // Never overwrite existing secrets/keys if upgrading or re-linking an existing directory
  const envPath = path.join(dataDir, 'config', '.env.production');
  const existingEnv = parseEnvFile(envPath);
  const randHex32 = () => crypto.randomBytes(32).toString('hex');

  const envMap = {
    NODE_ENV: 'production',
    PORT: String(port),
    HOSTNAME: requestedHost,
    DATABASE_PATH: path.join(dataDir, 'database', 'endpoint-manager.sqlite'),
    EIT_DATA_DIR: dataDir,
    EIT_INSTALL_MODE: installMode,
    EIT_ORGANIZATION_NAME: String(payload.organizationName || 'Corporate IT Operations').trim(),
    BACKUP_DIR: String(payload.backupDir || path.join(dataDir, 'backups')).trim(),
    AUTH_SECRET: existingEnv.AUTH_SECRET || randHex32(),
    ENCRYPTION_MASTER_KEY: existingEnv.ENCRYPTION_MASTER_KEY || randHex32(),
    SWITCH_CONFIG_KEY: existingEnv.SWITCH_CONFIG_KEY || randHex32(),
    AD_CONFIG_KEY: existingEnv.AD_CONFIG_KEY || randHex32(),
    SNMP_CONFIG_KEY: existingEnv.SNMP_CONFIG_KEY || randHex32(),
    SESSION_EXPIRY_DAYS: existingEnv.SESSION_EXPIRY_DAYS || '1',
    // Strictly disabled on install until administrator explicitly authorizes live operations
    DISCOVERY_ENABLED: payload.approveLocalDiscovery === true ? 'true' : (existingEnv.DISCOVERY_ENABLED || 'false'),
    DISCOVERY_ALLOWED_CIDRS: String(payload.allowedCidrs || existingEnv.DISCOVERY_ALLOWED_CIDRS || '').trim(),
    LAB_ENABLE_SOFTWARE_DEPLOYMENT: existingEnv.LAB_ENABLE_SOFTWARE_DEPLOYMENT || 'false',
    SWITCH_MANAGEMENT_IPS: String(payload.switchIps || existingEnv.SWITCH_MANAGEMENT_IPS || '').trim(),
    SWITCH_RESTCONF_ENABLED: existingEnv.SWITCH_RESTCONF_ENABLED || 'false',
    AD_ENABLED: existingEnv.AD_ENABLED || 'false',
    AD_DOMAIN_FQDN: String(payload.adDomain || existingEnv.AD_DOMAIN_FQDN || '').trim(),
    HTTPS_CERT_FILE: String(payload.httpsCertPath || existingEnv.HTTPS_CERT_FILE || '').trim(),
    HTTPS_KEY_FILE: String(payload.httpsKeyPath || existingEnv.HTTPS_KEY_FILE || '').trim(),
  };

  const envLines = Object.entries(envMap).map(([k, v]) => `${k}=${v}`);
  fs.writeFileSync(envPath, envLines.join('\n') + '\n', { encoding: 'utf8', mode: 0o600 });

  const runtimeConfig = {
    version: APP_VERSION,
    buildNumber: BUILD_NUMBER,
    organizationName: envMap.EIT_ORGANIZATION_NAME,
    installMode,
    dataDir,
    port,
    hostname: envMap.HOSTNAME,
    connectHost: envMap.HOSTNAME === '0.0.0.0' ? '127.0.0.1' : envMap.HOSTNAME,
    language: payload.language === 'ar' ? 'ar' : 'en',
    createdAt: new Date().toISOString(),
  };

  fs.writeFileSync(path.join(dataDir, 'config', 'runtime.json'), JSON.stringify(runtimeConfig, null, 2));
  return runtimeConfig;
}

function verifyResources(paths) {
  const missing = [];
  if (!fs.existsSync(paths.nodeExe)) missing.push(`Bundled Node runtime (${paths.nodeExe})`);
  if (!fs.existsSync(paths.serverJs)) missing.push(`Production Next.js server (${paths.serverJs})`);
  if (!fs.existsSync(paths.workerJs)) missing.push(`Background worker (${paths.workerJs})`);
  if (!fs.existsSync(paths.migrateJs)) missing.push(`Standalone migration runner (${paths.migrateJs})`);
  if (missing.length) {
    throw new Error(`Bundled runtime incomplete:\n- ${missing.join('\n- ')}`);
  }
}

function checkDataDirWritable(dataDir, dbPath) {
  try {
    const tempDir = path.join(dataDir, 'temp');
    fs.mkdirSync(tempDir, { recursive: true });
    const probe = path.join(tempDir, `write-probe-${process.pid}.tmp`);
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    if (dbPath && fs.existsSync(dbPath)) {
      const fd = fs.openSync(dbPath, 'r+');
      fs.closeSync(fd);
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      code: err?.code || 'EACCES',
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

function runBundledNodeSmokeCheck(paths, dataDir, envVars) {
  // Real read/write SQLite check inside temp dir using exact bundled node.exe + better-sqlite3 binary
  const tempDb = path.join(dataDir, 'temp', `smoke-${process.pid}.sqlite`);
  const script = `
    const Database = require('better-sqlite3');
    const bcrypt = require('bcryptjs');
    const db = new Database(${JSON.stringify(tempDb)});
    db.pragma('journal_mode = WAL');
    db.exec('CREATE TABLE IF NOT EXISTS _eit_smoke (id INTEGER PRIMARY KEY, val TEXT);');
    db.prepare('INSERT OR REPLACE INTO _eit_smoke (id, val) VALUES (1, ?)').run('ok');
    const row = db.prepare('SELECT val FROM _eit_smoke WHERE id = 1').get();
    db.close();
    if (!row || row.val !== 'ok') throw new Error('SQLite smoke assertion failed');
    const h = bcrypt.hashSync('smoke', 4);
    if (!bcrypt.compareSync('smoke', h)) throw new Error('bcryptjs verification failed');
    console.log('RUNTIME_SMOKE_OK');
  `;
  const cleanEnv = { ...process.env, ...envVars };
  delete cleanEnv.ELECTRON_RUN_AS_NODE;
  const out = execFileSync(paths.nodeExe, ['-e', script], {
    cwd: paths.appDir,
    env: cleanEnv,
    timeout: 15000,
    encoding: 'utf8',
  });
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(tempDb + suffix); } catch { /* ignore */ }
  }
  if (!out.includes('RUNTIME_SMOKE_OK')) {
    throw new Error(`Native runtime smoke test failed: ${out}`);
  }
}

function runStandaloneMigrations(paths, envVars) {
  const cleanEnv = { ...process.env, ...envVars };
  delete cleanEnv.ELECTRON_RUN_AS_NODE;
  return execFileSync(paths.nodeExe, [paths.migrateJs], {
    cwd: paths.appDir,
    env: cleanEnv,
    timeout: 30000,
    encoding: 'utf8',
  });
}

function checkHealthUrl(urlStr) {
  return new Promise((resolve) => {
    const mod = urlStr.startsWith('https://') ? https : http;
    const req = mod.get(urlStr, { timeout: 1500, rejectUnauthorized: false }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c.toString(); });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(body);
          resolve({ status: res.statusCode, data: parsed });
        } catch {
          resolve({ status: res.statusCode, data: null });
        }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

function checkPortFree(host, port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', (err) => {
      resolve({ ok: false, code: err?.code || 'ERR_UNKNOWN', message: err?.message || 'Socket bind failed' });
    });
    srv.once('listening', () => {
      srv.close(() => resolve({ ok: true }));
    });
    srv.listen(port, host);
  });
}

function spawnManagedProcess(nodeExe, entryPath, cwd, envVars, logFilePath) {
  const cleanEnv = { ...process.env, ...envVars };
  delete cleanEnv.ELECTRON_RUN_AS_NODE;
  fs.mkdirSync(path.dirname(logFilePath), { recursive: true });
  const logFd = fs.openSync(logFilePath, 'a');
  const child = spawn(nodeExe, [entryPath], {
    cwd,
    env: cleanEnv,
    stdio: ['ignore', logFd, logFd],
    windowsHide: true,
  });
  child.on('exit', () => {
    try { fs.closeSync(logFd); } catch { /* ignore */ }
  });
  return child;
}

module.exports = {
  APP_VERSION,
  BUILD_NUMBER,
  RELEASE_DATE,
  resolvePaths,
  getLocalIpv4Addresses,
  getDefaultDataDir,
  ensureDataSubdirs,
  parseEnvFile,
  writeWizardConfiguration,
  verifyResources,
  checkDataDirWritable,
  runBundledNodeSmokeCheck,
  runStandaloneMigrations,
  checkHealthUrl,
  checkPortFree,
  spawnManagedProcess,
};

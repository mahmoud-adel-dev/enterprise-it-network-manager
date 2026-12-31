'use strict';
const fs = require('node:fs');
const path = require('node:path');
const rm = require('./runtime-manager.cjs');

/**
 * Bootstraps persistent Server Mode configuration, generates unique per-machine
 * encryption secrets if none exist, initializes SQLite directories, and runs
 * safe pre-flight database migrations without altering pre-existing secrets/DBs.
 */
function main() {
  const userDataHint = process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'Enterprise IT Network Manager')
    : process.cwd();
  const paths = rm.resolvePaths(false, userDataHint);
  rm.verifyResources(paths);

  const existing = rm.parseEnvFile(path.join(paths.machineDataDir, 'config', '.env.production'));
  const cfg = rm.writeWizardConfiguration(paths, {
    approveLocalDiscovery: process.argv.includes('--approve-local-discovery'),
    installMode: 'SERVER_SERVICE',
    organizationName: existing.EIT_ORGANIZATION_NAME || process.env.EIT_ORGANIZATION_NAME || 'Corporate IT Operations',
    port: Number(existing.PORT || process.env.EIT_SERVER_PORT || 3443),
    hostname: existing.HOSTNAME || process.env.EIT_SERVER_HOSTNAME || '127.0.0.1',
    dataDir: paths.machineDataDir,
    backupDir: existing.BACKUP_DIR,
    language: 'en',
  });

  const envVars = rm.parseEnvFile(path.join(cfg.dataDir, 'config', '.env.production'));
  rm.runBundledNodeSmokeCheck(paths, cfg.dataDir, envVars);
  rm.runStandaloneMigrations(paths, envVars);
  console.log('SERVER_BOOTSTRAP_OK', cfg.dataDir);
}

main();

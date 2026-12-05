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

  const cfg = rm.writeWizardConfiguration(paths, {
    installMode: 'SERVER_SERVICE',
    organizationName: process.env.EIT_ORGANIZATION_NAME || 'Corporate IT Operations',
    port: Number(process.env.EIT_SERVER_PORT || 3443),
    hostname: process.env.EIT_SERVER_HOSTNAME || '0.0.0.0',
    dataDir: paths.machineDataDir,
    language: 'en',
  });

  const envVars = rm.parseEnvFile(path.join(cfg.dataDir, 'config', '.env.production'));
  rm.runBundledNodeSmokeCheck(paths, cfg.dataDir, envVars);
  rm.runStandaloneMigrations(paths, envVars);
  console.log('SERVER_BOOTSTRAP_OK', cfg.dataDir);
}

main();

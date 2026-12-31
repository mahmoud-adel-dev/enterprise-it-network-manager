const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const rm = require('../desktop/runtime-manager.cjs');
test('service config preserves credentials and requires network authorization', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'eit-test-'));
  try {
    const paths = {machineDataDir:path.join(root,'machine'), desktopUserDir:path.join(root,'user')};
    const payload = {installMode:'SERVER_SERVICE',hostname:'127.0.0.1',allowedCidrs:'192.168.1.0/24'};
    const cfg = rm.writeWizardConfiguration(paths,payload);
    const envFile = path.join(cfg.dataDir,'config','.env.production');
    const before = rm.parseEnvFile(envFile);
    assert.equal(before.DISCOVERY_ENABLED,'false');
    rm.writeWizardConfiguration(paths,{...payload,approveLocalDiscovery:true});
    const after = rm.parseEnvFile(envFile);
    assert.equal(after.DISCOVERY_ENABLED,'true');
    assert.equal(after.DISCOVERY_ALLOWED_CIDRS,before.DISCOVERY_ALLOWED_CIDRS);
    assert.equal(after.AUTH_SECRET,before.AUTH_SECRET);
    assert.equal(after.ENCRYPTION_MASTER_KEY,before.ENCRYPTION_MASTER_KEY);
    rm.writeWizardConfiguration(paths,payload);
    assert.equal(rm.parseEnvFile(envFile).DISCOVERY_ENABLED,'true');
    assert.equal(rm.getDefaultDataDir(paths),paths.machineDataDir);
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});

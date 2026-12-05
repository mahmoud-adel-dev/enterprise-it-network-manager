const { test } = require('node:test');
const assert = require('node:assert/strict');
const { assessWindowsCompatibility } = require('../src/lib/windows-compat.ts');
const { buildAdComplianceReport } = require('../src/lib/ad-compliance.ts');

test('assesses Windows 7, Home, Server, and Win 11 Pro correctly', () => {
  const w7 = assessWindowsCompatibility('Windows 7 Professional', 'Professional');
  assert.equal(w7.tier, 'LEGACY_WINDOWS_7');
  assert.equal(w7.agentCompatible, false);
  assert.equal(w7.adJoinCapable, true);

  const home = assessWindowsCompatibility('Windows 11 Home', 'Home');
  assert.equal(home.tier, 'HOME_EDITION_BLOCKED');
  assert.equal(home.adJoinCapable, false);

  const w11 = assessWindowsCompatibility('Windows 11 Pro', 'Pro');
  assert.equal(w11.tier, 'MODERN_ELIGIBLE');
  assert.equal(w11.agentCompatible, true);
  assert.equal(w11.adJoinCapable, true);

  const srv = assessWindowsCompatibility('Windows Server 2016 Standard', 'Standard');
  assert.equal(srv.tier, 'SERVER_INFRA');
});

test('detects duplicate hostnames, workgroup, disabled, and stale AD records', () => {
  const now = Date.now();
  const report = buildAdComplianceReport(
    [
      { id: '1', hostname: 'PC-FIN-01', domainStatus: 'DOMAIN_JOINED', agentInstalled: true, operatingSystem: 'Windows 11 Pro', operatingSystemEdition: 'Pro' },
      { id: '2', hostname: 'pc-fin-01.corp.local', domainStatus: 'WORKGROUP', agentInstalled: true, operatingSystem: 'Windows 7 Professional', operatingSystemEdition: 'Professional' },
    ],
    [
      { id: 'a1', samAccountName: 'PC-FIN-01$', dnsHostname: 'pc-fin-01.corp.local', enabled: false, lastLogon: new Date(now - 120 * 86400_000), correlatedDeviceId: '1' },
    ],
    now,
  );
  assert.deepEqual(report.duplicateHostnames, ['pc-fin-01']);
  assert.equal(report.workgroupCount, 1);
  assert.equal(report.disabledAdCount, 1);
  assert.equal(report.staleAdCount, 1);
  assert.equal(report.legacyWindows7Count, 1);
});

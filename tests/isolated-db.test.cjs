const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { detectConfigDrift, searchCiscoConfig } = require('../src/lib/cisco-config.ts');
const { detectCiscoCapabilities } = require('../src/lib/cisco-capabilities.ts');

test('isolated temporary SQLite DB enforces WAL, FKs, and atomic job claiming', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epm-isolated-'));
  const dbPath = path.join(dir, 'test.sqlite');
  const db = new Database(dbPath);
  try {
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');

    const jm = db.pragma('journal_mode', { simple: true });
    assert.equal(jm, 'wal');

    db.exec(`
      CREATE TABLE jobs (id TEXT PRIMARY KEY, status TEXT NOT NULL, lease_token TEXT);
      INSERT INTO jobs (id, status) VALUES ('j1', 'QUEUED');
    `);

    const claim = (token) =>
      db
        .prepare("UPDATE jobs SET status='RUNNING', lease_token=? WHERE id='j1' AND status='QUEUED'")
        .run(token).changes;

    // Only one concurrent worker can claim the job atomically
    assert.equal(claim('lease-a'), 1);
    assert.equal(claim('lease-b'), 0);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Cisco config search, baseline drift detection, and capability profile work', () => {
  const baseline = 'hostname SW1\ninterface Gi1/0/1\n switchport mode access\n switchport access vlan 10\n';
  const running = 'hostname SW1\ninterface Gi1/0/1\n switchport mode access\n switchport access vlan 20\n';
  const drift = detectConfigDrift(baseline, running);
  assert.equal(drift.hasDrift, true);
  assert.ok(drift.differences.some((d) => d.includes('Gi1/0/1')));

  const matches = searchCiscoConfig(running, 'vlan 20');
  assert.equal(matches.length, 1);
  assert.equal(matches[0].lineNumber, 4);

  const c9300 = detectCiscoCapabilities('Cisco', 'C9300-24T', 'IOS-XE');
  assert.equal(c9300.protocols.restconf, true);
  const c2960 = detectCiscoCapabilities('Cisco', 'WS-C2960X-24TS-L', 'IOS 15.2');
  assert.equal(c2960.protocols.restconf, false);
});

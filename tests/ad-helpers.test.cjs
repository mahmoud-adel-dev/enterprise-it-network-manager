const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  domainToBaseDn,
  baseDnToDomain,
  buildLdapEndpoint,
  extractHostFromEndpoint,
  normalizeAdminBindUsername,
} = require('../src/lib/ad-config-helpers.ts');
const { SlidingWindowRateLimiter } = require('../src/lib/rate-limiter.ts');

test('AD domain helpers derive Base DN, endpoints, and UPNs properly', () => {
  assert.equal(domainToBaseDn('corp.example.com'), 'DC=corp,DC=example,DC=com');
  assert.equal(domainToBaseDn('192.168.1.10'), null);
  assert.equal(baseDnToDomain('DC=corp,DC=local'), 'corp.local');
  assert.equal(buildLdapEndpoint('192.168.1.10', false), 'ldap://192.168.1.10:389');
  assert.equal(buildLdapEndpoint('corp.local', true), 'ldaps://corp.local:636');
  assert.equal(extractHostFromEndpoint('ldaps://192.168.1.10:636'), '192.168.1.10');
  assert.equal(normalizeAdminBindUsername('Administrator', 'corp.local'), 'Administrator@corp.local');
  assert.equal(normalizeAdminBindUsername('CORP\\Admin', 'corp.local'), 'CORP\\Admin');
});

test('SlidingWindowRateLimiter enforces limits and sliding recovery', () => {
  const limiter = new SlidingWindowRateLimiter(10);
  const t0 = 1_000_000;
  assert.equal(limiter.check('ip:1', 2, 1000, t0).allowed, true);
  assert.equal(limiter.check('ip:1', 2, 1000, t0 + 100).allowed, true);
  const blocked = limiter.check('ip:1', 2, 1000, t0 + 200);
  assert.equal(blocked.allowed, false);
  assert.equal(limiter.check('ip:1', 2, 1000, t0 + 1100).allowed, true);
});

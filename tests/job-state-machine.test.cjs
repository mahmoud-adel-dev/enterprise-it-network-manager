const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  canTransitionJobState,
  isTerminalJobState,
  computeBackoffMs,
  evaluateLeaseExpiration,
} = require('../src/lib/job-state-machine.ts');

test('allows valid job transitions and blocks invalid ones', () => {
  assert.equal(canTransitionJobState('QUEUED', 'RUNNING'), true);
  assert.equal(canTransitionJobState('RUNNING', 'AWAITING_VERIFICATION'), true);
  assert.equal(canTransitionJobState('AWAITING_VERIFICATION', 'SUCCESS'), true);
  assert.equal(canTransitionJobState('SUCCESS', 'RUNNING'), false);
  assert.equal(canTransitionJobState('CANCELLED', 'QUEUED'), false);
  assert.equal(canTransitionJobState('DEAD_LETTER', 'QUEUED'), false);
  assert.equal(isTerminalJobState('SUCCESS'), true);
  assert.equal(isTerminalJobState('DEAD_LETTER'), true);
  assert.equal(isTerminalJobState('RUNNING'), false);
});

test('computes bounded exponential backoff', () => {
  assert.equal(computeBackoffMs(1, 5000, 60000), 5000);
  assert.equal(computeBackoffMs(2, 5000, 60000), 10000);
  assert.equal(computeBackoffMs(3, 5000, 60000), 20000);
  assert.equal(computeBackoffMs(10, 5000, 60000), 60000);
});

test('evaluates lease expiration into EXPIRED vs DEAD_LETTER without marking SUCCESS', () => {
  const now = 1_700_000_000_000;
  const expired = evaluateLeaseExpiration({
    status: 'RUNNING',
    attempts: 1,
    maxAttempts: 3,
    leaseExpiresAt: new Date(now - 1000),
    now,
  });
  assert.equal(expired.expired, true);
  assert.equal(expired.nextStatus, 'EXPIRED');

  const dead = evaluateLeaseExpiration({
    status: 'RUNNING',
    attempts: 3,
    maxAttempts: 3,
    leaseExpiresAt: new Date(now - 1000),
    now,
  });
  assert.equal(dead.expired, true);
  assert.equal(dead.nextStatus, 'DEAD_LETTER');
});

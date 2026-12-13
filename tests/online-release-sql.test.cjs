'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkCandidate } = require('../scripts/check-online-release-sql.cjs');
const inventory = require('../docs/backend/ONLINE_RELEASE_SQL.json');

test('SQL candidate is pinned, review-only and ordered like disposable CI', () => {
  assert.deepEqual(checkCandidate(inventory), {
    pending: 4, disposableReview: 33, separateQuotaReview: 1, deploymentAuthorized: false, canRestore: false,
  });
});

test('SQL inventory rejects missing, reordered, substituted or stale dependencies', () => {
  for (const change of [
    plan => plan.pending.pop(),
    plan => plan.disposableReview.reverse(),
    plan => { plan.disposableReview[1] = plan.disposableReview[0]; },
    plan => { plan.pending[0].sha256 = '0'.repeat(64); },
    plan => { plan.separateQuotaReview.path = '../unexpected.sql'; },
    plan => { plan.disposableReview.push(plan.separateQuotaReview); },
  ]) {
    const plan = structuredClone(inventory);
    change(plan);
    assert.throws(() => checkCandidate(plan), /Expected |SHA-256|inventory|migration count/);
  }
});

test('SQL inventory cannot authorize deployment or restoration', () => {
  for (const key of ['deploymentAuthorized', 'canRestore']) {
    assert.throws(() => checkCandidate({ ...inventory, [key]: true }), /review-only/);
  }
});

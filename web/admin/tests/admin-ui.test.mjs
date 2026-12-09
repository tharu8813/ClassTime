import assert from 'node:assert/strict';
import test from 'node:test';
import { formatBytes, featureFlagAction } from '../assets/admin.mjs';
import { runChecks } from '../scripts/check.mjs';

test('web/admin static security & CSP checks pass', () => {
  const problems = runChecks();
  assert.deepEqual(problems, []);
});

test('formatBytes formats B, KB, MB, GB cleanly', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2500), '2.5 KB');
  assert.equal(formatBytes(5_000_000), '5.00 MB');
  assert.equal(formatBytes(8_500_000_000), '8.50 GB');
});


test('private operations flags are locked, but emergency stop remains available', () => {
  for (const code of ['payment_checkout', 'free_launch_mode']) {
    for (const enabled of [true, false]) assert.equal(featureFlagAction({ code, enabled }).disabled, true);
  }
  for (const code of ['email_dispatch', 'automatic_storage_cleanup']) {
    assert.equal(featureFlagAction({ code, enabled: false }).disabled, true);
    assert.deepEqual(featureFlagAction({ code, enabled: true }), { disabled: false, label: '끄기' });
  }
  assert.deepEqual(featureFlagAction({ code: 'maintenance_mode', enabled: false }), { disabled: false, label: '켜기' });
});

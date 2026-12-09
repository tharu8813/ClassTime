import assert from 'node:assert/strict';
import test from 'node:test';
import { formatBytes } from '../assets/admin.mjs';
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

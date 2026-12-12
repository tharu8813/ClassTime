'use strict';
// Offline evidence completeness only. Never grants approval or calls a provider.
const fs = require('node:fs');

const GATES = Object.freeze([
  'review_ci', 'migration_rehearsal', 'r2_writer_inventory',
  'r2_bucket_policy', 'auth_namespace_decision', 'legacy_owner_authorization',
  'mail_dispatch_budget', 'data_preservation_plan', 'rollback_plan',
  'release_review',
]);
const sha = /^[a-f0-9]{40}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const nil = '00000000-0000-0000-0000-000000000000';
const reference = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const exact = (obj, keys) => !!obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length && keys.every(key => Object.hasOwn(obj, key));
const timestamp = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value ? time : NaN;
};
function checkEvidence(input, expected, now = Date.now()) {
  const blocked = new Set();
  if (!Number.isFinite(now)) throw new TypeError('Invalid clock');
  const bindingOk = exact(expected, ['commit','environmentId']) &&
    typeof expected.commit === 'string' && sha.test(expected.commit) &&
    typeof expected.environmentId === 'string' && uuid.test(expected.environmentId) && expected.environmentId !== nil;
  if (!bindingOk) blocked.add('invalid_expected_identity');
  if (!exact(input, ['format','commit','environmentId','gates']) ||
      input.format !== 'classtime.promotion-evidence.v1' || !Array.isArray(input.gates)) {
    blocked.add('invalid_evidence');
    return result(blocked);
  }
  if (!bindingOk || input.commit !== expected.commit || input.environmentId !== expected.environmentId)
    blocked.add('identity_mismatch');
  const seen = new Set();
  for (const row of input.gates) {
    if (!exact(row, ['id','state','reference','checkedAt','expiresAt']) || !GATES.includes(row.id)) {
      blocked.add('invalid_gate');
      continue;
    }
    if (seen.has(row.id)) blocked.add('duplicate:' + row.id);
    seen.add(row.id);
    if (row.state !== 'verified') blocked.add('unverified:' + row.id);
    if (typeof row.reference !== 'string' || !reference.test(row.reference))
      blocked.add('missing_reference:' + row.id);
    const checked = timestamp(row.checkedAt), expires = timestamp(row.expiresAt);
    if (!Number.isFinite(checked) || !Number.isFinite(expires) ||
        checked > now || expires <= now || expires <= checked)
      blocked.add('invalid_or_expired:' + row.id);
  }
  for (const id of GATES) if (!seen.has(id)) blocked.add('missing:' + id);
  return result(blocked);
}
function result(blocked) {
  return { status: blocked.size ? 'incomplete' : 'evidence_complete',
    blockers: [...blocked].sort(), deploymentAuthorized: false, canRestore: false };
}
if (require.main === module) {
  try {
    const [file, commit, environmentId, ...extra] = process.argv.slice(2);
    if (!file || !commit || !environmentId || extra.length) throw new Error('usage');
    const raw = fs.readFileSync(file);
    if (raw.length > 64 * 1024) throw new Error('size');
    const report = checkEvidence(JSON.parse(raw.toString('utf8')), {commit, environmentId});
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.status === 'evidence_complete' ? 0 : 1;
  } catch {
    // Never echo file contents, paths, parse exceptions or arbitrary input.
    console.error('Invalid evidence input. Usage: node scripts/check-step16-evidence.cjs <local-json> <expected-commit> <expected-environment-uuid>');
    process.exitCode = 2;
  }
}
module.exports = { GATES, checkEvidence };

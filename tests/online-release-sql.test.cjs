'use strict';
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { checkCandidate } = require('../scripts/check-online-release-sql.cjs');
const inventory = require('../docs/backend/ONLINE_RELEASE_SQL.json');

test('SQL candidate is pinned, review-only and ordered like disposable CI', () => {
  assert.deepEqual(checkCandidate(inventory), {
    pending: 4, disposableReview: 33, separateQuotaReview: 1, separateCollectorReview: 1, separatePromotionReview: 1, deploymentAuthorized: false, canRestore: false,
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

test('SQL inventory rejects quota replay without the exact rollback boundary', () => {
  const workflow = '.github/workflows/cloud-database-replay.yml';
  const root = path.resolve(__dirname, '..');
  const original = fs.readFileSync(path.join(root, workflow), 'utf8');
  const savepoint = "printf 'SAVEPOINT quota_retry_guard;\\n'";
  const rollback = "printf 'ROLLBACK TO SAVEPOINT quota_retry_guard;\\n'";
  const candidate = 'cat supabase/review/shared_email_quota_retry_guard.sql';
  for (const change of [
    text => text.replace(rollback, "printf 'RELEASE SAVEPOINT quota_retry_guard;\\n'"),
    text => text.replace(savepoint, '# missing savepoint'),
    text => text.replace(candidate, '# missing candidate'),
    text => text.replace('cat supabase/review/shared_email_usage_collector.sql', '# missing collector'),
    text => text.replace(candidate, candidate + '\n            ' + candidate),
    text => text.replace(rollback, '# rollback removed'),
  ]) {
    const changed = change(original);
    assert.notEqual(changed, original, 'mutation must change the workflow');
    const read = file => file === workflow
      ? Buffer.from(changed)
      : fs.readFileSync(path.join(root, file));
    assert.throws(() => checkCandidate(inventory, read), /Quota candidate rollback-only workflow order/);
  }
});

test('full-stack promotion overlay cannot be included in baseline commit pass', () => {
  const workflow = '.github/workflows/worker-db-integration.yml';
  const root = path.resolve(__dirname, '..');
  const original = fs.readFileSync(path.join(root, workflow), 'utf8');
  const gate = 'cat supabase/review/promotion-candidates/20261212000000_classtime_multi_teacher_promotion_gate.sql';
  for (const change of [
    text => text.replace('if [[ "$1" = ROLLBACK ]]; then', 'if [[ "$1" = COMMIT ]]; then'),
    text => text.replace(gate, '# missing promotion gate'),
    text => text.replace(gate, gate + '\n              ' + gate),
    text => text.replace('cat supabase/review/promotion-candidates/online_stack_disabled_regression.sql', '# missing regression'),
  ]) {
    const changed = change(original);
    assert.notEqual(changed, original);
    assert.throws(() => checkCandidate(inventory, file => file === workflow
      ? Buffer.from(changed) : fs.readFileSync(path.join(root,file))), /Full-stack promotion rollback boundary/);
  }
  const plan=structuredClone(inventory);
  plan.separatePromotionReview.sha256='0'.repeat(64);
  assert.throws(()=>checkCandidate(plan),/SHA-256/);
});

test('connected disposable lifecycle requires the full pinned versioned candidate after rollback', () => {
  const workflow='.github/workflows/worker-db-integration.yml';
  const root=path.resolve(__dirname,'..');
  const original=fs.readFileSync(path.join(root,workflow),'utf8');
  const full='node scripts/build-online-migration-review.cjs --versioned-review | review_db';
  for(const change of [
    text=>text.replace(full,'apply_review COMMIT | review_db'),
    text=>text.replace(full,full+'\n          '+full),
    text=>text.replace('apply_review ROLLBACK | review_db','# skipped rollback'),
  ]){
    const mutated=change(original);
    assert.notEqual(mutated,original);
    assert.throws(()=>checkCandidate(inventory,file=>file===workflow?Buffer.from(mutated):fs.readFileSync(path.join(root,file))),/Connected full-schema review boundary/);
  }
});

test('restored backup promotion requires quota and collector after legacy proof and before rollback, for LF and CRLF',()=>{
  const file='scripts/classtime-db-recovery-rehearsal.sh';
  const root=path.resolve(__dirname,'..');
  const original=fs.readFileSync(path.join(root,file),'utf8').replace(/\r\n/g,'\n');
  const quota='cat supabase/review/shared_email_quota_retry_guard.sql';
  const collector='cat supabase/review/shared_email_usage_collector.sql';
  const gate='cat supabase/review/promotion-candidates/20261212000000_classtime_multi_teacher_promotion_gate.sql';
  const regression='cat supabase/review/promotion-candidates/promotion_gate_regression.sql';
  const changes=[
    text=>text.replace(quota,'# missing quota'),
    text=>text.replace(collector,'# missing collector'),
    text=>text.replace(quota+'\n  '+collector,collector+'\n  '+quota),
    text=>text.replace(gate,gate+'\n  '+gate),
    text=>text.replace(regression+"\n  printf 'ROLLBACK;\\n'",regression+"\n  printf 'COMMIT;\\n'"),
  ];
  for(const eol of ['\n','\r\n']){
    const readWithRecovery=source=>p=>p===file
      ?Buffer.from(source.replace(/\n/g,eol))
      :fs.readFileSync(path.join(root,p));
    assert.equal(checkCandidate(inventory,readWithRecovery(original)).deploymentAuthorized,false);
    for(const change of changes){
      const mutated=change(original);
      assert.notEqual(mutated,original,'mutation must alter normalized recovery source');
      assert.throws(()=>checkCandidate(inventory,readWithRecovery(mutated)),/Restored backup promotion dependency order/);
    }
  }
});

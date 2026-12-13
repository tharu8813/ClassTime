'use strict';

// Read-only inventory. This module neither assembles nor executes SQL.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '..');
const readLocal = file => fs.readFileSync(path.join(root, file));
const inventory = 'docs/backend/ONLINE_RELEASE_SQL.json';

function checkCandidate(candidate, read = readLocal) {
  if (candidate.format !== 1 || candidate.deploymentAuthorized !== false || candidate.canRestore !== false) {
    throw new Error('Invalid review-only status');
  }
  function verify(pin, expectedPath, normalize = true) {
    if (pin?.path !== expectedPath) throw new Error('Expected ' + expectedPath);
    const bytes = read(expectedPath);
    const data = normalize ? bytes.toString('utf8').replace(/\r\n/g, '\n') : bytes;
    if (createHash('sha256').update(data).digest('hex') !== pin.sha256) {
      throw new Error('SHA-256 mismatch for ' + expectedPath);
    }
    return data;
  }
  const archive = JSON.parse(verify(candidate.archive, 'supabase/migration-manifest.json'));
  if (archive.pending_migrations.length !== 4 || candidate.pending.length !== 4) throw new Error('Pending migration count changed');
  archive.pending_migrations.forEach((migration, index) => {
    if (!/^supabase\/migrations\/\d{14}_[a-z0-9_]+\.sql$/.test(migration.path)) throw new Error('Invalid migration path');
    const bytes = verify(candidate.pending[index], migration.path, false);
    if (bytes.length !== migration.bytes || createHash('md5').update(bytes).digest('hex') !== migration.md5) {
      throw new Error('Pending migration differs from archive');
    }
  });
  const workflow = read('.github/workflows/worker-db-integration.yml').toString('utf8');
  const loop = workflow.match(/cat supabase\/review\/student_progress_history_conflict_fix\.sql\s+for name in ([a-z0-9_ ]+); do\s+cat "supabase\/review\/\$name\.sql"\s+done/);
  if (!loop) throw new Error('Review workflow order unavailable');
  const names = ['student_progress_history_conflict_fix', ...loop[1].split(' ')];
  if (names.length !== 33 || new Set(names).size !== names.length || candidate.disposableReview.length !== names.length) {
    throw new Error('Unexpected review inventory');
  }
  names.forEach((name, i) => verify(candidate.disposableReview[i], 'supabase/review/' + name + '.sql'));
  verify(candidate.separateQuotaReview, 'supabase/review/shared_email_quota_retry_guard.sql');
  verify(candidate.separateCollectorReview, 'supabase/review/shared_email_usage_collector.sql');
  if (names.includes('shared_email_usage_collector')) throw new Error('Collector mixed into disposable review inventory');
  verify(candidate.separatePromotionReview, 'supabase/review/promotion-candidates/20261212000000_classtime_multi_teacher_promotion_gate.sql');
  // Full-stack overlay remains rollback-only here; the connected lifecycle
  // commits the same pinned versioned candidate on the disposable reset.
  const integrationLines = workflow.split(/\r?\n/).map(line => line.trim());
  const promotionBlock = ["if [[ \"$1\" = ROLLBACK ]]; then","cat supabase/review/shared_email_quota_retry_guard.sql","cat supabase/review/shared_email_usage_collector.sql","cat supabase/review/promotion-candidates/20261212000000_classtime_multi_teacher_promotion_gate.sql","cat supabase/review/promotion-candidates/online_stack_disabled_regression.sql","fi","printf '%s;\\n' \"$1\""];
  if (!integrationLines.join('\n').includes(promotionBlock.join('\n')) ||
      promotionBlock.slice(1,5).some(line => integrationLines.filter(item => item === line).length !== 1)) {
    throw new Error('Full-stack promotion rollback boundary changed');
  }
  const rollbackCheck = [
    'apply_review ROLLBACK | review_db',
    'test -n "$before" && test "$before" = "$(fingerprint)" || exit 1',
    'node scripts/build-online-migration-review.cjs --versioned-review | review_db',
  ];
  if (!integrationLines.join('\n').includes(rollbackCheck.join('\n')) ||
      rollbackCheck.some(line => integrationLines.filter(item => item === line).length !== 1) ||
      integrationLines.includes('apply_review COMMIT | review_db')) {
    throw new Error('Connected full-schema review boundary changed');
  }
  // Also verify the separately tested quota candidate stays inside its
  // rollback-only boundary. A matching file digest alone cannot prove this.
  const quotaName = 'shared_email_quota_retry_guard';
  if (names.includes(quotaName)) throw new Error('Quota candidate mixed into disposable review inventory');
  const replay = read('.github/workflows/cloud-database-replay.yml').toString('utf8').replace(/\r\n/g, '\n');
  const expectedQuotaBlock = [
    "cat supabase/review/shared_email_budget.sql",
    "cat supabase/review/shared_email_outbox_lifecycle.sql",
    "cat supabase/review/shared_email_budget_regression.sql",
    "printf 'SAVEPOINT quota_retry_guard;\\n'",
    "cat supabase/review/shared_email_quota_retry_guard.sql",
    "cat supabase/review/shared_email_quota_retry_guard_regression.sql",
    "cat supabase/review/shared_email_usage_collector.sql",
    "cat supabase/review/shared_email_usage_collector_regression.sql",
    "printf 'ROLLBACK TO SAVEPOINT quota_retry_guard;\\n'",
    "cat supabase/review/shared_email_outbox_recovery.sql",
  ].join('\n');
  const lines = replay.split('\n').map(line => line.trim());
  if (!lines.join('\n').includes(expectedQuotaBlock)
      || lines.filter(line => line === expectedQuotaBlock.split('\n')[4]).length !== 1
      || lines.filter(line => line === expectedQuotaBlock.split('\n')[5]).length !== 1
      || lines.filter(line => line === expectedQuotaBlock.split('\n')[6]).length !== 1
      || lines.filter(line => line === expectedQuotaBlock.split('\n')[7]).length !== 1) {
    throw new Error('Quota candidate rollback-only workflow order changed');
  }

  // The restored populated backup rehearsal must test the same gate
  // dependencies, not the obsolete pre-quota subset.
  const recovery = read('scripts/classtime-db-recovery-rehearsal.sh').toString('utf8')
    .split(/\r?\n/).map(line=>line.trim()).filter(line=>!line.startsWith('#'));
  const recoveryBlock = [
    'cat supabase/review/multi_teacher_legacy_owner_bootstrap_regression.sql',
    'cat supabase/review/shared_email_quota_retry_guard.sql',
    'cat supabase/review/shared_email_usage_collector.sql',
    'cat supabase/review/promotion-candidates/20261212000000_classtime_multi_teacher_promotion_gate.sql',
    'cat supabase/review/promotion-candidates/promotion_gate_regression.sql',
    "printf 'ROLLBACK;\\n'",
  ];
  if (!recovery.join('\n').includes(recoveryBlock.join('\n')) ||
      recoveryBlock.slice(0,-1).some(line=>recovery.filter(item=>item===line).length!==1)) {
    throw new Error('Restored backup promotion dependency order changed');
  }

  return { pending: 4, disposableReview: names.length, separateQuotaReview: 1, separateCollectorReview: 1, separatePromotionReview: 1, deploymentAuthorized: false, canRestore: false };
}

module.exports = { checkCandidate };
if (require.main === module) console.log(checkCandidate(JSON.parse(readLocal(inventory))));

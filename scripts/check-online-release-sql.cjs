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
  return { pending: 4, disposableReview: names.length, separateQuotaReview: 1, deploymentAuthorized: false, canRestore: false };
}

module.exports = { checkCandidate };
if (require.main === module) console.log(checkCandidate(JSON.parse(readLocal(inventory))));

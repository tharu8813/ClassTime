'use strict';
// Write freeze evidence for a new backup (docs/backend/BACKUP_WRITE_FREEZE.md).
// Pure assessment of records the operator collects. It never connects anywhere and never
// enables a freeze; enabling one is a separately approved deployment and database change.

const { FREEZE_STEPS } = require('./backup-verification-status.cjs');

// Read-only SQL run at freeze start and after the backup. Counters cover every schema a client,
// the Worker, Auth or an operator can write. Statistics are cumulative, so any delta is a write.
const SNAPSHOT_SQL = `select json_build_object(
  'at', clock_timestamp(),
  'xmax', pg_snapshot_xmax(pg_current_snapshot())::text,
  'tuples', (select json_object_agg(schemaname, n) from (
     select schemaname, sum(n_tup_ins + n_tup_upd + n_tup_del)::text n from pg_stat_all_tables
     where schemaname in ('public','private','api','auth','storage','vault','supabase_migrations')
     group by schemaname) s),
  'writers', (select count(*) from pg_stat_activity where datname = current_database()
     and pid <> pg_backend_pid() and backend_xid is not null),
  'readOnlyRoles', (select json_object_agg(r.rolname, coalesce(
     (select bool_or(c = 'default_transaction_read_only=on') from pg_db_role_setting s, unnest(s.setconfig) c
      where s.setrole = r.oid), false))
     from pg_roles r where r.rolname in ('authenticator','service_role','supabase_auth_admin','postgres'))
)`;

// R2 analytics (read-only GraphQL). Any non-read action in the window is a write.
const R2_QUERY = `query($a:String!,$s:Time!,$e:Time!,$b:String!){viewer{accounts(filter:{accountTag:$a}){
  r2OperationsAdaptiveGroups(limit:100,filter:{datetime_geq:$s,datetime_leq:$e,bucketName:$b}){
    sum{requests} dimensions{actionType}}}}}`;
const R2_READS = new Set(['ListObjects', 'HeadObject', 'GetObject', 'ListMultipartUploads', 'ListParts',
  'HeadBucket', 'GetBucketCors', 'GetBucketLifecycleConfiguration', 'GetBucketSippyConfiguration',
  'GetBucketEncryption', 'GetBucketLocation', 'ListBuckets']);

const ROLES = ['authenticator', 'service_role', 'supabase_auth_admin', 'postgres'];

function sameTuples(a, b) {
  const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
  return keys.size > 0 && [...keys].every(k => a[k] !== undefined && a[k] === b[k]);
}

/**
 * records = {
 *   approval: { approvedBy, approvedAt, scope: 'write-freeze' },   // user's explicit approval
 *   worker: { versionId, writeFreezeVar: 'true', probeStatus: 503 }, // POST probe against frozen deployment
 *   cron: { skippedRuns, lastRunBeforeFreeze, nextRunAfterRelease }, // automation_runs gap
 *   before, after: SNAPSHOT_SQL results,
 *   r2Operations: [{ actionType, requests }] for [freezeStart, backupEnd],
 *   listing: { before: n, after: n, identical: true },
 *   drain: { waitedSeconds, maxRequestSeconds },
 *   released: { workerVersionId, roleSettingsCleared: true, probeStatus: 2xx|4xx not 503 },
 * }
 */
function assessFreeze(records = {}) {
  const { approval, worker, cron, before, after, r2Operations, listing, drain, released } = records;
  const out = {
    approval: Boolean(approval && approval.scope === 'write-freeze' && approval.approvedBy && approval.approvedAt),
    workerFrozen: Boolean(worker && worker.versionId && worker.writeFreezeVar === 'true' && worker.probeStatus === 503),
    cronSkipped: Boolean(cron && Number.isInteger(cron.skippedRuns) && cron.skippedRuns >= 1),
    databaseWritesBlocked: Boolean(before && after && ROLES.every(r => before.readOnlyRoles?.[r] === true &&
      after.readOnlyRoles?.[r] === true)),
    inflightDrained: Boolean(drain && before && before.writers === 0 &&
      drain.waitedSeconds >= Math.max(300, drain.maxRequestSeconds || 0)),
    dbWriteCountersStable: Boolean(before && after && sameTuples(before.tuples, after.tuples) &&
      after.writers === 0),
    r2WriteOpsZero: Array.isArray(r2Operations) && r2Operations.length > 0 &&
      r2Operations.every(o => R2_READS.has(o.actionType) || o.requests === 0),
    listingStable: Boolean(listing && listing.identical === true && listing.before === listing.after),
    released: Boolean(released && released.roleSettingsCleared === true && released.workerVersionId &&
      released.probeStatus !== 503),
  };
  for (const step of FREEZE_STEPS) if (!(step in out)) throw Error('Missing freeze step ' + step);
  return out;
}

const PLAN = [
  ['1', 'Approval and safety checks', 'User approval for the window; confirm no release, migration or other agent run is in progress; record start time.'],
  ['2', 'Block every write path', 'Deploy the same Worker version with WRITE_FREEZE=true (API writes, webhooks and Cron refuse); set default_transaction_read_only=on for authenticator, service_role, supabase_auth_admin and postgres; terminate their idle sessions so new settings apply.'],
  ['3', 'Drain in-flight work', 'Wait at least 5 minutes and one Cron interval; confirm no backend holds a transaction id and a POST probe returns 503 write_freeze.'],
  ['4', 'Back up DB and R2', 'pg_dump custom format plus roles without passwords; rclone copy with before/after listings; never delete, sync or overwrite the source.'],
  ['5', 'Verify before/after', 'Re-run SNAPSHOT_SQL; tuple counters and writer count unchanged; R2 analytics shows only read actions in the window; listings identical.'],
  ['6', 'SHA-256 manifest', 'Hash every file; seal the manifest hash outside the backup volume.'],
  ['7', 'Preserve evidence', 'Store records JSON (aggregates only) next to the backup on the encrypted volume; never in Git or CI.'],
  ['8', 'Safe abort', 'On any failure: stop the copy, keep the partial backup marked FAILED, release the freeze (step 9), report the stage.'],
  ['9', 'Restore service', 'Reset role settings, deploy with WRITE_FREEZE unset, probe a write, confirm Cron runs again.'],
  ['10', 'Independent restore', 'Run the offline VM verifier and the status evaluator on the new backup.'],
];

if (require.main === module) {
  try {
    const [cmd, file] = process.argv.slice(2);
    if (cmd === 'plan' && !file) {
      for (const [n, title, detail] of PLAN) console.log(`${n}. ${title}: ${detail}`);
    } else if (cmd === 'sql' && !file) {
      console.log(SNAPSHOT_SQL);
    } else if (cmd === 'assess' && file) {
      const record = assessFreeze(JSON.parse(require('node:fs').readFileSync(file, 'utf8')));
      console.log(JSON.stringify(record, null, 2));
      process.exitCode = Object.values(record).every(Boolean) ? 0 : 2;
    } else {
      throw Error('Usage: node scripts/backup-write-freeze.cjs plan | sql | assess <records.json>');
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { assessFreeze, SNAPSHOT_SQL, R2_QUERY, PLAN };

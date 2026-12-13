'use strict';
// Write freeze evidence for a new backup (docs/backend/BACKUP_WRITE_FREEZE.md).
// Pure assessment of records the operator collects. It never connects anywhere and never
// enables a freeze; enabling one is a separately approved deployment and database change.

const FREEZE_STEPS = ['approval', 'workerFrozen', 'cronSkipped', 'databaseWritesBlocked', 'inflightDrained',
  'dbWriteCountersStable', 'r2WriteOpsZero', 'listingStable', 'released'];

// Read-only SQL run at freeze start and after the backup. Counters cover every schema a client,
// the Worker, Auth or an operator can write. Statistics are cumulative, so any delta is a write.
const SNAPSHOT_SQL = `select json_build_object(
  'at', clock_timestamp(),
  'databaseReadOnly', current_setting('transaction_read_only') = 'on' and exists (
    select 1 from pg_db_role_setting where setrole=0 and setdatabase=(select oid from pg_database where datname=current_database())
    and 'default_transaction_read_only=on'=any(setconfig)),
  'postgrestGuard', to_regprocedure('public.classtime_write_freeze_guard()') is not null and exists (
    select 1 from pg_db_role_setting where setrole='authenticator'::regrole
    and 'pgrst.db_pre_request=public.classtime_write_freeze_guard'=any(setconfig)),
  'xmax', pg_snapshot_xmax(pg_current_snapshot())::text,
  'tuples', (select json_object_agg(schema_name, n) from (
     select ns.nspname as schema_name,
       case when count(st.relid) = 0 then '0'
         when count(st.relid) = count(st.n_tup_ins + st.n_tup_upd + st.n_tup_del)
         then sum(st.n_tup_ins + st.n_tup_upd + st.n_tup_del)::text
         else null end as n
     from pg_namespace ns
     left join pg_stat_all_tables st on st.schemaname = ns.nspname
     where ns.nspname in ('public','private','api','auth','storage','vault','supabase_migrations')
     group by ns.nspname) s),
  'writers', (select count(*) from pg_stat_activity where datname = current_database()
     and pid <> pg_backend_pid() and backend_xid is not null),
  'readOnlyRoles', (select json_object_agg(r.rolname, coalesce(
     (select bool_or(c = 'default_transaction_read_only=on') from pg_db_role_setting s, unnest(s.setconfig) c
      where s.setrole = r.oid and s.setdatabase in (0,(select oid from pg_database where datname=current_database()))), false))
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
function assessLegacy(records = {}) {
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

// Only unversioned historical records use v1. V2 consumes raw observations, never status labels.
const count = n => Number.isSafeInteger(n) && n >= 0;
const filled = v => typeof v === 'string' && v.trim().length > 0;
const time = v => filled(v) && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(v) ? Date.parse(v) : NaN;
const schemas = ['public', 'private', 'api', 'auth', 'storage', 'vault', 'supabase_migrations'];
const paths = ['signup','login','refresh','accountUpdate','postgrestUser','postgrestService',
  'direct','pooler','explicitReadWrite','poolerReadWrite'];

function assessFreeze(r = {}) {
  if (r.criteriaVersion === undefined) return assessLegacy(r);
  if (r.criteriaVersion !== 2) throw Error('Unsupported freeze criteria version');
  const { worker:w, cron:c, before:b, after:a, drain:d, released:u, approval:p, db } = r;
  const start = time(w?.frozenAt), end = time(u?.at);
  const windowOK = typeof r.backupId === 'string' && /^CT-[0-9]{8}T[0-9]{9}Z$/.test(r.backupId) && start < time(b?.at) && time(b?.at) < time(a?.at) && time(a?.at) < end;
  const covers = o => windowOK && time(o?.from) <= start && time(o?.to) >= end && o.complete === true;
  const status = ok => ok ? 'PASS' : 'FAIL';
  const cronEvidence = covers(c) && c.versionId === w.versionId && c.executedRuns === 0 &&
    c.configurationUnchanged === true && filled(c.executionLogRef);
  let cron = 'FAIL';
  if (cronEvidence && c.registered === 0 && c.scheduledHandler === false && c.skippedRuns === 0 &&
      c.dueRuns === 0) cron = 'N/A';
  if (cronEvidence && count(c.registered) && c.registered > 0 && c.scheduledHandler === true &&
      count(c.dueRuns) && c.dueRuns > 0 && c.skippedRuns === c.dueRuns && filled(c.skipLogRef)) cron = 'PASS';

  const snapshots = [b,a];
  const managed = r.environment === 'supabase-hosted';
  const modeOK = managed ? db?.managedRolesUnchanged === true && filled(db?.managedServicesReviewRef)
    : r.environment === 'self-hosted' && snapshots.every(s => ROLES.every(role => s?.readOnlyRoles?.[role] === true));
  const probes = paths.every(name => {
    const x = db?.probes?.[name];
    if (!filled(x?.evidenceRef) || x.before !== 'allowed' || x.during !== 'blocked' ||
        x.after !== 'allowed' || x.mutations !== 0 || !(start <= time(x.at) && time(x.at) <= time(b?.at))) return false;
    if (name.startsWith('postgrest')) return x.http === 405 && x.sqlState === '25006';
    if (['direct','pooler','explicitReadWrite','poolerReadWrite'].includes(name))
      return ['25006','42501','network-denied'].includes(x.reason);
    return x.reason === 'read-only' && x.sqlState === '25006';
  });
  const counters = snapshots.every(s => schemas.every(k => typeof s?.tuples?.[k] === 'string' && /^\d+$/.test(s.tuples[k])));
  const checks = {
    approval: status(windowOK && p?.scope === 'write-freeze' && filled(p.approvedBy) &&
      p.backupId === r.backupId && time(p.approvedAt) <= start),
    workerFrozen: status(windowOK && filled(w.versionId) && w.writeFreezeVar === 'true' &&
      w.probeStatus === 503 && w.endProbeStatus === 503 && w.trafficPercent === 100),
    cronSkipped: cron,
    databaseWritesBlocked: status(windowOK && modeOK && probes && snapshots.every(s => s.databaseReadOnly === true &&
      s.postgrestGuard === true) && covers(db?.background) && db.background.writes === 0 &&
      db.background.unverifiedPaths === 0 && filled(db.background.reviewRef) && db.sessionsRecycled === true),
    inflightDrained: status(windowOK && count(d?.waitedSeconds) && count(d.maxRequestSeconds) &&
      d.waitedSeconds >= Math.max(300,d.maxRequestSeconds) && time(d.blockedAt) >= start &&
      time(b.at) - time(d.blockedAt) >= d.waitedSeconds * 1000 && b.writers === 0 && d.openUploads === 0),
    dbWriteCountersStable: status(windowOK && counters && a.writers === 0 && sameTuples(b.tuples,a.tuples)),
    r2WriteOpsZero: status(covers(r.r2Window) && Array.isArray(r.r2Operations) && r.r2Operations.length > 0 &&
      r.r2Operations.every(o => filled(o?.actionType) && count(o.requests) && (R2_READS.has(o.actionType) || !o.requests)) &&
      r.r2Operations.some(o => o.requests > 0)),
    listingStable: status(windowOK && count(r.listing?.before) && r.listing.before === r.listing.after && r.listing.identical === true),
    released: status(windowOK && u.roleSettingsCleared === true && u.guardRemoved === true &&
      filled(w.originalVersionId) && w.originalVersionId !== w.versionId && u.workerVersionId === w.originalVersionId &&
      u.probeStatus === w.openStatus && [200,201,401].includes(u.probeStatus) && u.loginAndWriteOK === true &&
      (cron === 'N/A' || u.cronResumed === true)),
  };
  return { criteriaVersion: 2, checks, passed: FREEZE_STEPS.every(k => checks[k] === 'PASS' ||
    (k === 'cronSkipped' && checks[k] === 'N/A')) };
}

const PLAN = [
  ['1', 'Approval and safety checks', 'User approval for the window; confirm no release, migration or other agent run is in progress; record start time.'],
  ['2', 'Block every write path', 'V2: verify Worker, Auth, PostgREST, direct and pooled DB writes including explicit READ WRITE. Never modify hosted system roles.'],
  ['3', 'Drain in-flight work', 'Wait at least 300 seconds and the maximum request time. Prove scheduled skips or full-window absence. Check writers, reservations and 503 probes.'],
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
      process.exitCode = (record.criteriaVersion === 2 ? record.passed : Object.values(record).every(Boolean)) ? 0 : 2;
    } else {
      throw Error('Usage: node scripts/backup-write-freeze.cjs plan | sql | assess <records.json>');
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { assessFreeze, FREEZE_STEPS, SNAPSHOT_SQL, R2_QUERY, PLAN };

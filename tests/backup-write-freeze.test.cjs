'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { assessFreeze, PLAN, SNAPSHOT_SQL } = require('../scripts/backup-write-freeze.cjs');
const { evaluate, FREEZE_STEPS } = require('../scripts/backup-verification-status.cjs');

const roles = { authenticator: true, service_role: true, supabase_auth_admin: true, postgres: true };
const snap = (tuples, writers = 0) => ({ xmax: '10', tuples, writers, readOnlyRoles: roles });
const good = () => ({
  approval: { approvedBy: 'operator', approvedAt: '2026-12-20T00:00:00Z', scope: 'write-freeze' },
  worker: { versionId: 'v-frozen', writeFreezeVar: 'true', probeStatus: 503 },
  cron: { skippedRuns: 3 },
  before: snap({ public: '100', auth: '20' }),
  after: snap({ public: '100', auth: '20' }),
  r2Operations: [{ actionType: 'ListObjects', requests: 4 }, { actionType: 'GetObject', requests: 50 }],
  listing: { before: 5, after: 5, identical: true },
  drain: { waitedSeconds: 360, maxRequestSeconds: 30 },
  released: { workerVersionId: 'v-open', roleSettingsCleared: true, probeStatus: 201 },
});

test('a complete freeze record passes every step and feeds the status evaluator', () => {
  const record = assessFreeze(good());
  assert.deepEqual(Object.keys(record).sort(), [...FREEZE_STEPS].sort());
  assert.ok(Object.values(record).every(Boolean));
  assert.equal(evaluate({ writeFreeze: record }).checks.writeFreezeConsistency.status, 'PASS');
});

test('identical listings alone never prove a freeze', () => {
  const record = assessFreeze({ listing: { before: 5, after: 5, identical: true } });
  assert.equal(record.listingStable, true);
  assert.equal(Object.values(record).filter(Boolean).length, 1);
  assert.equal(evaluate({ writeFreeze: record }).checks.writeFreezeConsistency.status, 'FAIL');
});

test('v19 with no Cron cannot count a skipped run, even after a full drain', () => {
  const r = good();
  r.drain.waitedSeconds = 300;
  r.cron = { skippedRuns: 0, schedules: [], handlers: ['fetch'] };
  const flags = assessFreeze(r);
  assert.deepEqual(Object.keys(flags).filter(k => !flags[k]), ['cronSkipped']);
  assert.equal(evaluate({ writeFreeze: flags }).approval.WriteFreezeVerified, false);
  r.drain.waitedSeconds = 299;
  assert.equal(assessFreeze(r).inflightDrained, false);
});

test('both snapshots require each role and matching per-schema counts, not just a total', () => {
  for (const side of ['before', 'after']) {
    for (const role of Object.keys(roles)) {
      const r = good();
      r[side].readOnlyRoles = { ...roles, [role]: false };
      assert.equal(assessFreeze(r).databaseWritesBlocked, false, side + ':' + role);
    }
    const r = good();
    r[side].tuples = { public: '99', auth: '21' };
    assert.equal(assessFreeze(r).dbWriteCountersStable, false);
    r[side].writers = 1;
    assert.equal(assessFreeze(r)[side === 'before' ? 'inflightDrained' : 'dbWriteCountersStable'], false);
  }
});

test('the window approval requires both an approver and a timestamp', () => {
  for (const key of ['approvedBy', 'approvedAt']) {
    const r = good();
    delete r.approval[key];
    assert.equal(assessFreeze(r).approval, false);
  }
});

if (process.platform === 'win32') {
  test('the pinned operator preflight stops before any credentials or remote work', () => {
    const { spawnSync } = require('node:child_process');
    const script = require('node:path').join(__dirname, '../scripts/backup-write-freeze/run-final-backup.ps1');
    const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', script, '-PreflightOnly', '-CriteriaVersion', '2'], { encoding: 'utf8', timeout: 15000 });
    assert.equal(run.status, 1);
    const message = run.stderr.replace(/\s/g, '');
    for (const field of ['Missingexplicitwrite-freezeapproval', 'cronSkipped', 'explicitREADWRITE']) {
      assert.ok(message.includes(field), field);
    }
    // V3 is the default and still stops before credentials without an approval and an access review.
    const v3 = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', script, '-PreflightOnly'], { encoding: 'utf8', timeout: 15000 });
    assert.equal(v3.status, 1);
    const v3message = v3.stderr.replace(/\s/g, '');
    for (const field of ['Missingexplicitwrite-freezeapproval', 'Missingaccessreview']) assert.ok(v3message.includes(field), field);
    assert.ok(!v3message.includes('Supabasedatabasepassword'));
  });
}

test('each hidden write path breaks the freeze', () => {
  const cases = {
    // An Auth sign-in or token refresh during the window changes auth tuple counters.
    authWrite: r => { r.after = snap({ public: '100', auth: '21' }); },
    // A worker version without the var still accepts writes.
    workerOpen: r => { r.worker.probeStatus = 201; },
    // Direct SQL or a dashboard session holding a transaction id.
    inflight: r => { r.after = snap({ public: '100', auth: '20' }, 1); },
    // A role left writable (for example the Auth admin role).
    roleWritable: r => { r.after.readOnlyRoles = { ...roles, supabase_auth_admin: false }; },
    // Any R2 mutation in the window, even if the listing count recovered.
    r2Put: r => { r.r2Operations.push({ actionType: 'PutObject', requests: 1 }); },
    r2Delete: r => { r.r2Operations.push({ actionType: 'DeleteObject', requests: 1 }); },
    // No R2 analytics at all is missing evidence, not a pass.
    r2Missing: r => { r.r2Operations = []; },
    cronRan: r => { r.cron.skippedRuns = 0; },
    shortDrain: r => { r.drain.waitedSeconds = 60; },
    notReleased: r => { r.released.probeStatus = 503; },
    wrongApproval: r => { r.approval.scope = 'deployment'; },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    const records = good();
    mutate(records);
    const result = assessFreeze(records);
    assert.ok(!Object.values(result).every(Boolean), name);
    assert.equal(evaluate({ writeFreeze: result }).approval.WriteFreezeVerified, false, name);
  }
});

test('the procedure keeps the ten required steps in order', () => {
  assert.deepEqual(PLAN.map(p => p[0]), ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
});

function hosted() {
  const r = good();
  const at = s => new Date(Date.UTC(2026,11,20,0,1,s)).toISOString();
  const window = {from:at(0),to:at(500),complete:true};
  r.criteriaVersion = 2;
  r.environment = 'supabase-hosted';
  r.backupId = r.approval.backupId = 'CT-20261220T000100000Z';
  Object.assign(r.worker,{frozenAt:at(0),originalVersionId:'v-open',trafficPercent:100,openStatus:201,endProbeStatus:503});
  r.cron = {...window,versionId:'v-frozen',registered:0,scheduledHandler:false,configurationUnchanged:true,
    executedRuns:0,dueRuns:0,skippedRuns:0,executionLogRef:'fixture'};
  const snapshot = t => ({at:at(t),writers:0,postgrestGuard:true,databaseReadOnly:true,
    tuples:{public:'1',private:'0',api:'0',auth:'2',storage:'0',vault:'0',supabase_migrations:'0'}});
  r.before = snapshot(380);
  r.after = snapshot(450);
  Object.assign(r.drain,{blockedAt:at(10),openUploads:0});
  r.r2Window = window;
  Object.assign(r.released,{at:at(490),guardRemoved:true,loginAndWriteOK:true});
  r.db = {managedRolesUnchanged:true,managedServicesReviewRef:'fixture',sessionsRecycled:true,
    background:{...window,writes:0,unverifiedPaths:0,reviewRef:'fixture'},probes:{}};
  for (const k of ['signup','login','refresh','accountUpdate','postgrestUser','postgrestService',
    'direct','pooler','explicitReadWrite','poolerReadWrite']) {
    r.db.probes[k] = {before:'allowed',during:'blocked',after:'allowed',at:at(20),mutations:0,
      evidenceRef:'fixture',reason:'read-only',http:405,sqlState:'25006'};
  }
  for (const k of ['direct','pooler','explicitReadWrite','poolerReadWrite']) r.db.probes[k].reason='42501';
  return r;
}

test('v2 only exempts absent Cron with complete evidence; scheduled jobs must actually skip', () => {
  const r=hosted();
  assert.equal(assessFreeze(r).checks.cronSkipped,'N/A');
  assert.equal(assessFreeze(r).passed,true);
  for (const k of Object.keys(r.cron)) {
    const copy=hosted();
    delete copy.cron[k];
    assert.equal(assessFreeze(copy).passed,false,k);
  }
  Object.assign(r.cron,{registered:1,scheduledHandler:true,dueRuns:2,skipLogRef:'fixture'});
  r.released.cronResumed=true;
  for (const skippedRuns of [0,1,2]) {
    r.cron.skippedRuns=skippedRuns;
    assert.equal(assessFreeze(r).passed,skippedRuns===2);
  }
  r.cron.executedRuns=1;
  assert.equal(assessFreeze(r).passed,false);
});

test('v2 rejects missing paths, write bypass, incomplete windows and unverified release', () => {
  for (const key of Object.keys(hosted().db.probes)) {
    const r=hosted();
    delete r.db.probes[key];
    assert.equal(assessFreeze(r).passed,false,key);
  }
  for (const mutate of [r=>r.db.probes.explicitReadWrite.during='allowed',
    r=>r.db.probes.refresh.mutations=1,r=>r.db.background.unverifiedPaths=1,r=>r.db.background.writes=1,
    r=>r.db.managedRolesUnchanged=false,r=>r.before.databaseReadOnly=false,r=>r.after.postgrestGuard=false,
    r=>r.before.writers=1,r=>r.after.tuples.storage='1',r=>r.drain.waitedSeconds=299,
    r=>r.worker.endProbeStatus=200,r=>r.released.loginAndWriteOK=false,r=>r.r2Window.complete=false,
    r=>r.r2Operations.push({actionType:'PutObject',requests:1}),r=>r.listing.identical=false,
    r=>r.approval.approvedAt=r.after.at,r=>r.cron.from=r.before.at]) {
    const r=hosted(); mutate(r);
    assert.equal(assessFreeze(r).passed,false,String(mutate));
  }
});

test('v2 self-hosted retains all four role checks; status re-evaluates raw records for this backup', () => {
  const r=hosted();
  r.environment='self-hosted';
  assert.equal(assessFreeze(r).passed,false);
  r.before.readOnlyRoles=r.after.readOnlyRoles=roles;
  const evidence={criteriaVersion:2,backupId:r.backupId,writeFreeze:r};
  assert.equal(evaluate(evidence).approval.WriteFreezeVerified,true);
  assert.equal(evaluate(evidence).approval.CanRestore,false);
  assert.equal(evaluate({...evidence,backupId:'other'}).approval.WriteFreezeVerified,false);
  assert.equal(evaluate({...evidence,writeFreeze:assessFreeze(r)}).approval.WriteFreezeVerified,false);
  assert.throws(()=>assessFreeze({...r,criteriaVersion:3}));
});


test('v2 distinguishes a measured empty schema from a missing or invalid counter', () => {
  assert.equal(assessFreeze(hosted()).checks.dbWriteCountersStable, 'PASS');
  for (const side of ['before','after']) {
    for (const value of [undefined, null, 0, 'unknown', '-1']) {
      const r=hosted();
      r[side].tuples.api=value;
      assert.equal(assessFreeze(r).checks.dbWriteCountersStable,'FAIL');
    }
  }
  // The collector must start with existing catalog namespaces, not just table statistics.
  assert.match(SNAPSHOT_SQL,/from pg_namespace ns\s+left join pg_stat_all_tables st/);
  assert.match(SNAPSHOT_SQL,/when count\(st\.relid\) = 0 then '0'/);
  assert.match(SNAPSHOT_SQL,/else null end as n/);
});

test('v2 rejects noncanonical IDs and mismatched approval IDs', () => {
  const r=hosted();
  r.backupId=r.approval.backupId='fixture';
  assert.equal(assessFreeze(r).passed,false);
  const other=hosted();
  other.approval.backupId='CT-20261220T000200000Z';
  assert.equal(assessFreeze(other).checks.approval,'FAIL');
});

test('operator binds folder and partial evidence to the approved ID and remains fail-closed', () => {
  const script=require('node:fs').readFileSync(require('node:path').join(__dirname,'../scripts/backup-write-freeze/run-final-backup.ps1'),'utf8');
  assert.ok(script.includes('$out = Join-Path $OutRoot $approval.backupId'));
  assert.ok(script.includes('criteriaVersion = 2; backupId = $approval.backupId'));
  assert.ok(script.includes("approval = @{scope='write-freeze'; backupId=$approval.backupId;"));
  assert.ok(script.includes("explicit READ WRITE allowed on the current backup connection"));
  assert.ok(script.includes("cronSkipped: v2 needs whole-window execution logs"));
});

test('the operator script has one copy of each section and intact anchored patterns', () => {
  // A remote edit once expanded `$'` as a replacement pattern, duplicating the script tail.
  const text = require('node:fs').readFileSync(require('node:path').join(__dirname, '../scripts/backup-write-freeze/run-final-backup.ps1'), 'utf8');
  assert.equal(text.split("throw 'Choose only one mode'").length, 2);
  assert.equal(text.split('# ---------- freeze ----------').length, 2);
  assert.ok(text.includes("-cmatch '^[0-9]+$')"));
  assert.ok(text.includes("-cnotmatch '^CT-[0-9]{8}T[0-9]{9}Z$'"));
});

test('release keeps the first failure, probes before clearing secrets and never drops the guard early', () => {
  const fs = require('node:fs');
  const dir = require('node:path').join(__dirname, '../scripts/backup-write-freeze');
  const ps = fs.readFileSync(dir + '/run-final-backup.ps1', 'utf8');
  const release = fs.readFileSync(dir + '/release.sql', 'utf8');
  // 2026-12-13: the guard was dropped while PostgREST still called it, so requests returned 404.
  assert.ok(!/^drop function/m.test(release));
  assert.ok(release.indexOf('$$ begin end $$') < release.indexOf('reset pgrst.db_pre_request'));
  assert.ok(ps.indexOf("Start-Sleep -Seconds 120") < ps.indexOf("drop function if exists public.classtime_write_freeze_guard()"));
  // The password was removed before the post-release login probe ran.
  assert.ok(ps.indexOf("Probe-Account 'after'") < ps.indexOf("foreach ($n in 'CT_PROBE_SECRET'"));
  // A release error no longer hides the error that stopped the backup.
  assert.ok(/\} catch \{\s+# Keep the first failure[\s\S]*\$primaryError = \$_/.test(ps));
  assert.ok(ps.trimEnd().includes('if ($primaryError) { throw $primaryError }'));
  assert.ok(ps.includes("'failure-evidence.json'"));
  // One early 404 during reconnect is not a verdict; the release is polled.
  assert.ok(/for \(\$i = 0; \$i -lt 24 -and -not \$releaseVerified/.test(ps));
  // sb_secret_ keys are not JWTs and go only in the apikey header.
  assert.ok(!/Authorization = "Bearer \$\(\$env:CT_PROBE_SECRET\)"/.test(ps));
});

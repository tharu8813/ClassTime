'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { assessFreeze, PLAN } = require('../scripts/backup-write-freeze.cjs');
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
      '-File', script, '-PreflightOnly'], { encoding: 'utf8', timeout: 15000 });
    assert.equal(run.status, 1);
    const message = run.stderr.replace(/\s/g, '');
    for (const field of ['Missingexplicitwrite-freezeapproval', 'cronSkipped', ...Object.keys(roles)]) {
      assert.ok(message.includes(field), field);
    }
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

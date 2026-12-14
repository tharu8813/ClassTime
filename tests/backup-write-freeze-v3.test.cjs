'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { assessFreeze, assessFreezeV3, V3_STEPS, SNAPSHOT_SQL } = require('../scripts/backup-write-freeze.cjs');
const { evaluate } = require('../scripts/backup-verification-status.cjs');

const ID = 'CT-20261214T030000000Z';
const ENV = 'supabase-hosted';
const at = s => new Date(Date.parse('2026-12-14T03:00:00Z') + s * 1000).toISOString();
const tuples = () => ({ public: '100', private: '0', api: '0', auth: '20', storage: '0', vault: '0', supabase_migrations: '50' });
const snap = s => ({ at: at(s), databaseReadOnly: true, postgrestGuard: true, writers: 0, tuples: tuples(),
  statsReset: '2026-12-01 00:00:00+00', sequences: 'a'.repeat(32), foreignAdminSessions: 0 });
const probe = extra => ({ evidenceRef: 'probes.log#1', before: 'allowed', during: 'blocked', after: 'allowed', mutations: 0, at: at(302), ...extra });
const ro = probe({ reason: 'read-only', sqlState: '25006' });
const rest = probe({ http: 405, sqlState: '25006' });
const window = { from: at(0), to: at(900), complete: true };

function good() {
  return {
    criteriaVersion: 3, backupId: ID, environment: ENV,
    approval: { scope: 'write-freeze', criteriaVersion: 3, backupId: ID, environment: ENV, approvedBy: 'operator', approvedAt: at(-60) },
    worker: { frozenAt: at(0), versionId: 'v-frozen', originalVersionId: 'v-open', writeFreezeVar: 'true', probeStatus: 503,
      endProbeStatus: 503, trafficPercent: 100, openStatus: 401 },
    cron: { ...window, versionId: 'v-frozen', executedRuns: 0, configurationUnchanged: true, executionLogRef: 'tail.log',
      registered: 0, scheduledHandler: false, skippedRuns: 0, dueRuns: 0 },
    db: { sessionsRecycled: true, probes: { signup: ro, login: ro, refresh: ro, accountUpdate: ro, postgrestUser: rest, postgrestService: rest } },
    dump: { transactionReadOnly: true, defaultReadOnly: true, writeStatements: 0, ddlStatements: 0,
      applicationName: 'classtime-backup-dump', statementLogRef: 'pg_stat_statements.json' },
    access: { ...window, intervalSeconds: 10, agentsStopped: true, otherCredentialHolders: 0, unverifiedPaths: 0,
      reviewRef: 'access-review.md', samples: Array.from({ length: 91 }, (_, i) => ({ at: at(i * 10), foreignAdminSessions: 0 })) },
    drain: { blockedAt: at(0), waitedSeconds: 300, maxRequestSeconds: 30, openUploads: 0 },
    before: snap(305), after: snap(800),
    r2Window: window, r2Operations: [{ actionType: 'ListObjects', requests: 3 }, { actionType: 'GetObject', requests: 452 }],
    listing: { before: 452, after: 452, identical: true },
    r2Check: { checked: 452, mismatches: 0, missing: 0 },
    references: { checked: 279, missingObjects: 0, evidenceRef: 'references.json' },
    released: { at: at(900), roleSettingsCleared: true, guardRemoved: true, workerVersionId: 'v-open', probeStatus: 401, loginAndWriteOK: true },
  };
}
const base = [
  'CT missing 0 mismatch 0 extras 2 self True summary True',
  'CT inventory hashed 10 metadata 0',
  'CT audit table mismatches 0',
  'CT audit missingBytes 500 workspaces 2 liveAbsent 0 liveTotal 8 unregistered 0 liveNotReady 0',
  'CT audit orphans 0 mismatches 0',
  'CT audit reset privileges 0',
  'CT audit catalog 0 0',
  'CT audit compare COPY 12 12 0 0',
];
const guest = [...base, 'CT audit catalog grants stats-only 0 0', 'CT audit catalog grants 100 100 0 0', 'CT EVIDENCE_ONLY 0'];
const onBackup = { subject: 'backup', passed: true };
const accept = (over = {}) => ({ scope: 'residual-risk', criteriaVersion: 3, backupId: ID, environment: ENV,
  risks: ['adminExplicitReadWrite'], approvedBy: 'owner', approvedAt: at(2000), mitigationRef: 'BACKUP_WRITE_FREEZE.md#v3', ...over });
const run = (record = good(), extra = {}) => evaluate({ guest, auth: onBackup, api: onBackup, latestMigrations: onBackup,
  criteriaVersion: 3, backupId: ID, environment: ENV, writeFreeze: record, ...extra });

test('snapshot SQL records stats reset, sequence digest and foreign admin sessions', () => {
  for (const key of ['statsReset', 'sequences', 'foreignAdminSessions', "application_name,'') not like 'classtime-backup%'"]) {
    assert.ok(SNAPSHOT_SQL.includes(key), key);
  }
});

test('all v3 controls pass but the admin READ WRITE path stays a named risk, never a freeze', () => {
  const v = assessFreezeV3(good());
  assert.deepEqual(Object.keys(v.checks), V3_STEPS);
  assert.equal(v.controlsPassed, true);
  assert.equal(v.fullWriteFreeze, false);
  assert.deepEqual(v.residualRisks, ['adminExplicitReadWrite']);
  const { checks, approval } = run();
  assert.deepEqual([checks.writeFreezeConsistency.status, checks.writeFreezeConsistency.cause], ['INSUFFICIENT_EVIDENCE', 'APPROVAL']);
  assert.equal(approval.WriteFreezeVerified, false);
  assert.equal(approval.ControlledFreezeVerified, true);
  assert.equal(approval.IsolatedRestoreVerified, true);
  assert.equal(approval.ResidualRiskAccepted, false);
  assert.equal(approval.BackupStatus, 'PRELIMINARY_ONLY');
});

test('a matching acceptance gives a separate status and leaves the original flags false', () => {
  const { approval } = run(good(), { riskAcceptance: accept() });
  assert.deepEqual(approval, { WriteFreezeVerified: false, RestoreVerified: false, CanRestore: false, DeploymentAuthorized: false,
    BackupIntegrityVerified: true, IsolatedRestoreVerified: true, ControlledFreezeVerified: true, ResidualRiskAccepted: true,
    CanRestoreWithAcceptedRisk: true, LimitedDeploymentAuthorized: false, BackupStatus: 'VERIFIED_WITH_ACCEPTED_RISK' });
});

test('acceptance is bound to one backup, one environment and the exact risk list', () => {
  for (const over of [{ backupId: 'CT-20261213T195328526Z' }, { environment: 'self-hosted' }, { scope: 'write-freeze' },
    { risks: ['adminExplicitReadWrite', 'unverifiedPath'] }, { risks: [] }, { approvedBy: '' }, { mitigationRef: '' }, { criteriaVersion: 2 }]) {
    const { checks, approval } = run(good(), { riskAcceptance: accept(over) });
    assert.equal(checks.residualRiskAcceptance.status, 'FAIL', JSON.stringify(over));
    assert.equal(approval.CanRestoreWithAcceptedRisk, false);
  }
});

test('a failed control, real change or missing evidence is never an acceptable risk', () => {
  const cases = {
    foreignSession: r => { r.access.samples[40].foreignAdminSessions = 1; },
    samplingGap: r => { r.access.samples.splice(30, 5); },
    agentRunning: r => { r.access.agentsStopped = false; },
    unknownHolder: r => { r.access.otherCredentialHolders = 1; },
    counterChanged: r => { r.after.tuples.public = '101'; },
    emptySchemaMissing: r => { delete r.after.tuples.api; },
    statsReset: r => { r.after.statsReset = '2026-12-14 03:05:00+00'; },
    sequenceMoved: r => { r.after.sequences = 'b'.repeat(32); },
    dumpWrote: r => { r.dump.writeStatements = 1; },
    dumpDdl: r => { r.dump.ddlStatements = 1; },
    dumpNotReadOnly: r => { r.dump.defaultReadOnly = false; },
    r2Put: r => { r.r2Operations.push({ actionType: 'PutObject', requests: 1 }); },
    r2Mismatch: r => { r.r2Check.mismatches = 1; },
    referenceMissing: r => { r.references.missingObjects = 1; },
    authOpen: r => { r.db.probes.login = probe({ reason: 'allowed', sqlState: '00000' }); },
    shortDrain: r => { r.drain.waitedSeconds = 299; },
    openUpload: r => { r.drain.openUploads = 1; },
    noRelease: r => { r.released.loginAndWriteOK = false; },
    otherBackup: r => { r.approval.backupId = 'CT-20261213T195328526Z'; },
    noEvidenceRef: r => { delete r.references.evidenceRef; },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    const r = good(); mutate(r);
    const v = assessFreezeV3(r);
    assert.equal(v.controlsPassed, false, name);
    assert.deepEqual(v.residualRisks, [], name);
    const { checks, approval } = run(r, { riskAcceptance: accept() });
    assert.equal(checks.writeFreezeConsistency.status, 'FAIL', name);
    assert.notEqual(checks.residualRiskAcceptance.status, 'PASS', name);
    assert.equal(approval.CanRestoreWithAcceptedRisk, false, name);
    assert.equal(approval.BackupStatus, 'PRELIMINARY_ONLY', name);
  }
});

test('a failed or missing restore check blocks acceptance', () => {
  for (const extra of [{ auth: { subject: 'backup', passed: false } }, { latestMigrations: undefined }, { guest: [] }]) {
    const { checks, approval } = run(good(), { riskAcceptance: accept(), ...extra });
    assert.notEqual(checks.residualRiskAcceptance.status, 'PASS');
    assert.equal(approval.CanRestoreWithAcceptedRisk, false);
  }
});

test('evidence for another backup or environment is rejected outright', () => {
  for (const extra of [{ backupId: 'CT-20261213T195328526Z' }, { environment: 'self-hosted' }]) {
    const { checks, approval } = run(good(), { riskAcceptance: accept(), ...extra });
    assert.equal(checks.writeFreezeConsistency.status, 'FAIL');
    assert.equal(approval.ControlledFreezeVerified, false);
  }
});

test('a full freeze under v3 needs every admin path refused and then needs no acceptance', () => {
  const r = good();
  const refused = probe({ reason: '25006' });
  Object.assign(r.db.probes, { direct: refused, pooler: refused, explicitReadWrite: refused, poolerReadWrite: refused });
  const v = assessFreezeV3(r);
  assert.deepEqual([v.fullWriteFreeze, v.residualRisks], [true, []]);
  const { checks, approval } = run(r, { riskAcceptance: accept() });
  assert.equal(checks.residualRiskAcceptance.status, 'NOT_RUN');
  assert.deepEqual([approval.WriteFreezeVerified, approval.CanRestore, approval.BackupStatus], [true, true, 'VERIFIED']);
});

test('v3 does not change how v1 or v2 records are judged', () => {
  assert.throws(() => assessFreeze({ criteriaVersion: 3 }), /Unsupported/);
  assert.throws(() => assessFreezeV3({ criteriaVersion: 2 }), /Unsupported/);
  const v2 = run({ ...good(), criteriaVersion: 2 }, { criteriaVersion: 2, riskAcceptance: accept() });
  assert.equal(v2.checks.writeFreezeConsistency.status, 'FAIL');
  assert.equal(v2.checks.residualRiskAcceptance.status, 'NOT_RUN');
  assert.equal(v2.approval.BackupStatus, 'PRELIMINARY_ONLY');
});

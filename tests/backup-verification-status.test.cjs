'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluate, parseGuest, FREEZE_STEPS } = require('../scripts/backup-verification-status.cjs');

// Synthetic guest.py output in the real line format. Counts are illustrative only.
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
const drift = [...base, 'CT audit catalog grants 100 104 3 7', 'CT EVIDENCE_ONLY 4'];
const clean = [...base, 'CT audit catalog grants stats-only 0 0', 'CT audit catalog grants 100 100 0 0', 'CT EVIDENCE_ONLY 0'];
const freeze = Object.fromEntries(FREEZE_STEPS.map(step => [step, true]));
const onBackup = { subject: 'backup', passed: true };

test('parses interleaved guest labels without reading anything else', () => {
  const g = parseGuest(drift);
  assert.deepEqual(g.get('missing')[0], ['0', '0', '2', 'True', 'True']);
  assert.deepEqual(g.get('audit catalog grants')[0], ['100', '104', '3', '7']);
  assert.deepEqual(g.get('audit catalog')[0], ['0', '0']);
});

test('previous-run shape stays preliminary with each cause reported separately', () => {
  const { checks, approval } = evaluate({ guest: drift, summaryWriteFreeze: false });
  assert.equal(checks.fileIntegrity.status, 'PASS');
  assert.equal(checks.postgresRestore.status, 'PASS');
  assert.deepEqual([checks.schemaPrivilegeEquivalence.status, checks.schemaPrivilegeEquivalence.cause], ['FAIL', 'CODE']);
  assert.deepEqual([checks.r2Consistency.status, checks.r2Consistency.cause], ['INSUFFICIENT_EVIDENCE', 'EVIDENCE']);
  for (const k of ['accountAuthentication', 'apiFunction', 'latestMigrationCompatibility']) {
    assert.deepEqual([checks[k].status, checks[k].cause], ['NOT_RUN', 'ENVIRONMENT'], k);
  }
  assert.equal(checks.writeFreezeConsistency.status, 'INSUFFICIENT_EVIDENCE');
  assert.deepEqual([checks.deploymentApproval.status, checks.deploymentApproval.cause], ['NOT_RUN', 'APPROVAL']);
  assert.deepEqual(approval, { WriteFreezeVerified: false, RestoreVerified: false, CanRestore: false,
    DeploymentAuthorized: false, BackupIntegrityVerified: false, IsolatedRestoreVerified: false,
    ControlledFreezeVerified: false, ResidualRiskAccepted: false, CanRestoreWithAcceptedRisk: false,
    LimitedDeploymentAuthorized: false, BackupStatus: 'PRELIMINARY_ONLY' });
});

test('registry-only rows need a source record and an explicit exception decision', () => {
  const full = record => evaluate({ guest: drift, r2Source: record }).checks.r2Consistency;
  const r2 = record => full(record).status;
  const documented = { registryOnlyRows: 4, sourceBucketHasThem: false, liveReferences: 0 };
  const pending = full(documented);
  assert.deepEqual([pending.status, pending.cause], ['INSUFFICIENT_EVIDENCE', 'APPROVAL']);
  assert.deepEqual(Object.fromEntries(Object.entries(pending.parts).map(([k, v]) => [k, v.status])), {
    objectIntegrity: 'PASS', liveReferenceConsistency: 'PASS', registryEquivalence: 'FAIL', exceptionImpact: 'PASS' });
  const accepted = full({ ...documented, exceptionAccepted: true });
  assert.equal(accepted.status, 'PASS');
  assert.equal(accepted.parts.registryEquivalence.status, 'FAIL');
  assert.deepEqual(accepted.exception, { registryOnlyRows: 4 });
  assert.equal(r2({ registryOnlyRows: 3, sourceBucketHasThem: false, liveReferences: 0 }), 'INSUFFICIENT_EVIDENCE');
  assert.equal(r2({ registryOnlyRows: 4, sourceBucketHasThem: true, liveReferences: 0 }), 'INSUFFICIENT_EVIDENCE');
  const lost = drift.map(l => l.replace('liveAbsent 0', 'liveAbsent 1'));
  assert.deepEqual(Object.values(evaluate({ guest: lost }).checks.r2Consistency).slice(0, 2), ['FAIL', 'DATA']);
});

test('synthetic or other-data passes never count as backup verification', () => {
  const { checks } = evaluate({ guest: clean, auth: { subject: 'synthetic', passed: true },
    api: { subject: 'synthetic', passed: true }, latestMigrations: { subject: 'synthetic', passed: true } });
  for (const k of ['accountAuthentication', 'apiFunction', 'latestMigrationCompatibility']) {
    assert.equal(checks[k].status, 'INSUFFICIENT_EVIDENCE', k);
  }
});

test('a freeze needs every step recorded; a summary flag or same listings are not enough', () => {
  assert.equal(evaluate({ guest: clean, summaryWriteFreeze: true }).checks.writeFreezeConsistency.status, 'INSUFFICIENT_EVIDENCE');
  for (const step of FREEZE_STEPS) {
    const partial = { ...freeze, [step]: false };
    const { checks, approval } = evaluate({ guest: clean, writeFreeze: partial });
    assert.equal(checks.writeFreezeConsistency.status, 'FAIL', step);
    assert.equal(approval.WriteFreezeVerified, false);
  }
});

test('all checks on the backup allow restore yet never authorize deployment', () => {
  const { checks, approval } = evaluate({ guest: clean, writeFreeze: freeze, auth: onBackup, api: onBackup,
    latestMigrations: onBackup });
  assert.equal(checks.serviceRecoverability.status, 'PASS');
  assert.deepEqual(approval, { WriteFreezeVerified: true, RestoreVerified: true, CanRestore: true,
    DeploymentAuthorized: false, BackupIntegrityVerified: true, IsolatedRestoreVerified: true,
    ControlledFreezeVerified: false, ResidualRiskAccepted: false, CanRestoreWithAcceptedRisk: false,
    LimitedDeploymentAuthorized: false, BackupStatus: 'VERIFIED' });
  const noFreeze = evaluate({ guest: clean, auth: onBackup, api: onBackup, latestMigrations: onBackup }).approval;
  assert.deepEqual([noFreeze.RestoreVerified, noFreeze.CanRestore], [false, false]);
});

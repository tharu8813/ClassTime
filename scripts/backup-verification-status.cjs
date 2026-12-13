'use strict';
// Independent backup verification statuses (docs/backend/BACKUP_VERIFICATION_STATUS.md).
// Input is aggregate evidence only: guest.py `CT ...` lines plus small JSON records. No file paths,
// keys or account data are read. Nothing here can grant deployment; every flag defaults to false.

const STATUS = ['PASS', 'FAIL', 'NOT_RUN', 'INSUFFICIENT_EVIDENCE'];
const CAUSE = ['CODE', 'DATA', 'ENVIRONMENT', 'EVIDENCE', 'APPROVAL'];

function result(status, cause, note) {
  if (!STATUS.includes(status) || (cause !== null && !CAUSE.includes(cause))) throw Error('Invalid status');
  if ((status === 'PASS') !== (cause === null)) throw Error('PASS has no cause; other statuses need one');
  return { status, cause, note };
}

/** Parse guest.py lines (`CT name values...`) into name -> list of value arrays. */
function parseGuest(lines) {
  if (!Array.isArray(lines)) throw Error('Guest evidence must be a list of lines');
  const out = new Map();
  // Names are the leading words fixed by guest.py; values are every later number, boolean or
  // '|' joined number list. Interleaved labels ("missing 0 mismatch 0 ...") are skipped.
  const value = v => /^-?[0-9][0-9|]*$|^(True|False)$/.test(v);
  for (const raw of lines) {
    const words = String(raw).replace(/^CT /, '').trim().split(/\s+/);
    const first = words.findIndex(value);
    if (first < 1) continue;
    const name = words.slice(0, first).join(' ');
    if (!out.has(name)) out.set(name, []);
    out.get(name).push(words.slice(first).filter(value));
  }
  return out;
}

const num = v => (v === undefined ? NaN : Number(v));

function fileIntegrity(g) {
  const missing = g.get('missing');
  const hashed = g.get('inventory hashed');
  if (!missing) return result('NOT_RUN', 'ENVIRONMENT', 'No guest file verification evidence');
  // "missing N mismatch M extras E self True summary True" is emitted with interleaved words.
  const [n, m, e, self, summary] = missing[0];
  if (num(n) || num(m)) return result('FAIL', 'DATA', 'Manifest file missing or hash mismatch');
  if (num(e) !== 2 || self !== 'True' || summary !== 'True') return result('FAIL', 'DATA', 'Unexpected files outside manifest');
  if (!hashed || !(num(hashed[0][0]) > 0)) return result('INSUFFICIENT_EVIDENCE', 'EVIDENCE', 'R2 inventory hashes not verified');
  return result('PASS', null, 'All manifest files, sizes and SHA-256 values match');
}

function postgresRestore(g) {
  const copy = g.get('audit compare COPY');
  const mismatches = g.get('audit table mismatches');
  const done = g.get('EVIDENCE_ONLY');
  if (!copy || !done) return result('NOT_RUN', 'ENVIRONMENT', 'No completed restore evidence');
  const [a, b, onlyA, changed] = copy[0].map(Number);
  if (!(a > 0) || a !== b || onlyA || changed) return result('FAIL', 'DATA', 'Re-dumped table rows differ');
  if (mismatches && num(mismatches[0][0])) return result('FAIL', 'DATA', 'Table row counts differ');
  return result('PASS', null, `${a} tables restored with identical row fingerprints`);
}

function schemaPrivileges(g) {
  const grants = g.get('audit catalog grants');
  const catalog = g.get('audit catalog');
  if (!grants || !catalog) return result('NOT_RUN', 'ENVIRONMENT', 'No catalog comparison evidence');
  if (catalog[0].some(v => num(v))) return result('FAIL', 'DATA', 'Archive TOC differs after re-dump');
  const [, , sourceOnly, restoredOnly] = grants[0].map(Number);
  const reset = g.get('audit reset privileges');
  if (reset && num(reset[0][0])) return result('FAIL', 'DATA', 'Application role can reset statement statistics');
  if (sourceOnly || restoredOnly) {
    // Before the init privilege alignment fix the guest tolerated statistics grant drift.
    const statsOnly = g.get('audit catalog grants stats-only');
    const explained = statsOnly && statsOnly[0].map(Number).join() === [sourceOnly, restoredOnly].join();
    return result('FAIL', 'CODE', explained || !statsOnly
      ? `Grant SQL differs (${sourceOnly} source-only, ${restoredOnly} restored-only): pg_stat_statements init privilege provenance; rerun with aligned guest.py`
      : 'Grant SQL differs beyond statistics objects');
  }
  return result('PASS', null, 'Re-dumped grant SQL is identical');
}

// R2 is reported as four parts so that a registry difference is never folded into a plain PASS:
// object bytes, live references, whole-registry equality, and the service impact of any exception.
function r2Consistency(g, record) {
  const orphan = g.get('audit orphans');
  const missing = g.get('audit missingBytes');
  const files = g.get('missing');
  const hashed = g.get('inventory hashed');
  if (!orphan || !missing) return { ...result('NOT_RUN', 'ENVIRONMENT', 'No registry comparison evidence'), parts: null };
  const [orphans, mismatches] = orphan[0].map(Number);
  // "audit missingBytes B workspaces W liveAbsent L liveTotal T unregistered U liveNotReady N"
  const [, , liveAbsent, liveTotal, unregistered, liveNotReady] = missing[0].map(Number);
  const absent = num((g.get('EVIDENCE_ONLY') || [[0]])[0][0]);
  const bytesOk = files && !num(files[0][0]) && !num(files[0][1]) && hashed && num(hashed[0][0]) > 0 && !mismatches;
  const parts = {
    objectIntegrity: bytesOk ? result('PASS', null, `${num(hashed[0][0])} backup objects match their SHA-256`)
      : result(files && hashed ? 'FAIL' : 'NOT_RUN', files && hashed ? 'DATA' : 'ENVIRONMENT', 'Backup object bytes not verified'),
    liveReferenceConsistency: liveAbsent || liveNotReady
      ? result('FAIL', 'DATA', `${liveAbsent} live references have no backup object; ${liveNotReady} are not ready`)
      : result('PASS', null, `All ${liveTotal} current and retained references resolve to backup objects`),
    registryEquivalence: absent || unregistered || orphans
      ? result('FAIL', 'DATA', `Registry differs: ${absent} ready rows without object, ${unregistered + orphans} objects without row`)
      : result('PASS', null, 'Ready registry equals the backup object set'),
  };
  let impact;
  if (!absent && !unregistered && !orphans) impact = result('PASS', null, 'No exception');
  else if (unregistered || orphans || !record || record.registryOnlyRows !== absent ||
      record.sourceBucketHasThem !== false || record.liveReferences !== 0) {
    impact = result('INSUFFICIENT_EVIDENCE', 'EVIDENCE', `${absent} registry-only rows lack a source bucket and reference record`);
  } else {
    impact = result('PASS', null, `${absent} registry-only rows are absent at the source too and have no live reference`);
  }
  parts.exceptionImpact = impact;
  const failed = Object.values(parts).find(x => x.status === 'FAIL');
  if (failed && failed !== parts.registryEquivalence) return { ...result('FAIL', 'DATA', failed.note), parts };
  if (Object.values(parts).some(x => x.status === 'NOT_RUN')) return { ...result('NOT_RUN', 'ENVIRONMENT', 'R2 evidence incomplete'), parts };
  if (parts.registryEquivalence.status === 'PASS') return { ...result('PASS', null, 'Backup objects equal ready registry'), parts };
  if (impact.status !== 'PASS') return { ...result('INSUFFICIENT_EVIDENCE', 'EVIDENCE', impact.note), parts };
  // A documented exception still needs an explicit decision before it counts toward restore approval.
  if (record.exceptionAccepted !== true) {
    return { ...result('INSUFFICIENT_EVIDENCE', 'APPROVAL', `Registry differs by ${absent} rows; documented exception not yet accepted`), parts };
  }
  return { ...result('PASS', null, `Accepted exception: ${absent} registry-only rows, no live reference, absent at source`), parts,
    exception: { registryOnlyRows: absent } };
}

function external(record, label) {
  if (!record) return result('NOT_RUN', 'ENVIRONMENT', `${label} not run on this backup`);
  if (record.subject !== 'backup') {
    return result('INSUFFICIENT_EVIDENCE', 'EVIDENCE', `${label} passed only on ${record.subject || 'other'} data, not on this backup`);
  }
  return record.passed === true ? result('PASS', null, `${label} passed on the restored backup`)
    : result('FAIL', record.cause && CAUSE.includes(record.cause) ? record.cause : 'CODE', `${label} failed`);
}

const { assessFreeze, assessFreezeV3, ACCEPTABLE_RISKS, FREEZE_STEPS } = require('./backup-write-freeze.cjs');

// V3 never yields PASS without a full freeze. Verified controls with a named residual risk are
// RISK_PENDING, a non-PASS state that only a backup-specific acceptance can complement.
function writeFreezeV3(record, backupId, environment) {
  if (record?.criteriaVersion !== 3 || record.backupId !== backupId || record.environment !== environment)
    return { ...result('FAIL', 'EVIDENCE', 'Missing or mismatched backup ID, environment or criteria version'), criteriaVersion: 3 };
  const v = assessFreezeV3(record);
  const base = { criteriaVersion: 3, checks: v.checks, residualRisks: v.residualRisks, controlsPassed: v.controlsPassed };
  if (v.fullWriteFreeze) return { ...result('PASS', null, 'V3 controls passed and every admin path refused writes'), ...base };
  if (!v.controlsPassed) return { ...result('FAIL', 'EVIDENCE', 'V3 control evidence incomplete or contradicted'), ...base };
  return { ...result('INSUFFICIENT_EVIDENCE', 'APPROVAL', 'Controls verified; residual risk ' + v.residualRisks.join(', ') + ' is not a freeze'), ...base };
}

// Acceptance binds to one backup ID, one environment and the exact risk list. It never covers a
// failed control, a change, missing evidence or a failed restore.
function riskAcceptance(freeze, acceptance, backupId, environment, restoreOK) {
  if (freeze.criteriaVersion !== 3 || freeze.controlsPassed !== true || freeze.status === 'PASS')
    return result('NOT_RUN', 'APPROVAL', 'No residual risk to accept');
  const risks = freeze.residualRisks || [];
  if (!restoreOK) return result('NOT_RUN', 'EVIDENCE', 'Isolated restore must pass before a risk can be accepted');
  if (!acceptance) return result('NOT_RUN', 'APPROVAL', 'Residual risk awaits an explicit, backup-specific decision');
  const filled = v => typeof v === 'string' && v.trim().length > 0;
  const accepted = Array.isArray(acceptance.risks) ? [...acceptance.risks].sort() : [];
  const ok = acceptance.scope === 'residual-risk' && acceptance.criteriaVersion === 3 &&
    acceptance.backupId === backupId && acceptance.environment === environment &&
    filled(acceptance.approvedBy) && filled(acceptance.approvedAt) && filled(acceptance.mitigationRef) &&
    risks.length > 0 && risks.every(x => ACCEPTABLE_RISKS.includes(x)) &&
    JSON.stringify(accepted) === JSON.stringify([...risks].sort());
  return ok ? result('PASS', null, 'Residual risk accepted for this backup and environment only')
    : result('FAIL', 'APPROVAL', 'Acceptance does not match this backup, environment or risk list');
}

function writeFreeze(record, summaryFlag, criteriaVersion, backupId) {
  if (criteriaVersion !== undefined || record?.criteriaVersion !== undefined || backupId !== undefined) {
    if (criteriaVersion !== 2 || record?.criteriaVersion !== 2 || record.backupId !== backupId)
      return result('FAIL', 'EVIDENCE', 'Missing or mismatched backup ID or freeze criteria version');
    const { checks, passed } = assessFreeze(record);
    return { ...(passed ? result('PASS', null, 'V2 freeze verified')
      : result('FAIL', 'EVIDENCE', 'V2 freeze evidence incomplete or contradicted')), criteriaVersion, checks };
  }
  if (!record) {
    return summaryFlag === true
      ? result('INSUFFICIENT_EVIDENCE', 'EVIDENCE', 'Backup claims a freeze without independent records')
      : result('INSUFFICIENT_EVIDENCE', 'EVIDENCE', 'No write freeze record; identical listings alone are not a freeze');
  }
  const missing = FREEZE_STEPS.filter(step => record[step] !== true);
  if (missing.length) return result('FAIL', 'EVIDENCE', 'Freeze steps without evidence: ' + missing.join(', '));
  return result('PASS', null, 'All write paths blocked and quiescent for the whole backup window');
}

/** evidence = { guest: string[], summaryWriteFreeze, r2Source, auth, api, latestMigrations, writeFreeze } */
function evaluate(evidence = {}) {
  const g = parseGuest(evidence.guest || []);
  const checks = {
    fileIntegrity: fileIntegrity(g),
    postgresRestore: postgresRestore(g),
    schemaPrivilegeEquivalence: schemaPrivileges(g),
    r2Consistency: r2Consistency(g, evidence.r2Source),
    accountAuthentication: external(evidence.auth, 'Real login and token checks'),
    apiFunction: external(evidence.api, 'Worker HTTP flows'),
    latestMigrationCompatibility: external(evidence.latestMigrations, 'Latest main migrations'),
    writeFreezeConsistency: evidence.criteriaVersion === 3
      ? writeFreezeV3(evidence.writeFreeze, evidence.backupId, evidence.environment)
      : writeFreeze(evidence.writeFreeze, evidence.summaryWriteFreeze, evidence.criteriaVersion, evidence.backupId),
  };
  const integrityVerified = ['fileIntegrity', 'postgresRestore', 'schemaPrivilegeEquivalence', 'r2Consistency']
    .every(k => checks[k].status === 'PASS');
  const isolatedRestoreVerified = integrityVerified && ['accountAuthentication', 'apiFunction']
    .every(k => checks[k].status === 'PASS');
  checks.residualRiskAcceptance = riskAcceptance(checks.writeFreezeConsistency, evidence.riskAcceptance,
    evidence.backupId, evidence.environment, isolatedRestoreVerified && checks.latestMigrationCompatibility.status === 'PASS');
  const technical = Object.entries(checks).filter(([k]) => k !== 'residualRiskAcceptance').every(([, c]) => c.status === 'PASS');
  checks.serviceRecoverability = technical ? result('PASS', null, 'Every independent check passed')
    : result('NOT_RUN', 'EVIDENCE', 'Depends on every other check passing');
  // Deployment is a separate human decision. Restore evidence never authorizes it.
  checks.deploymentApproval = result('NOT_RUN', 'APPROVAL', 'Separate explicit user approval; not derived from restore evidence');

  const writeFreezeVerified = checks.writeFreezeConsistency.status === 'PASS';
  const restoreVerified = writeFreezeVerified && ['fileIntegrity', 'postgresRestore', 'schemaPrivilegeEquivalence',
    'r2Consistency', 'accountAuthentication', 'apiFunction'].every(k => checks[k].status === 'PASS');
  const canRestore = restoreVerified && checks.latestMigrationCompatibility.status === 'PASS' &&
    checks.serviceRecoverability.status === 'PASS';
  const controlledFreeze = checks.writeFreezeConsistency.criteriaVersion === 3 &&
    checks.writeFreezeConsistency.controlsPassed === true;
  const riskAccepted = checks.residualRiskAcceptance.status === 'PASS';
  const canRestoreWithRisk = !canRestore && controlledFreeze && riskAccepted && isolatedRestoreVerified &&
    checks.latestMigrationCompatibility.status === 'PASS';
  return {
    checks,
    approval: {
      WriteFreezeVerified: writeFreezeVerified,
      RestoreVerified: restoreVerified,
      CanRestore: canRestore,
      DeploymentAuthorized: false,
      // Separate states. None of them changes the meaning of the four flags above.
      BackupIntegrityVerified: integrityVerified,
      IsolatedRestoreVerified: isolatedRestoreVerified,
      ControlledFreezeVerified: controlledFreeze,
      ResidualRiskAccepted: riskAccepted,
      CanRestoreWithAcceptedRisk: canRestoreWithRisk,
      LimitedDeploymentAuthorized: false,
      BackupStatus: canRestore ? 'VERIFIED' : canRestoreWithRisk ? 'VERIFIED_WITH_ACCEPTED_RISK' : 'PRELIMINARY_ONLY',
    },
  };
}

if (require.main === module) {
  try {
    if (process.argv.length !== 3) throw Error('Usage: node scripts/backup-verification-status.cjs <evidence.json>');
    const evidence = JSON.parse(require('node:fs').readFileSync(process.argv[2], 'utf8'));
    const report = evaluate(evidence);
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.approval.CanRestore || report.approval.CanRestoreWithAcceptedRisk ? 0 : 2;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { evaluate, parseGuest, FREEZE_STEPS };

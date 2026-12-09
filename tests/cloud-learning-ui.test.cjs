'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

describe('cloud learning renderer client helpers and student workspace integration', () => {
  it('formats errors, autosave states, submission status, and filters hidden tests', async () => {
    const mod = await import('../src/shared/cloud-learning-client.mjs');

    assert.match(mod.formatLearningError({ issue: 'deadline_passed' }), /마감이 지났습니다/);
    assert.match(mod.formatLearningError({ issue: 'attempt_limit' }), /횟수를 모두/);
    assert.match(mod.formatLearningError({ code: 'network_unavailable' }), /오프라인 대기열/);
    assert.match(mod.formatLearningError({ code: 'gone' }), /종료되었거나/);
    assert.match(mod.formatLearningError({ code: 'forbidden' }), /접근 권한/);
    assert.match(mod.formatLearningError({ code: 'upstream_unavailable' }), /일시적으로 원활하지/);
    assert.match(mod.formatLearningError({ code: 'rate_limited' }), /요청이 많아/);

    assert.deepEqual(mod.describeAutosaveState({ status: 'conflict' }), { label: '클라우드 충돌', tone: 'warn' });
    assert.deepEqual(mod.describeAutosaveState({ status: 'conflict', conflictCount: 3 }), { label: '클라우드 충돌 (3문제)', tone: 'warn' });
    assert.deepEqual(mod.describeAutosaveState({ status: 'offline' }), { label: '오프라인 (로컬 저장됨)', tone: 'warn' });
    assert.deepEqual(mod.describeAutosaveState({ status: 'offline', pending: 2 }), { label: '오프라인 · 대기 2건', tone: 'warn' });
    assert.deepEqual(mod.describeAutosaveState({ status: 'access_changed' }), { label: '수업 상태 변경됨', tone: 'warn' });
    assert.deepEqual(mod.describeAutosaveState({ pending: 2 }), { label: '오프라인 대기 2건', tone: 'warn' });
    assert.deepEqual(mod.describeAutosaveState({ status: 'saved', draftRevision: 4 }), { label: '클라우드 저장됨 r4', tone: 'success' });

    const client = mod.createCloudLearningClient({ invoke: async (ch, p) => ({ ok: true, ch, p }) });
    const cmpRes = await client.compareConflict('e1', 'p1');
    assert.equal(cmpRes.ch, 'cloud:learning-compare-conflict');

    assert.equal(mod.describeSubmissionProblem({ visible: false }).canSubmit, false);
    assert.equal(mod.describeSubmissionProblem({ visible: true, isPastDue: true, hasOpenResubmission: false }).canSubmit, false);
    assert.equal(mod.describeSubmissionProblem({ visible: true, isPastDue: true, hasOpenResubmission: true }).canSubmit, true);

    const filtered = mod.filterPublicTests([
      { testRef: 'pub', visibility: 'public' },
      { testRef: 'hid', visibility: 'hidden' }
    ]);
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].testRef, 'pub');
  });

  it('keeps student.html CSP connect-src self untouched and wires cloud-learning in student-workspace.mjs', () => {
    const html = fs.readFileSync(path.resolve(__dirname, '../src/student.html'), 'utf8');
    assert.ok(html.includes("connect-src 'self'"));

    const ws = fs.readFileSync(path.resolve(__dirname, '../src/student-workspace.mjs'), 'utf8');
    assert.ok(ws.includes('cloud-learning-client.mjs'));
    assert.ok(ws.includes('cloud-learning-ui.mjs'));
    assert.ok(ws.includes('mountCloudLearningControls'));
    assert.ok(ws.includes('openMultiConflictResolveDialog'));
    assert.ok(ws.includes('openOnlineSubmitDialog'));
    assert.ok(ws.includes('openSubmissionHistoryDialog'));
    assert.ok(ws.includes('openAnnouncementsDialog'));
    assert.ok(ws.includes('recordAttempt'));
  });
});

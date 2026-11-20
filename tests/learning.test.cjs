'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createWorkspace, normalizeWorkspace } = require('../core/workspace.cjs');
const { newSession, updateCodes, availability, beginAttempt, finishAttempt, recoverPending, updateSession, feedback } = require('../core/learning.cjs');
const { LearningStore } = require('../core/learning-store.cjs');
const { createSubmission, readSubmission, restoreSubmission } = require('../core/submission.cjs');
function fixture() {
  const w = createWorkspace('학습'); w.settings = { progression: 'sequential', attemptLimit: 1, unlockOnExhaustion: true };
  w.lessons.push({ id: 'l', title: '기초', settings: {}, problems: [1, 2].map(i => ({ id: `p${i}`, title: `문제 ${i}`, description: '', type: 'console', points: 10, settings: {},
    files: [{ id: `f${i}`, path: 'Main.java', content: 'class Main {}', readOnly: false }], tests: [{ id: `t${i}`, type: 'console', visibility: 'public', weight: 1, required: true, input: '', expectedOutput: '' }] })) });
  return newSession({ id: 's', name: '학생', className: '1', number: '3' }, normalizeWorkspace(w), { id: 'd', contentHash: 'a'.repeat(64), metadata: { workspaceId: w.id, contentVersion: 1 } });
}
const result = (passed, infrastructure = false) => ({ passed, score: passed ? 10 : 0, infrastructure, details: [] });
test('중복 클릭 차단, 컴파일 오류 차감, 시스템 장애 및 강제 종료 복구', () => {
  const s = fixture(), attempt = beginAttempt(s, 'p1'); assert.equal(s.progress.p1.used, 1);
  assert.throws(() => beginAttempt(s, 'p1'), /이미/);
  finishAttempt(s, 'p1', attempt.id, result(false, true)); assert.equal(s.progress.p1.used, 0);
  const compile = beginAttempt(s, 'p1'); finishAttempt(s, 'p1', compile.id, result(false)); assert.equal(s.progress.p1.used, 1);
  assert.equal(s.progress.p2.unlocked, true);
  const other = fixture(); beginAttempt(other, 'p1'); recoverPending(other); assert.equal(other.progress.p1.used, 0);
});
test('추가 기회는 수정 이후 평생 최대 1회, 이미 열린 문제는 유지', () => {
  const s = fixture(), initial = beginAttempt(s, 'p1'); finishAttempt(s, 'p1', initial.id, result(true));
  updateCodes(s, { f1: 'class Main { int a; }' }); assert.equal(s.progress.p1.currentPassed, false); assert.equal(s.progress.p2.unlocked, true);
  assert.equal(availability(s, 'p1').bonus, true);
  const bonus = beginAttempt(s, 'p1'); finishAttempt(s, 'p1', bonus.id, result(true));
  updateCodes(s, { f1: 'class Main { int b; }' }); assert.equal(availability(s, 'p1').canCheck, false);
  assert.equal(s.progress.p1.attempts.length, 2);
});
test('잠긴 문제/읽기 전용 파일은 메인 데이터 경계에서 수정 차단', () => {
  const s = fixture(); assert.throws(() => updateCodes(s, { f2: 'changed' }), /잠긴/);
  s.workspace.lessons[0].problems[0].files[0].readOnly = true;
  assert.throws(() => updateCodes(s, { f1: 'changed' }), /읽기 전용/); assert.equal(s.codes.f1, 'class Main {}');
});
test('확인 횟수 0회와 해제 정책, 삭제·재추가 후 추가 기회 보존', () => {
  const s = fixture(), zero = structuredClone(s.workspace); zero.settings.attemptLimit = 0;
  assert.equal(newSession(s.profile, zero, s.distribution).progress.p2.unlocked, true);
  s.progress.p1.bonusUsed = true;
  const removed = structuredClone(s.workspace); removed.lessons[0].problems = removed.lessons[0].problems.filter(p => p.id !== 'p1');
  const updated = updateSession(s, removed, s.distribution);
  assert.equal(updateSession(updated, s.workspace, s.distribution).progress.p1.bonusUsed, true);
});
test('수업 업데이트는 수정 코드·접근권·추가 기회를 보존하고 충돌 표시', () => {
  const s = fixture(); s.progress.p1.bonusUsed = true; s.progress.p2.unlocked = true;
  updateCodes(s, { f1: 'student code' });
  const next = structuredClone(s.workspace); next.lessons[0].problems[0].files[0].content = 'new starter'; next.lessons[0].problems.reverse();
  const updated = updateSession(s, next, { ...s.distribution, id: 'd2' });
  assert.equal(updated.codes.f1, 'student code'); assert.equal(updated.conflicts.length, 1); assert.equal(updated.progress.p1.bonusUsed, true); assert.equal(updated.progress.p2.unlocked, true);
  next.lessons[0].problems = next.lessons[0].problems.filter(p => p.id !== 'p1');
  assert.ok(updateSession(updated, next, s.distribution).archived.some(a => a.problem?.id === 'p1'));
});
test('전체 최신 코드를 제출·복원하고 과거 결과로 추가 기회를 재생성할 수 없음', async () => {
  const s = fixture(), first = beginAttempt(s, 'p1'); finishAttempt(s, 'p1', first.id, result(true));
  const beforeBonus = await readSubmission((await createSubmission(s)).buffer);
  updateCodes(s, { f1: 'latest code', f2: 'second code' }); const bonus = beginAttempt(s, 'p1'); finishAttempt(s, 'p1', bonus.id, result(false));
  const latest = await readSubmission((await createSubmission(s)).buffer);
  assert.equal(latest.session.codes.f1, 'latest code'); assert.equal(latest.session.codes.f2, 'second code');
  assert.equal(restoreSubmission(s, beforeBonus.session).progress.p1.bonusUsed, true);
});
test('프로필별 저장 분리와 데이터 교체 전 복원 지점 보존', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-learning-')); const store = new LearningStore(path.join(dir, 'learn.db'));
  t.after(() => { store.close(); if (!path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('경로 오류'); fs.rmSync(dir, { recursive: true, force: true }); });
  const a = store.addProfile({ name: '동명', className: '1', number: '1' }), b = store.addProfile({ name: '동명', className: '1', number: '2' });
  const s = fixture(); s.profile = a; store.put(s); const second = structuredClone(s); second.profile = b; second.codes.f1 = '다른 코드'; store.put(second);
  assert.equal(store.get(a.id, s.workspace.id).codes.f1, 'class Main {}');
  s.codes.f1 = '복원 데이터'; store.replace(s, 'restore'); assert.equal(store.history(a.id, s.workspace.id).length, 1);
  const snapshot = store.snapshotSession(store.history(a.id, s.workspace.id)[0].id, a.id, s.workspace.id); assert.equal(snapshot.codes.f1, 'class Main {}');
  store.deleteProfile(a.id); assert.equal(store.get(a.id, s.workspace.id), null); assert.equal(store.history(a.id, s.workspace.id).length, 0);
  assert.equal(store.get(b.id, s.workspace.id).codes.f1, '다른 코드');
});
test('피드백 수준은 비공개 테스트와 기대값을 노출하지 않음', () => {
  const grade = { score: 10, passed: true, details: [{ visibility: 'private', stdout: 'secret' }, { visibility: 'public', stage: 'run', stdout: 'actual', expectedOutput: 'expected' }] };
  assert.equal(feedback(grade, 'full').details.length, 1); assert.equal(feedback(grade, 'minimal').score, undefined);
  assert.equal(feedback(grade, 'detailed').details[0].expectedOutput, undefined);
});

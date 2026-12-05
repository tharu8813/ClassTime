'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createWorkspace, normalizeWorkspace } = require('../core/workspace.cjs');
const { reopenProblem, newSession, updateCodes, availability, beginAttempt, finishAttempt, recoverPending, updateSession, feedback } = require('../core/learning.cjs');
const { LearningStore } = require('../core/learning-store.cjs');
const { createSubmission, readSubmission, restoreSubmission } = require('../core/submission.cjs');
function fixture() {
  const w = createWorkspace('학습'); w.settings = { progression: 'sequential', attemptLimit: 1, unlockOnExhaustion: true };
  w.lessons.push({ id: 'l', title: '기초', settings: {}, problems: [1, 2].map(i => ({ id: `p${i}`, title: `문제 ${i}`, description: '', type: 'console', points: 10, settings: {},
    files: [{ id: `f${i}`, path: 'Main.java', content: 'class Main {}', readOnly: false }], tests: [{ id: `t${i}`, type: 'console', weight: 1, required: true, input: '', expectedOutput: '' }] })) });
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
test('기본 피드백은 테스트별 출력을 보여주고, 최소만 점수와 실행 결과를 숨긴다', () => {
  const grade = { score: 10, passed: true, details: [{ stage: 'run', stdout: 'first' }, { stage: 'run', stdout: 'actual', expectedOutput: 'expected' }] };
  assert.equal(feedback(grade, 'full').details.length, 2); assert.equal(feedback(grade, 'full').details[1].expectedOutput, 'expected');
  assert.equal(feedback(grade, 'detailed').details[1].expectedOutput, 'expected');
  assert.equal(feedback(grade, 'basic').details[1].stdout, 'actual'); assert.equal(feedback(grade, 'basic').details[1].expectedOutput, 'expected');
  assert.equal(feedback(grade, 'minimal').score, undefined); assert.equal(feedback(grade, 'minimal').details.length, 0);
});

test('상속된 채점 정책·배점·유형 변경은 재확인하되 접근권과 과거 정답은 유지한다', () => {
  for (const change of [
    w => { w.settings.passPercent = 80; },
    w => { w.lessons[0].settings.comparison = 'whitespace'; },
    w => { w.lessons[0].problems[0].settings.javaVersion = 21; },
    w => { w.lessons[0].problems[0].points = 20; },
    w => { w.lessons[0].problems[0].type = 'method'; }
  ]) {
    const s = fixture(), attempt = beginAttempt(s, 'p1'); finishAttempt(s, 'p1', attempt.id, result(true));
    const w = structuredClone(s.workspace); change(w);
    const updated = updateSession(s, w, s.distribution);
    assert.equal(updated.progress.p1.currentPassed, false);
    assert.equal(updated.progress.p1.needsCheck, true);
    assert.equal(updated.progress.p1.everPassed, true);
    assert.equal(updated.progress.p1.bestScore, 10);
    assert.equal(updated.progress.p2.unlocked, true);
    assert.deepEqual(updated.progress.p1.attempts, s.progress.p1.attempts);
  }
});

test('설명·진행 설정 변경과 문제에서 덮어쓴 상위 설정 변경은 정답을 해제하지 않는다', () => {
  const s = fixture(); s.workspace.lessons[0].problems[0].settings.passPercent = 100;
  const attempt = beginAttempt(s, 'p1'); finishAttempt(s, 'p1', attempt.id, result(true));
  const w = structuredClone(s.workspace); w.settings.passPercent = 80; w.settings.feedback = 'full';
  w.settings.attemptLimit = 5; w.lessons[0].problems[0].description = '설명 수정';
  assert.equal(updateSession(s, w, s.distribution).progress.p1.currentPassed, true);
});

test('연결된 JAR 내용 변경은 현재 정답을 해제한다', () => {
  const s = fixture();
  s.workspace.libraries = [{ id: 'lib', name: 'helper.jar', data: Buffer.from([80, 75, 3, 4]).toString('base64') }];
  s.workspace.lessons[0].problems[0].libraryIds = ['lib']; s.workspace = normalizeWorkspace(s.workspace);
  const attempt = beginAttempt(s, 'p1'); finishAttempt(s, 'p1', attempt.id, result(true));
  const w = structuredClone(s.workspace); w.libraries[0].data = Buffer.from([80, 75, 3, 4, 1]).toString('base64');
  assert.equal(updateSession(s, w, s.distribution).progress.p1.currentPassed, false);
});

test('삭제된 문제의 추가 확인 사용 기록은 과거 제출 복원과 재추가 후에도 유지한다', () => {
  const s = fixture();
  const without = structuredClone(s.workspace); without.lessons[0].problems.shift();
  const imported = updateSession(s, without, { ...s.distribution, id: 'd2' });
  s.progress.p1.bonusUsed = true;
  const existing = updateSession(s, without, imported.distribution);
  const restored = restoreSubmission(existing, imported);
  assert.equal(updateSession(restored, s.workspace, s.distribution).progress.p1.bonusUsed, true);
});

test('다른 버전 결과 복원은 현재 정책·새 문제를 적용하고 코드·충돌·삭제 기록·추가 기회를 보존한다', async () => {
  const old = fixture(), attempt = beginAttempt(old, 'p1'); finishAttempt(old, 'p1', attempt.id, result(true));
  updateCodes(old, { f1: 'class Main { int student; }' });
  const submitted = (await readSubmission((await createSubmission(old)).buffer)).session;
  const w = structuredClone(old.workspace);
  w.settings.passPercent = 80;
  w.lessons[0].problems[0].files[0].content = 'class Main { int teacher; }';
  w.lessons[0].problems[0].files[0].readOnly = true;
  w.lessons[0].problems.splice(1, 1, { ...structuredClone(w.lessons[0].problems[0]), id: 'p3',
    files: [{ id: 'f3', path: 'Main.java', content: 'class Main {}', readOnly: false }], tests: [] });
  const current = updateSession(old, w, { ...old.distribution, id: 'd2', contentHash: 'b'.repeat(64), metadata: { contentVersion: 2 } });
  current.progress.p1.bonusUsed = true;
  const before = JSON.stringify(current), restored = restoreSubmission(current, submitted);
  assert.equal(restored.distribution.id, 'd2');
  assert.deepEqual(restored.workspace, current.workspace);
  assert.equal(restored.codes.f1, submitted.codes.f1);
  assert.equal(restored.codes.f3, 'class Main {}');
  assert.equal(restored.progress.p1.bonusUsed, true);
  assert.equal(restored.progress.p1.needsCheck, true);
  assert.equal(restored.progress.p2, undefined);
  assert.ok(restored.archived.some(item => item.problem?.id === 'p2'));
  assert.ok(restored.conflicts.some(item => item.fileId === 'f1'));
  assert.deepEqual(restored.missingLibraries, []);
  assert.equal(JSON.stringify(current), before);
  assert.throws(() => updateCodes(restored, { f1: 'overwrite' }), /읽기 전용/);
  const other = structuredClone(current); other.workspace.id = 'other';
  assert.throws(() => restoreSubmission(other, submitted), /워크스페이스/);
});

test('자유 진행으로 업데이트하면 이전에 잠긴 문제도 열린다', () => {
  const session = fixture();
  const incoming = structuredClone(session.workspace);
  incoming.settings.progression = 'free';
  assert.equal(session.progress.p2.unlocked, false);
  assert.equal(updateSession(session, incoming, session.distribution).progress.p2.unlocked, true);
});

test('외부 프로젝트의 필수 소스가 사라지면 최근 통과가 무효화된다', () => {
  const { applyProjectScan } = require('../core/learning.cjs');
  const session = fixture();
  finishAttempt(session, 'p1', beginAttempt(session, 'p1').id, result(true));
  applyProjectScan(session, 'p1', { codes: {}, snapshot: { files: [], missing: ['src/Main.java'] } });
  assert.equal(session.progress.p1.currentPassed, false);
  assert.equal(session.progress.p1.needsCheck, true);
});

test('문제 재풀이: 코드 유지 해제, 시작 코드 복원, 사용한 횟수 및 다른 문제 보존', () => {
  const s = fixture();
  updateCodes(s, { f1: 'student solution' });
  const attempt = beginAttempt(s, 'p1');
  assert.throws(() => reopenProblem(s, 'p1', true), /정답 확인 중/);
  finishAttempt(s, 'p1', attempt.id, result(true));
  updateCodes(s, { f2: 'other solution' });
  reopenProblem(s, 'p1', false);
  assert.equal(s.codes.f1, 'student solution');
  assert.equal(s.progress.p1.currentPassed, false);
  assert.equal(s.progress.p1.used, 1);
  assert.equal(s.progress.p1.everPassed, true);
  const bonus = (updateCodes(s, { f1: 'second solution' }), beginAttempt(s, 'p1'));
  finishAttempt(s, 'p1', bonus.id, result(true));
  reopenProblem(s, 'p1', true);
  assert.equal(s.codes.f1, 'class Main {}');
  assert.equal(s.codes.f2, 'other solution');
  assert.equal(s.progress.p2.unlocked, true);
  assert.equal(s.progress.p1.bonusUsed, true);
  assert.equal(s.progress.p1.attempts.length, 2);
  assert.equal(availability(s, 'p1').canCheck, false);
});

'use strict';
// Phase 6C runner: R2 submission → verifySubmission input, single-problem authority, GradingRunCreate mapping.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createWorkspace, normalizeWorkspace } = require('../core/workspace.cjs');
const { answerFileId } = require('../core/quiz.cjs');
const { buildSubmission, scopeAuthority, findProblem, limitedKind, toGradingRun, summarizeVerification } = require('../electron/cloud/grading/runner.cjs');

function workspace() {
  const w = createWorkspace('러너');
  w.lessons.push({ id: 'L1', title: '1', settings: {}, problems: [
    { id: 'code1', title: '코드', description: '', type: 'console', points: 10, settings: { language: 'java' },
      tests: [{ id: 'pub', type: 'console', input: '', expectedOutput: 'a', weight: 3, required: true },
        { id: 'sec', type: 'console', input: '', expectedOutput: 'b', weight: 1, required: true, officialOnly: true }],
      files: [{ id: 'main', path: 'Main.java', content: 'class Main {}', readOnly: false }, { id: 'lib', path: 'Lib.java', content: 'class Lib {}', readOnly: true }] },
    { id: 'quiz1', title: '퀴즈', description: '', type: 'short', points: 5, settings: {}, files: [], tests: [], quiz: { answers: ['x'] } },
    { id: 'swing1', title: '스윙', description: '', type: 'console', points: 5, settings: { language: 'java' },
      externalIde: { enabled: true, java: { projectType: 'swing' } }, files: [{ id: 's', path: 'App.java', content: 'class App {}', readOnly: false }], tests: [] }
  ] });
  w.lessons.push({ id: 'L2', title: '2', settings: {}, problems: [] });
  return normalizeWorkspace(w);
}

test('buildSubmission은 파일 ID 우선, 경로 보조로 교사 원본 파일에 매핑하고 학생 추가 파일·퀴즈 답안을 세션에 넣는다', () => {
  const w = workspace();
  const { problem } = findProblem(w, ['code1']);
  const sub = buildSubmission({ submissionId: 's1', snapshotId: 'snap', problem, manifest: {
    sourceEdits: {}, studentProject: { files: [{ id: 'added', path: 'Extra.java' }], folders: [] }
  }, files: [
    { fileId: 'main', path: 'Main.java', content: 'A' },
    { fileId: 'cloud-uuid-for-lib', path: 'Lib.java', content: 'class Lib {}' },
    { fileId: null, path: 'Extra.java', content: 'class Extra {}', origin: 'student' }
  ] });
  assert.deepEqual(sub.session.codes, { main: 'A', lib: 'class Lib {}', added: 'class Extra {}' });
  assert.equal(sub.manifest.metadata.distributionId, 'snap');
  assert.deepEqual(sub.session.progress, {}, 'student attempt history is never trusted');
  assert.deepEqual(Object.keys(sub.session.studentProject), ['code1']);

  const quiz = findProblem(w, ['quiz1']).problem;
  const q = buildSubmission({ submissionId: 's2', snapshotId: null, problem: quiz, manifest: { quizAnswer: { values: ['x'] } }, files: [] });
  assert.equal(q.session.codes[answerFileId(quiz)], JSON.stringify({ values: ['x'] }));
});

test('scopeAuthority는 제출 문제 하나만 남기고 findProblem은 클라우드 ID·legacyId 후보를 순서대로 찾는다', () => {
  const w = workspace();
  const found = findProblem(w, [null, 'missing', 'quiz1']);
  assert.equal(found.problem.id, 'quiz1');
  const scoped = scopeAuthority(w, found.lesson, found.problem);
  assert.equal(scoped.lessons.length, 1);
  assert.deepEqual(scoped.lessons[0].problems.map(p => p.id), ['quiz1']);
  assert.equal(w.lessons[0].problems.length, 3, 'original authority is not mutated');
  assert.equal(findProblem(w, ['nope']), null);
});

test('limitedKind는 Eclipse Swing·Visual Studio·DB 외부 문제만 제한 격리로 분류한다', () => {
  const w = workspace();
  const l = w.lessons[0];
  assert.equal(limitedKind(w, l, l.problems[0]), null);
  assert.equal(limitedKind(w, l, l.problems[1]), null);
  assert.deepEqual(limitedKind(w, l, l.problems[2]), { kind: 'eclipse', gui: true, engine: null });
});

test('toGradingRun은 officialOnly 테스트를 hidden으로, 배점을 가중치로 나누고 실패 실행은 공식 성적으로 기록하지 않는다', () => {
  const w = workspace();
  const { problem } = findProblem(w, ['code1']);
  const verified = { status: 'verified', score: 7.5, problems: [{ state: 'wrong', maxScore: 10, score: 7.5,
    result: { details: [{ id: 'pub', passed: true, durationMs: 12.4 }, { id: 'sec', passed: false }] } }] };
  const run = toGradingRun(verified, problem, { engineVersion: 'classtime-core/2.0.1' });
  assert.equal(run.outcome, 'completed');
  assert.equal(run.score, 7.5);
  assert.equal(run.passed, false);
  assert.equal(run.recordAsOfficialGrade, true);
  assert.deepEqual(run.tests, [
    { testRef: 'pub', visibility: 'public', outcome: 'passed', earnedPoints: 7.5, maxPoints: 7.5, durationMs: 12 },
    { testRef: 'sec', visibility: 'hidden', outcome: 'failed', earnedPoints: 0, maxPoints: 2.5 }
  ]);
  const failed = toGradingRun({ status: 'unavailable', score: null, problems: [{ state: 'error', maxScore: 10, error: '격리 없음', result: { details: [{ id: 'pub', error: 'x' }] } }] }, problem);
  assert.equal(failed.outcome, 'failed');
  assert.equal(failed.score, null);
  assert.equal(failed.recordAsOfficialGrade, false);
  assert.equal(failed.tests[0].outcome, 'error');
  assert.equal(failed.tests[1].outcome, 'skipped');
  assert.deepEqual(summarizeVerification({ status: 'unavailable', score: null, problems: [{ state: 'error', maxScore: 10, error: '격리 없음' }] }),
    { status: 'unavailable', score: null, maxScore: 10, state: 'error', error: '격리 없음' });
});

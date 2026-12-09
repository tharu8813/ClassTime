'use strict';
// Phase 6D: teacher-PC official re-grading of downloaded online submissions must stay inside
// withOfficialGrading + ClassTimeSandbox.exe (AppContainer). There is no unisolated host fallback:
// a missing helper, cancellation or an infrastructure failure leaves the score open (null), never 0.
// Phase 6C's batch grader calls exactly these functions (CLOUD_LEARNING_GRADING_IPC.md 3).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os'), path = require('node:path');
const { createWorkspace, normalizeWorkspace } = require('../core/workspace.cjs');
const { newSession, updateCodes } = require('../core/learning.cjs');
const { verifySubmission } = require('../core/gradebook.cjs');
const { withOfficialGrading, isOfficialGrading, assertOfficialIsolation, withExternalGrading } = require('../core/official-security.cjs');
const { executeLearningProblem } = require('../core/runtime/problem-execution.cjs');

function fixture(language = 'python') {
  const w = createWorkspace('6D 격리 수업');
  w.lessons.push({ id: 'l', title: '수업', settings: {}, problems: [{
    id: 'p', title: '콘솔', description: '', type: 'console', points: 10, settings: { language },
    files: [{ id: 'f', path: language === 'java' ? 'Main.java' : 'main.py', content: 'starter', readOnly: false }],
    tests: [{ id: 't', type: 'console', weight: 1, required: true, input: '', expectedOutput: 'ok' }],
  }] });
  const authority = normalizeWorkspace(w);
  const session = newSession({ id: 's', name: '가상 학생', className: '1', number: '1' }, authority,
    { id: 'd', contentHash: 'a'.repeat(64), metadata: { workspaceId: authority.id, contentVersion: 1 } });
  updateCodes(session, { f: 'print("ok")' });
  return { authority, submission: { id: 'online-sub', session, manifest: { metadata: { distributionId: 'd' } } } };
}

for (const language of ['python', 'java']) {
  test(`공식 재채점(${language})은 샌드박스 도우미가 없으면 비격리 실행 없이 채점 불가로 남김`, async () => {
    const { authority, submission } = fixture(language);
    const missing = { sandboxHelper: path.join(os.tmpdir(), 'ct-6d-missing', 'ClassTimeSandbox.exe'), sandboxRoot: os.tmpdir() };
    for (const toolchains of [{}, missing]) {
      // Default judge = the real core/runtime/judge.cjs path; it must refuse before starting any process.
      const verification = await withOfficialGrading(() => verifySubmission(submission, authority, { toolchains }));
      assert.equal(verification.status, 'unavailable');
      assert.equal(verification.score, null);
      assert.equal(verification.problems[0].state, 'error');
      assert.equal(verification.problems[0].score, null);
      assert.match(verification.problems[0].error, /AppContainer/);
    }
  });
}

test('학생 정답 확인(학습용)은 공식 채점 범위 밖에서 실행되어 공식 경계와 섞이지 않음', async () => {
  const { authority } = fixture();
  let observed;
  const result = await executeLearningProblem({ workspace: authority, problem: authority.lessons[0].problems[0], files: [], settings: { language: 'python' },
    toolchains: {}, checking: true, runners: { judge: async () => { observed = isOfficialGrading(); return { passed: true, score: 10, details: [] }; } } });
  assert.equal(observed, false);
  assert.equal(result.score, 10);
});

test('일괄 재채점 취소·인프라 오류는 0점이 아니라 채점 불가로 기록', async () => {
  const items = [fixture(), fixture(), fixture()];
  const controller = new AbortController();
  let calls = 0;
  const judge = async () => {
    calls++;
    assert.equal(isOfficialGrading(), true);
    if (calls === 1) return { available: true, passed: true, score: 10, details: [] };
    controller.abort();
    return { available: true, passed: false, score: 0, details: [{ canceled: true }] };
  };
  const results = await withOfficialGrading(async () => {
    const out = [];
    for (const { authority, submission } of items) out.push(await verifySubmission(submission, authority, { judge, signal: controller.signal }));
    return out;
  });
  assert.equal(results[0].score, 10);
  for (const later of results.slice(1)) {
    assert.equal(later.status, 'unavailable');
    assert.equal(later.score, null);
    assert.match(later.problems[0].error, /취소/);
  }
  assert.equal(calls, 2, '취소 이후 제출은 실행하지 않음');

  const { authority, submission } = fixture();
  const broken = await withOfficialGrading(() => verifySubmission(submission, authority,
    { judge: async () => ({ infrastructure: true, available: false, score: 0, error: '샌드박스 시작 실패', details: [] }) }));
  assert.equal(broken.score, null);
  assert.equal(broken.problems[0].state, 'error');
});

test('제한 격리(화면 앱·C# 빌드·DB) 공식 채점은 교사 승인 없이는 실행하지 않음', async () => {
  const toolchains = {};
  const run = async (confirmation, options) => {
    let executed = false, asked = 0;
    const promise = withOfficialGrading(() => withExternalGrading({ toolchains, problem: {}, ...options }, async () => {
      executed = true;
      assert.doesNotThrow(() => assertOfficialIsolation('lowintegrity'));
      return 'graded';
    }), { confirmLimitedExternal: async () => { asked++; return confirmation; } });
    return { promise, state: () => ({ executed, asked }) };
  };
  if (process.platform !== 'win32') {
    // Without the Windows helper even the external path is refused before confirmation.
    const { promise, state } = await run(true, { kind: 'visualstudio', gui: true });
    await assert.rejects(promise, /공식 채점 보안 정책/);
    assert.equal(state().executed, false);
    return;
  }
  const fs = require('node:fs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-6d-helper-'));
  const helper = path.join(dir, 'ClassTimeSandbox.exe');
  fs.writeFileSync(helper, '');
  Object.assign(toolchains, { sandboxHelper: helper, sandboxRoot: dir });
  try {
    for (const options of [{ kind: 'visualstudio' }, { kind: 'eclipse', gui: true }]) {
      const denied = await run(false, options);
      await assert.rejects(denied.promise, /승인하지 않았습니다/);
      assert.deepEqual(denied.state(), { executed: false, asked: 1 });
      const approved = await run(true, options);
      assert.equal(await approved.promise, 'graded');
      assert.deepEqual(approved.state(), { executed: true, asked: 1 });
    }
    // Console Eclipse is fully isolated: no confirmation, and low-integrity execution stays forbidden.
    let lowAllowed;
    await withOfficialGrading(() => withExternalGrading({ kind: 'eclipse', toolchains, problem: {} }, async () => {
      try { assertOfficialIsolation('lowintegrity'); lowAllowed = true; } catch { lowAllowed = false; }
    }), { confirmLimitedExternal: async () => assert.fail('완전 격리 문제는 승인을 묻지 않음') });
    assert.equal(lowAllowed, false);
    // Interactive or injected external runs are never official.
    for (const flag of [{ interactive: true }, { injected: true }]) {
      await assert.rejects(withOfficialGrading(() => withExternalGrading({ kind: 'eclipse', toolchains, problem: {}, ...flag }, async () => 'x')), /네이티브 보호 경로/);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

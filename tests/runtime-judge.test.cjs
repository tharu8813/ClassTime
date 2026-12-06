'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { judge } = require('../core/runtime/judge.cjs');
const { createWorkspace, normalizeWorkspace } = require('../core/workspace.cjs');
const { createDistribution, readDistribution } = require('../core/package-engine.cjs');
const { verifySubmission } = require('../core/gradebook.cjs');

const file = { id: 'main', path: 'main.py', content: 'def solve(): return "한글"', readOnly: false };
const consoleCase = { id: 'console', type: 'console', weight: 1, required: false, input: '123', expectedOutput: 'ok' };
const methodCase = { id: 'method', type: 'method', weight: 2, required: true,
  className: 'main', methodName: 'solve', arguments: [], expected: '한글', isStatic: true };
const unittestCase = { id: 'unittest', type: 'unittest', weight: 2, required: true, source: 'import unittest' };
const ok = stdout => ({ exitCode: 0, stdout, stderr: '' });

test('Python 일괄 채점: 소스 복원, 출력 비교·배점, 메서드 인수와 unittest', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-judge-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const settings = { language: 'python', comparison: 'trim-lines', partialCredit: true, passPercent: 75, timeLimitMs: 800, memoryMb: 64 };
  const seen = [];
  const batch = async options => {
    const { args, cwd, input, limit, memoryMb } = options;
    if (args.includes('-c')) return ok('');
    seen.push(cwd);
    assert.equal(await fs.readFile(path.join(cwd, 'main.py'), 'utf8'), file.content);
    assert.equal(limit, 800);
    assert.equal(memoryMb, 576);
    if (args.at(-1).endsWith('main.py')) {
      assert.equal(input, consoleCase.input);
      await fs.writeFile(path.join(cwd, 'main.py'), '# write stays in this case');
      return ok('incorrect\n');
    }
    const token = args.find(arg => arg.startsWith('@@CT-'));
    if (args.includes('method')) {
      assert.deepEqual(JSON.parse(input), { module: 'main', className: 'main', methodName: 'solve', arguments: [], isStatic: true });
      assert.ok(await fs.stat(args[4]));
      return ok('extra output\n' + token + JSON.stringify({ value: '한글' }) + '\n');
    }
    assert.equal(input, '');
    assert.equal(await fs.readFile(args.at(-1), 'utf8'), unittestCase.source);
    return ok(token + JSON.stringify({ passed: true }) + '\n');
  };
  const checked = await judge({ settings, files: [file], problem: { points: 10 }, tests: [consoleCase, methodCase, unittestCase],
    toolchains: { python: root, sandboxHelper: 'mock', selected: { python: { id: 'test-toolchain' } } } }, { batch });
  assert.equal(seen.length, 3);
  assert.equal(checked.passed, true);
  assert.equal(checked.score, 8);
  assert.equal(checked.runtime.toolchainId, 'test-toolchain');
  assert.deepEqual(checked.details.map(item => [item.id, item.passed, 'visibility' in item]), [['console', false, false], ['method', true, false], ['unittest', true, false]]);
  assert.equal(checked.details[1].stdout, 'extra output\n');
  await assert.rejects(fs.access(seen[0]), { code: 'ENOENT' });
});

test('Python 공식 채점은 교사 배포 테스트 전체와 교사 배포 실행 환경을 사용', async () => {
  const workspace = createWorkspace();
  workspace.lessons = [{ id: 'lesson', title: 'Python', settings: { language: 'python' },
    problems: [{ id: 'problem', title: '테스트', description: '', type: 'class', points: 10, files: [file], tests: [methodCase, unittestCase] }] }];
  const authority = normalizeWorkspace(workspace);
  const deployment = await createDistribution(authority);
  const delivered = await readDistribution(deployment.buffer);
  assert.deepEqual(delivered.workspace.lessons[0].problems[0].tests.map(t => t.id), ['method', 'unittest']);
  const previous = { language: 'python', version: '3.14.1', toolchainId: 'student-runtime' };
  const submission = { id: 'submission', manifest: deployment.manifest, session: { codes: { main: file.content },
    progress: { problem: { attempts: [{ status: 'finished', result: { runtime: previous } }] } } } };
  const selectForGrading = async (language, runtime) => {
    assert.equal(language, 'python');
    assert.deepEqual(runtime, { version: '3.14.2' });
    return { id: 'teacher-runtime', version: '3.14.2', root: 'python-root' };
  };
  const grade = async ({ tests, files, toolchains }) => {
    assert.deepEqual(tests.map(t => t.id), ['method', 'unittest']);
    assert.equal(files[0].content, file.content);
    assert.equal(toolchains.python, 'python-root');
    return { available: true, score: 10, runtime: { language: 'python', isolated: true, platform: process.platform,
      version: toolchains.selected.python.version, toolchainId: toolchains.selected.python.id } };
  };
  const verified = await verifySubmission(submission, authority, { toolchains: { selectForGrading }, judge: grade, gradingToolchains: [{ language: 'python', version: '3.14.2' }] });
  assert.equal(verified.status, 'verified');
  assert.equal(verified.score, 10);
  assert.equal(verified.runtime.environmentChanged, true);
  assert.equal(verified.runtime.environments[0].version, '3.14.2');
  const mismatch = await verifySubmission(submission, authority, { toolchains: { selectForGrading: async () => ({ id: 'nearby', version: '3.14.2', root: 'python-root' }) },
    judge: async () => assert.fail('다른 버전으로 채점하면 안 됩니다.'), gradingToolchains: [{ language: 'python', version: '3.14.0' }] });
  assert.equal(mismatch.status, 'unavailable');
  assert.equal(mismatch.score, null);
  const legacy = await verifySubmission(submission, authority, { toolchains: { selectForGrading: () => { throw new Error('학생 기록으로 선택하면 안 됩니다.'); } },
    judge: async () => ({ available: true, score: 10 }) });
  assert.equal(legacy.status, 'verified');
});

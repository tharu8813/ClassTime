'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { judge, runProblem } = require('../core/runtime/judge.cjs');
const { executeProblem, executeLearningProblem } = require('../core/runtime/problem-execution.cjs');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-role-matrix-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const touch = async (relative, content = '') => {
    const target = path.join(root, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content);
  };
  const ext = process.platform === 'win32' ? '.exe' : '';
  await touch('python/include/patchlevel.h', '#define PY_VERSION "3.14.0"');
  await touch('python/python' + ext);
  await touch('python/Lib/encodings/__init__.py');
  for (const name of ['gcc', 'g++', 'as', 'ld']) await touch('gcc/bin/' + name + ext);
  await touch('gcc/lib/gcc/x86_64-test/14.2.0/version');
  await touch('dotnet/dotnet' + ext);
  await touch('dotnet/sdk/8.0.100/dotnet.dll');
  await touch('dotnet/sdk/8.0.100/dotnet.runtimeconfig.json', JSON.stringify({ runtimeOptions: { framework: { name: 'Microsoft.NETCore.App', version: '8.0.0' } } }));
  await touch('dotnet/shared/Microsoft.NETCore.App/8.0.0/runtime');
  await touch('dotnet/packs/Microsoft.NETCore.App.Ref/8.0.0/ref/net8.0/System.Runtime.dll');
  await touch('dotnet/host/fxr/8.0.0/host');
  return { python: path.join(root, 'python'), c: path.join(root, 'gcc'), csharp: path.join(root, 'dotnet'), sandboxHelper: 'injected-test-helper' };
}

test('teacher, student and preview share the actual batch dispatch, scoring and work-copy lifecycle', { timeout: 20000 }, async t => {
  const toolchains = await fixture(t);
  for (const [language, filename] of [['python', 'main.py'], ['csharp', 'Program.cs'], ['c', 'main.c'], ['cpp', 'main.cpp']]) {
    const calls = [], workFolders = [];
    const batch = async options => {
      calls.push(options);
      assert.equal(options.helper, toolchains.sandboxHelper);
      const compile = options.limit === 60000;
      assert.equal(await fs.readFile(path.join(options.cwd, filename), 'utf8'), 'source');
      if (compile) return { exitCode: 0, stdout: '', stderr: '' };
      // Every scored test receives a fresh copy, even if the previous program wrote files.
      if (path.basename(options.cwd) === 'test') {
        await assert.rejects(fs.stat(path.join(options.cwd, 'side-effect.txt')), { code: 'ENOENT' });
        await fs.writeFile(path.join(options.cwd, 'side-effect.txt'), 'created');
      }
      workFolders.push(options.cwd);
      return { exitCode: 0, stdout: options.input === 'one' ? 'correct \r\n' : 'wrong', stderr: '' };
    };
    const runners = { judge: options => judge(options, { batch }), runProblem: options => runProblem(options, { batch }) };
    const problem = { points: 20, libraryIds: [], tests: [
      { id: 'one', type: 'console', input: 'one', expectedOutput: 'correct', weight: 1, required: true },
      { id: 'two', type: 'console', input: 'two', expectedOutput: 'correct', weight: 3, required: false }
    ] };
    const options = { workspace: { libraries: [] }, problem, files: [{ path: filename, content: 'source' }],
      settings: { language, comparison: 'trim-lines', timeLimitMs: 5000, memoryMb: 128, partialCredit: true, passPercent: 25 }, toolchains, checking: true, runners };
    const teacher = await executeProblem(options);
    const student = await executeLearningProblem(options);
    const preview = await executeLearningProblem(options);
    const verdict = result => ({ passed: result.passed, score: result.score, available: result.available, details: result.details.map(d => [d.id, d.stage, d.passed]) });
    const expected = { passed: true, score: 5, available: true, details: [['one', 'run', true], ['two', 'run', false]] };
    for (const result of [teacher, student, preview]) assert.deepEqual(verdict(result), expected, language);
    const manual = await executeProblem({ ...options, checking: false, input: 'one' });
    assert.equal(manual.stage, 'run');
    assert.equal(manual.stdout, 'correct \r\n');
    assert.equal(calls.filter(c => c.limit === 60000).length, 4);
    for (const work of workFolders) await assert.rejects(fs.stat(work), { code: 'ENOENT' });
  }
});

test('Phase 2 public practice, teacher reference preflight and official regrade use the same batch engine with different authoritative test sets', { timeout: 15000 }, async t => {
  const { createWorkspace, normalizeWorkspace, resolveSettings } = require('../core/workspace.cjs');
  const { createDistribution, readDistribution } = require('../core/package-engine.cjs');
  const { validateReferences } = require('../core/reference-preflight.cjs');
  const { verifySubmission } = require('../core/gradebook.cjs');
  const toolchains = await fixture(t);
  const raw = createWorkspace('공통 채점 통합');
  raw.lessons = [{ id: 'lesson', title: '수업', settings: { language: 'python', partialCredit: true, passPercent: 100, comparison: 'trim-lines', timeLimitMs: 5000 },
    problems: [{ id: 'problem', title: '과제', type: 'console', assessmentMode: 'assignment', description: '', points: 10,
      files: [{ id: 'f', path: 'main.py', content: '# starter', readOnly: false }], referenceCode: { f: '# reference' },
      tests: [{ id: 'public', type: 'console', weight: 1, required: true, input: 'public', expectedOutput: 'public' },
        { id: 'private', type: 'console', weight: 1, required: true, officialOnly: true, input: 'private', expectedOutput: 'private' }] }] }];
  const authority = normalizeWorkspace(raw);
  const inputs = [];
  const batch = async options => {
    if (options.args.includes('-c')) return { exitCode: 0, stdout: '', stderr: '' };
    const code = await fs.readFile(path.join(options.cwd, 'main.py'), 'utf8');
    inputs.push([code, options.input]);
    return { exitCode: 0, stdout: code === '# reference' || options.input === 'public' ? options.input : 'wrong', stderr: '' };
  };
  const runners = { judge: options => judge(options, { batch }), runProblem: options => runProblem(options, { batch }) };
  const report = await validateReferences(authority, { run: options => executeProblem({ ...options, checking: true, toolchains, runners }) });
  assert.deepEqual(report.issues, []);
  assert.equal(report.results[0].runs, 2);
  assert.deepEqual(inputs.splice(0), [['# reference', 'public'], ['# reference', 'private'], ['# reference', 'public'], ['# reference', 'private']]);
  const distribution = await createDistribution(authority);
  const { workspace } = await readDistribution(distribution.buffer);
  const lesson = workspace.lessons[0], problem = lesson.problems[0];
  const options = { workspace, problem, files: [{ ...problem.files[0], content: '# answer' }], settings: resolveSettings(workspace, lesson, problem), toolchains, checking: true, runners };
  for (const result of [await executeLearningProblem(options), await executeLearningProblem(options)]) {
    assert.equal(result.passed, true);
    assert.equal(result.score, 10);
    assert.deepEqual(result.details.map(d => d.id), ['public']);
  }
  assert.deepEqual(inputs.splice(0), [['# answer', 'public'], ['# answer', 'public']]);
  const official = await verifySubmission({ id: 'submission', manifest: distribution.manifest, session: { codes: { f: '# answer' }, progress: {} } }, authority,
    { toolchains, judge: runners.judge });
  assert.equal(official.status, 'verified');
  assert.equal(official.score, 5);
  assert.equal(official.problems[0].result.passed, false);
  assert.deepEqual(official.problems[0].result.details.map(d => [d.id, d.passed]), [['public', true], ['private', false]]);
  assert.deepEqual(inputs, [['# answer', 'public'], ['# answer', 'private']]);
});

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

'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { consolePassed, completeCanceledDetails, canceledDetail, scoreTests } = require('../core/runtime/grading-rules.cjs');
const { prepareHarness, runHarness } = require('../core/runtime/batch-test-harness.cjs');

test('common console verdict keeps optional comparison and process limits separate', () => {
  assert.equal(consolePassed({ exitCode: 0, stdout: 'a ' }, 'a', 'trim-lines'), true);
  assert.equal(consolePassed({ exitCode: 0, stdout: 'a ' }, 'a', 'exact'), false);
  assert.equal(consolePassed({ exitCode: 0, stdout: 'unexpected' }, '', 'exact', false), true);
  for (const flag of ['timedOut', 'overflow', 'canceled', 'cpuLimited', 'memoryLimited']) {
    assert.equal(consolePassed({ exitCode: 0, [flag]: true }, '', 'exact', false), false);
  }
});

test('canceled details preserve existing results and test order without changing scores', () => {
  const tests = [{ id: 'a', weight: 1 }, { id: 'b', weight: 1 }, { id: 'c', weight: 1 }];
  const first = { id: 'a', stage: 'run', passed: true };
  const details = [first];
  assert.equal(completeCanceledDetails(tests, details), details);
  assert.deepEqual(details, [first, canceledDetail(tests[1]), canceledDetail(tests[2])]);
  completeCanceledDetails(tests, details);
  assert.equal(details.length, 3);
  const score = scoreTests({ points: 30 }, tests, details, { partialCredit: true, passPercent: 100 });
  assert.equal(score.score, 10);
  assert.equal(score.passed, false);
  assert.equal(score.infrastructure, false);
});

test('Python harness stages helper and decodes method report without exposing marker', async t => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-harness-test-'));
  t.after(() => fs.rm(work, { recursive: true, force: true }));
  const internal = path.join(work, '.classtime');
  await fs.mkdir(internal);
  const method = { type: 'method', className: 'main', methodName: 'add', arguments: [1, 2], isStatic: true, expected: 3 };
  await prepareHarness({ build: { ok: true, work }, tests: [method], language: 'python' });
  assert.ok((await fs.stat(path.join(internal, 'check.py'))).isFile());
  const ctx = { work, launch: { binary: 'python' }, settings: { language: 'python' },
    run: async (target, cwd, input) => {
      assert.equal(cwd, work);
      assert.deepEqual(JSON.parse(input).arguments, [1, 2]);
      assert.equal(target.args[4], path.join(internal, 'check.py'));
      return { exitCode: 0, stdout: 'user output\n' + target.args[5] + JSON.stringify({ value: 3 }) };
    } };
  const result = await runHarness(method, ctx);
  assert.equal(result.passed, true);
  assert.equal(result.stdout, 'user output');
  const wrong = await runHarness({ ...method, expected: 4 }, ctx);
  assert.equal(wrong.passed, false);
  assert.match(wrong.stderr, /반환값 3/);
});

test('C# harness preserves argument contract and rejects resource-limited successes', async () => {
  const work = path.join(os.tmpdir(), 'ct-fake-csharp');
  const test = { type: 'method', className: 'Program', methodName: 'Run', arguments: [], isStatic: true, expectedException: 'System.Exception' };
  const ctx = { work, launch: { binary: 'dotnet' }, settings: { language: 'csharp' }, run: async target => {
    assert.equal(target.args[0], path.join(work, '.classtime', 'check.dll'));
    assert.equal(target.args[1], path.join(work, '.classtime', 'out', 'app.dll'));
    return { exitCode: 0, stdout: target.args[2] + JSON.stringify({ exceptions: ['System.Exception'] }) };
  } };
  assert.equal((await runHarness(test, ctx)).passed, true);
  assert.equal((await runHarness(test, { ...ctx, run: async (...args) => ({ ...await ctx.run(...args), cpuLimited: true }) })).passed, false);
});

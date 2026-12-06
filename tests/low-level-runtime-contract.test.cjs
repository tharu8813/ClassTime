'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const processRunner = require('../core/runtime/process-runner.cjs');
const resolver = require('../core/runtime/tool-resolver.cjs');
const legacy = require('../core/multi-runner.cjs');
const java = require('../core/java-engine.cjs');
const harness = require('../core/runtime/java-test-harness.cjs');

test('legacy facade retains low-level runner and tool resolver exports', async () => {
  assert.equal(legacy.runBinary, processRunner.runBinary);
  assert.equal(legacy.killTree, processRunner.killTree);
  assert.equal(legacy.toolFor, resolver.toolFor);
  assert.equal(resolver.toolFor('java', 'java', { java: 'explicit-java-binary' }), 'explicit-java-binary');
  assert.equal(resolver.toolFor('java', 'javac', { jdk: 'jdk' }), path.join('jdk', 'bin', resolver.executableName('javac')));
  const result = await processRunner.runBinary(process.execPath, ['-e', 'process.stdout.write("한글"); process.stderr.write("stderr")'], os.tmpdir());
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, '한글');
  assert.equal(result.stderr, 'stderr');
  assert.equal(result.timedOut, false);
  assert.equal(result.overflow, false);
});

test('Java method harness retains generation and compiles before launching', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-java-harness-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const method = { type: 'method', className: 'Main', methodName: 'add', arguments: [1, 2], isStatic: true, expected: 3 };
  assert.equal(java.methodHarness, harness.methodHarness);
  const success = { exitCode: 0, stdout: 'ok' };
  const prep = { dir, compile: async files => {
    assert.deepEqual(files, [path.join(dir, 'MethodCheck.java')]);
    assert.equal(await fs.readFile(files[0], 'utf8'), harness.methodHarness(method));
    return { exitCode: 0 };
  } };
  assert.equal(await harness.runJavaHarness(method, prep, async (context, mainClass) => {
    assert.equal(context, prep);
    assert.equal(mainClass, 'classtime.internal.MethodCheck');
    return success;
  }), success);
  const failure = await harness.runJavaHarness(method, { ...prep, compile: async () => ({ exitCode: 1, stderr: 'bad' }) }, () => assert.fail('must not launch'));
  assert.equal(failure.error, '메서드 테스트 구성을 확인하세요.');
});

test('Java JUnit harness keeps dependency check and launch arguments', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-junit-harness-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const junit = { type: 'junit', className: 'app.ExampleTest', source: 'package app; class ExampleTest {}' };
  const missing = await harness.runJavaHarness(junit, { junit: [] }, () => assert.fail('unexpected launch'));
  assert.equal(missing.exitCode, -1);
  assert.match(missing.error, /JUnit/);
  const success = { exitCode: 0 };
  const prep = { dir, out: path.join(dir, 'out'), classpath: ['library.jar'], junit: ['junit.jar'], java: 'java',
    settings: { memoryMb: 128, timeLimitMs: 5000 },
    compile: async files => { assert.equal(await fs.readFile(files[0], 'utf8'), junit.source); return success; },
    execute: async (binary, args, input, limit) => {
      assert.equal(binary, 'java');
      assert.deepEqual(args.slice(0, 4), ['-Xmx128m', '-jar', 'junit.jar', 'execute']);
      assert.equal(args[args.indexOf('--select-class') + 1], junit.className);
      assert.equal(input, '');
      assert.equal(limit, 5000);
      return success;
    }
  };
  assert.equal(await harness.runJavaHarness(junit, prep, () => assert.fail('unexpected ordinary launch')), success);
});

test('Java method and JUnit harnesses do not launch after canceled compilation', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-harness-cancel-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const method = { type: 'method', className: 'Main', methodName: 'add', arguments: [1, 2], isStatic: true, expected: 3 };
  const junit = { type: 'junit', className: 'ExampleTest', source: 'class ExampleTest {}' };
  const prep = { dir, junit: ['junit.jar'], compile: async () => ({ exitCode: 0, canceled: true, stdout: '', stderr: '' }),
    execute: () => assert.fail('canceled JUnit must not execute') };
  for (const testCase of [method, junit]) {
    const result = await harness.runJavaHarness(testCase, prep, () => assert.fail('canceled method must not launch'));
    assert.equal(result.canceled, true);
    assert.equal(result.error, undefined);
  }
  const controller = new AbortController();
  controller.abort();
  const result = await harness.runJavaHarness(method, { signal: controller.signal }, () => assert.fail('pre-canceled harness must not launch'));
  assert.equal(result.canceled, true);
});

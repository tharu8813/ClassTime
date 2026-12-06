'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const { parseDiagnostics } = require('../core/runtime/diagnostics.cjs');
const { runBinary } = require('../core/runtime/process-runner.cjs');
const { succeeded } = require('../core/runtime/process-outcome.cjs');

test('diagnostic dispatch rejects unknown and inherited language names', () => {
  for (const language of ['unknown', '__proto__', 'constructor', 'toString', null, 12]) {
    assert.deepEqual(parseDiagnostics(language, 'message', []), []);
  }
  assert.deepEqual(parseDiagnostics('java', null, null), []);
});

test('diagnostic parser retains severity, columns and 200 marker cap', () => {
  const files = [{ path: 'Program.cs' }, { path: 'Main.java' }, { path: 'main.py' }, { path: 'main.cpp' }];
  assert.deepEqual(parseDiagnostics('csharp', 'Program.cs(3,5): warning CS1000: example', files),
    [{ file: 'Program.cs', line: 3, column: 5, severity: 'warning', message: 'CS1000: example' }]);
  assert.equal(parseDiagnostics('java', 'Main.java:2: 오류: example', files)[0].severity, 'error');
  assert.equal(parseDiagnostics('python', '  File "main.py", line 4\nValueError: example', files)[0].line, 4);
  assert.equal(parseDiagnostics('cpp', 'main.cpp:7:9: fatal error: example', files)[0].column, 9);
  assert.equal(parseDiagnostics('java', Array(250).fill('Main.java:2: error: example').join('\n'), files).length, 200);
});

test('low-level process runner reports output cap rather than successful execution', { timeout: 15000 }, async () => {
  const result = await runBinary(process.execPath, ['-e', 'process.stdout.write("a".repeat(131072))'], os.tmpdir(), '', 5000);
  assert.equal(result.overflow, true);
  assert.ok(Buffer.byteLength(result.stdout) + Buffer.byteLength(result.stderr) <= 65536);
  assert.equal(succeeded(result), false);
});

test('low-level process runner reports timeout and resolves after terminating process', { timeout: 15000 }, async () => {
  const result = await runBinary(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], os.tmpdir(), '', 500);
  assert.equal(result.timedOut, true);
  assert.equal(succeeded(result), false);
});

test('already canceled commands do not launch a binary or prepare a sandbox', async () => {
  const { canceledProcess } = require('../core/runtime/process-outcome.cjs');
  const { runInSandbox } = require('../core/windows-sandbox.cjs');
  const controller = new AbortController();
  controller.abort();
  const expected = canceledProcess();
  assert.deepEqual(await runBinary('missing-binary', [], os.tmpdir(), '', 5000, controller.signal), expected);
  assert.deepEqual(await runInSandbox({ binary: 'missing-binary', args: [], cwd: os.tmpdir(), signal: controller.signal }), expected);
  assert.equal(succeeded(expected), false);
  assert.equal(expected.canceled, true);
  assert.equal(expected.error, null);
});

test('live child cancellation keeps output and resolves as canceled', { timeout: 15000 }, async () => {
  const controller = new AbortController();
  const pending = runBinary(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], os.tmpdir(), '', 10000, controller.signal);
  const timer = setTimeout(() => controller.abort(), 100);
  try {
    const result = await pending;
    assert.equal(result.canceled, true);
    assert.equal(result.error, null);
    assert.equal(succeeded(result), false);
  } finally { clearTimeout(timer); }
});

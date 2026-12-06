'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const contract = require('../core/runtime/run-request-contract.cjs');
const { isRunStarted } = require('../core/runtime/run-event-contract.mjs');
const { sanitizeConfig } = require('../electron/run-ipc.cjs');

test('run configuration retains legacy bounds and coercion', () => {
  assert.equal(sanitizeConfig, contract.sanitizeConfig);
  assert.deepEqual(sanitizeConfig(null), { args: [], rebuild: false });
  const result = sanitizeConfig({ args: ['a'.repeat(1200), 42, ...Array(60).fill('x')], input: 'x'.repeat(100001), mainClass: 'app.Main', rebuild: true });
  assert.equal(result.args.length, 50);
  assert.equal(result.args[0].length, 1000);
  assert.equal(result.args[1], '42');
  assert.equal(result.input.length, 100000);
  assert.equal(result.mainClass, 'app.Main');
  assert.equal(result.rebuild, true);
  assert.deepEqual(sanitizeConfig({ mainClass: '../Main', input: 4, rebuild: 'true' }), { args: [], rebuild: false });
});

test('start request preserves role selectors but not renderer-provided runtime internals', () => {
  assert.deepEqual(contract.sanitizeStart({ problemId: 'p', lessonId: 'l', source: 'reference', config: { args: ['x'] },
    owner: 'fake', files: [], language: 'csharp', settings: {}, toolchains: {} }),
    { problemId: 'p', lessonId: 'l', source: 'reference', config: { args: ['x'], rebuild: false } });
  assert.deepEqual(contract.sanitizeStart(null), { config: { args: [], rebuild: false } });
});

test('input, eof and stop requests preserve compatibility', () => {
  assert.deepEqual(contract.sanitizeInput({ runId: 'r', text: '한글\n' }), { runId: 'r', text: '한글\n' });
  assert.deepEqual(contract.sanitizeInput(null), { runId: '', text: '' });
  assert.equal(contract.sanitizeRunId({ runId: 'r' }), 'r');
  assert.equal(contract.sanitizeStopId({ runId: 'r' }), 'r');
  assert.equal(contract.sanitizeStopId({}), undefined);
  assert.equal(contract.sanitizeStopId({ runId: '' }), undefined);
});

test('run-start reply and diagnostic response shapes are checked', () => {
  assert.equal(isRunStarted({ runId: 'r' }), true);
  for (const invalid of [null, {}, { runId: '' }, { runId: 42 }, ['r']]) assert.equal(isRunStarted(invalid), false);
  const marker = { file: 'Main.java', line: 1, column: 1, severity: 'error', message: 'bad' };
  assert.deepEqual(contract.diagnoseResult({ ok: false, output: 'bad', diagnostics: [marker] }), { items: [marker], message: '' });
  assert.equal(contract.diagnoseResult({ ok: false, output: 'x'.repeat(1100), diagnostics: [] }).message.length, 1000);
  assert.equal(contract.diagnoseResult({ ok: true, output: '', diagnostics: Array(101).fill(marker) }).items.length, 100);
  assert.deepEqual(contract.cacheSize(1024), { bytes: 1024 });
});

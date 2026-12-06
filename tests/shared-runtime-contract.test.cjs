'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { compare, scoreTests } = require('../core/runtime/grading-rules.cjs');
const { succeeded } = require('../core/runtime/process-outcome.cjs');
const java = require('../core/java-engine.cjs');
const { judge, runProblem, supportsGrading } = require('../core/runtime/judge.cjs');

test('language-neutral comparison preserves line endings and comparison modes', () => {
  assert.equal(java.compare, compare);
  assert.equal(java.scoreTests, scoreTests);
  assert.equal(compare('a\r\nb', 'a\nb', 'exact'), true);
  assert.equal(compare('a ', 'a', 'exact'), false);
  assert.equal(compare('a \r\nb\t\n', 'a\nb', 'trim-lines'), true);
  assert.equal(compare(' a\t b\n', 'a b', 'whitespace'), true);
  assert.equal(compare('ab', 'a b', 'whitespace'), false);
});

test('weighted scores, required tests, empty tests, and infrastructure retain semantics', () => {
  const problem = { points: 20 }, tests = [{ weight: 1, required: true }, { weight: 3, required: false }];
  const settings = { partialCredit: true, passPercent: 25 };
  const details = [{ passed: true }, { passed: false }];
  assert.deepEqual(scoreTests(problem, tests, details, settings), { passed: true, score: 5, available: true, infrastructure: false, details });
  assert.equal(scoreTests(problem, tests, details, { ...settings, partialCredit: false }).score, 20);
  assert.equal(scoreTests(problem, tests, [{ passed: false }, { passed: true }], settings).passed, false);
  assert.equal(scoreTests(problem, tests, [{ passed: true }, { passed: false, error: 'runner' }], settings).available, false);
  assert.equal(scoreTests(problem, tests, [{ passed: true }, { passed: false, error: 'stopped', canceled: true }], settings).infrastructure, false);
  assert.equal(scoreTests(problem, [], [], settings).score, null);
});

test('zero exit status cannot mask timeout, cancellation, or resource limit', () => {
  assert.equal(succeeded({ exitCode: 0 }), true);
  for (const flag of ['timedOut', 'overflow', 'canceled', 'cpuLimited', 'memoryLimited', 'ownerExited']) {
    assert.equal(succeeded({ exitCode: 0, [flag]: true }), false, flag);
  }
  assert.equal(succeeded({ exitCode: 0, error: 'failure' }), false);
  assert.equal(succeeded({ exitCode: 1 }), false);
  assert.equal(succeeded({ exitCode: null }), false);
});

test('runtime dispatcher rejects invalid languages and tests before starting an adapter', async () => {
  const batch = () => { throw new Error('unexpected adapter call'); };
  for (const language of ['java', 'python', 'csharp', 'c', 'cpp']) {
    assert.equal(supportsGrading(language), true);
    assert.equal((await judge({ problem: { points: 1 }, tests: [], settings: { language } }, { batch })).score, null);
  }
  assert.equal(supportsGrading('unknown'), false);
  await assert.rejects(judge({ problem: {}, tests: [{ type: 'junit' }], settings: { language: 'python' } }, { batch }), /테스트 유형/);
  await assert.rejects(runProblem({ settings: { language: 'unknown' } }, { batch }), /지원합니다/);
});

test('legacy output comparison and modern trim-lines comparison are identical', () => {
  const { compareOutput, normalizeOutput } = require('../core/runtime/grading-rules.cjs');
  const legacy = require('../core/formats.cjs');
  for (const value of [' a ', 'a\rb\r\n', 'a\t\n b  \n', '', null, 42]) {
    assert.equal(normalizeOutput(value), legacy.normalizeOutput(value));
    for (const expected of ['', 'a', 'a\nb', ' a']) {
      assert.equal(compareOutput(value, expected), legacy.compareOutput(value, expected));
    }
  }
});

test('language capability contract keeps existing batch test matrix and rejects inherited keys', () => {
  const { supportsLanguage, supportsBatchTest } = require('../core/runtime/language-contract.cjs');
  const expected = { java: ['console', 'method', 'junit'], python: ['console', 'method', 'unittest'], csharp: ['console', 'method'], c: ['console'], cpp: ['console'] };
  for (const [language, types] of Object.entries(expected)) {
    assert.equal(supportsLanguage(language), true);
    for (const type of ['console', 'method', 'junit', 'unittest', 'gui', 'sql', '__proto__']) {
      assert.equal(supportsBatchTest(language, type), types.includes(type), language + '/' + type);
    }
  }
  for (const language of ['toString', '__proto__', 'constructor', '', null, 42]) {
    assert.equal(supportsLanguage(language), false);
    assert.equal(supportsBatchTest(language, 'console'), false);
  }
});

test('interactive termination reasons distinguish limits from normal program exit', () => {
  const { describeExit } = require('../core/runtime/process-outcome.cjs');
  assert.deepEqual(describeExit({ exitCode: 1 }), { reason: 'normal' });
  assert.deepEqual(describeExit({ exitCode: 0, timedOut: true }), { reason: 'error', message: '실행 시간 제한을 초과했습니다.' });
  assert.equal(describeExit({ overflow: true }).reason, 'output-limit');
  assert.equal(describeExit({ cpuLimited: true, timedOut: true }).reason, 'cpu-limit');
  assert.equal(describeExit({ memoryLimited: true }).reason, 'memory-limit');
  assert.equal(describeExit({ ownerExited: true }).reason, 'error');
  assert.equal(describeExit({ canceled: true }, 'idle-timeout').reason, 'idle-timeout');
  assert.deepEqual(describeExit({ error: 'runner failed' }), { reason: 'error', message: 'runner failed' });
});

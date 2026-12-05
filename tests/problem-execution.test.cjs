'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { executeProblem, executeLearningProblem } = require('../core/runtime/problem-execution.cjs');
const { gradeQuiz } = require('../core/quiz.cjs');
const { createWorkspace, normalizeWorkspace, resolveSettings } = require('../core/workspace.cjs');

test('common execution forwards only selected libraries, input, signal and tests', async () => {
  const workspace = { libraries: [{ id: 'selected' }, { id: 'other' }] };
  const problem = { type: 'console', libraryIds: ['selected'], tests: [{ id: 't' }] };
  const files = [{ path: 'Main.java', content: 'class Main {}' }];
  const settings = { language: 'java' }, toolchains = {}, signal = new AbortController().signal;
  const calls = [];
  const runners = { runProblem: async opts => { calls.push(['run', opts]); return { output: 'ok' }; },
    judge: async opts => { calls.push(['check', opts]); return { passed: true }; } };
  const common = { workspace, problem, files, settings, toolchains, signal, runners };
  assert.deepEqual(await executeProblem({ ...common, checking: false, input: 'hello' }), { output: 'ok' });
  assert.deepEqual(await executeLearningProblem({ ...common, checking: true }), { passed: true });
  const expected = { files, settings, libraries: [workspace.libraries[0]], toolchains, signal };
  assert.deepEqual(calls, [['run', { ...expected, problem, input: 'hello' }], ['check', { ...expected, problem, tests: problem.tests }]]);
});

test('teacher errors remain exceptions while learning errors become refundable infrastructure results', async () => {
  const problem = { type: 'console', libraryIds: [], tests: [] };
  const opts = { workspace: { libraries: [] }, problem, files: [], checking: true,
    runners: { judge: async () => { throw new Error('runtime unavailable'); } } };
  await assert.rejects(executeProblem(opts), /runtime unavailable/);
  assert.deepEqual(await executeLearningProblem(opts), { passed: false, score: null, infrastructure: true, details: [], error: 'runtime unavailable' });
});

test('quiz execution uses the same grading engine without launching a compiler', async () => {
  const raw = createWorkspace('quiz');
  raw.lessons.push({ id: 'l', title: 'lesson', settings: {}, problems: [
    { id: 'p', title: 'question', type: 'short', description: '', points: 5, settings: {}, files: [], tests: [],
      quiz: { answers: ['yes'], caseSensitive: true } }
  ] });
  const workspace = normalizeWorkspace(raw), lesson = workspace.lessons[0], problem = lesson.problems[0];
  const settings = resolveSettings(workspace, lesson, problem);
  const runners = { judge: () => assert.fail('compiler called for quiz'), runProblem: () => assert.fail('runner called for quiz') };
  for (const value of ['yes', 'no']) {
    const content = JSON.stringify({ values: [value] });
    const opts = { workspace, problem, files: [{ content }], settings, checking: true, runners };
    const expected = gradeQuiz(problem, content, settings);
    assert.deepEqual(await executeProblem(opts), expected);
    assert.deepEqual(await executeLearningProblem(opts), expected);
  }
});

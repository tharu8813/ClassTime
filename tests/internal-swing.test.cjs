'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createWorkspace, normalizeWorkspace, isInternalSwing } = require('../core/workspace.cjs');
const { javaDefaults } = require('../core/external-ide/project.cjs');
const { judge, runProblem } = require('../core/runtime/judge.cjs');
function sample() {
  const w = createWorkspace('GUI');
  const p = { id: 'p', title: '화면', description: '', type: 'console', points: 10,
    settings: { language: 'java', mainClass: 'app.Main' }, externalIde: { enabled: false, java: { projectType: 'swing' } },
    files: Object.entries(javaDefaults('swing')).map(([path, content], i) => ({ id: 'f' + i, path, content, readOnly: false })),
    tests: [{ id: 't', type: 'gui', form: 'ui.MainFrame', steps: [{ action: 'read', target: 'label', value: 'OK' }], weight: 1, required: true }] };
  w.lessons.push({ id: 'l', title: '수업', settings: {}, problems: [p] }); return w;
}
test('Swing is optional, ordinary Java cannot use GUI tests, explicit WinForms requires external IDE', () => {
  const w = sample(), p = w.lessons[0].problems[0];
  assert.ok(isInternalSwing(normalizeWorkspace(w).lessons[0].problems[0], 'java'));
  p.externalIde.enabled = true;
  assert.equal(isInternalSwing(normalizeWorkspace(w).lessons[0].problems[0], 'java'), false);
  p.externalIde.enabled = false; p.externalIde.java.projectType = 'console';
  assert.throws(() => normalizeWorkspace(w), /화면 테스트/);
  p.settings.language = 'csharp'; p.externalIde.csharp = { projectType: 'windows-forms' };
  p.files = []; p.tests = [];
  assert.throws(() => normalizeWorkspace(w), /Visual Studio/);
  p.externalIde.enabled = true; assert.doesNotThrow(() => normalizeWorkspace(w));
});
test('internal Swing uses the GUI grader without requiring an IDE or project snapshot', async () => {
  const p = normalizeWorkspace(sample()).lessons[0].problems[0];
  const calls = [];
  const judgeGui = async request => { calls.push(request); return { passed: true, details: [{ stage: 'run', exitCode: 0 }], runtime: { kind: 'eclipse' } }; };
  const options = { problem: p, tests: p.tests, settings: p.settings, files: p.files, libraries: [] };
  assert.equal((await judge(options, { judgeGui })).passed, true);
  assert.equal(calls[0].problem.externalIde.enabled, false);
  assert.equal(calls[0].files[0].path, 'src/app/Main.java');
  assert.equal(calls[0].tests[0].type, 'gui');
  assert.equal(calls[0].tools.visible, false);
  assert.equal((await runProblem(options, { judgeGui })).exitCode, 0);
  assert.equal(calls[1].tests[0].compareOutput, false);
  assert.equal(calls[1].tools.visible, true);
});

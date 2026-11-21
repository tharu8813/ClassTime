'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { createWorkspace } = require('../core/workspace.cjs');
const { createDistribution } = require('../core/package-engine.cjs');
const { registerLearningHandlers } = require('../electron/learning-ipc.cjs');
test('버전 불일치 복원 IPC는 변경 안내·취소·백업·현재 수업 이관과 되돌리기를 제공한다', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-restore-version-'));
  const handlers = new Map(), notices = []; let selected, cancel = false;
  const resultPath = path.join(root, 'saved.classresult');
  const dialog = {
    showOpenDialog: async () => ({ canceled: false, filePaths: [selected] }),
    showSaveDialog: async () => ({ canceled: false, filePath: resultPath }),
    showMessageBox: async options => { notices.push(options); return { response: cancel ? 1 : 0 }; }
  };
  const learning = registerLearningHandlers({ handle: (name, handler) => handlers.set(name, handler) }, dialog, root);
  t.after(async () => { learning.close(); assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)); await fs.rm(root, { recursive: true, force: true }); });
  const invoke = (name, payload) => handlers.get(name)({}, payload);
  const w = createWorkspace(); w.lessons.push({ id: 'l', title: '기초', settings: {}, problems: [{ id: 'p', title: '문제', description: '', type: 'console', points: 10, settings: {},
    files: [{ id: 'f', path: 'Main.java', content: 'class Main {}', readOnly: false }], tests: [] }] });
  selected = path.join(root, 'v1.classtime'); await fs.writeFile(selected, (await createDistribution(w, 1)).buffer);
  const student = await invoke('student:profile:create', { name: '테스트', className: '1', number: '1' });
  await invoke('student:profile:select', student); await invoke('student:import');
  await invoke('student:save', { codes: { f: 'class Main { int submitted; }' } }); await invoke('student:submit');
  w.settings.passPercent = 80; w.lessons[0].problems[0].files[0].content = 'class Main { int newStarter; }';
  selected = path.join(root, 'v2.classtime'); await fs.writeFile(selected, (await createDistribution(w, 2)).buffer); await invoke('student:import');
  await invoke('student:save', { codes: { f: 'class Main { int unsent; }' } });
  selected = resultPath; cancel = true;
  assert.equal(await invoke('student:restore'), null);
  assert.match((await invoke('student:current')).codes.f, /unsent/);
  cancel = false; const restored = await invoke('student:restore');
  assert.match(notices.at(-1).detail, /제출 버전 1 → 현재 수업 버전 2/);
  assert.match(restored.codes.f, /submitted/);
  assert.equal(restored.distribution.metadata.contentVersion, 2);
  assert.equal(restored.workspace.settings.passPercent, 80);
  assert.ok(restored.conflicts.some(item => item.fileId === 'f'));
  const history = await invoke('student:history');
  const before = history.find(item => item.reason === 'result-restore'); assert.ok(before);
  assert.match((await invoke('student:undo-restore', { id: before.id })).codes.f, /unsent/);
});

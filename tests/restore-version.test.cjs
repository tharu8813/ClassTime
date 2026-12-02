'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { createWorkspace } = require('../core/workspace.cjs');
const { createDistribution, readDistribution } = require('../core/package-engine.cjs');
const classtimeFile = require('../core/classtime-file.cjs');
const { registerLearningHandlers } = require('../electron/learning-ipc.cjs');
const FAST = { N: 1 << 14, r: 8, p: 1 };
async function lessonFile(workspace, version, filename) {
  const lesson = await readDistribution((await createDistribution(workspace, version)).buffer);
  await fs.writeFile(filename, classtimeFile.encodeFresh(lesson));
  return filename;
}
test('수업 업데이트와 버전 불일치 복원: 변경 안내·취소·현재 수업 이관·되돌리기', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-restore-version-'));
  const handlers = new Map(), notices = []; let selected, cancel = false;
  const resultPath = path.join(root, 'saved.classresult');
  const dialog = {
    showOpenDialog: async () => ({ canceled: false, filePaths: [selected] }),
    showSaveDialog: async () => ({ canceled: false, filePath: resultPath }),
    showMessageBox: async options => { notices.push(options); return { response: cancel ? 1 : 0 }; }
  };
  const learning = registerLearningHandlers({ handle: (name, handler) => handlers.set(name, handler) }, dialog, root, undefined, null, null, { kdf: FAST });
  t.after(async () => { await learning.close(); assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)); await fs.rm(root, { recursive: true, force: true }); });
  const invoke = (name, payload) => handlers.get(name)({}, payload);
  const w = createWorkspace(); w.lessons.push({ id: 'l', title: '기초', settings: {}, problems: [{ id: 'p', title: '문제', description: '', type: 'console', points: 10, settings: {},
    files: [{ id: 'f', path: 'Main.java', content: 'class Main {}', readOnly: false }], tests: [] }] });
  const mine = path.join(root, 'mine.classtime');
  selected = await lessonFile(w, 1, mine);
  const info = await invoke('student:file', { op: 'choose' });
  await invoke('student:file', { op: 'setup', path: info.path, identity: { name: '테스트', grade: '1', className: '1', number: '1' }, password: 'pw-1234' });
  await invoke('student:save', { codes: { f: 'class Main { int submitted; }' } }); await invoke('student:submit');

  // The teacher's new version: the student updates the open file from it and keeps the work.
  w.settings.passPercent = 80; w.lessons[0].problems[0].files[0].content = 'class Main { int newStarter; }';
  selected = await lessonFile(w, 2, path.join(root, 'v2.classtime'));
  const updated = await invoke('student:import');
  assert.equal(updated.session.distribution.metadata.contentVersion, 2);
  assert.match(updated.session.codes.f, /submitted/);
  assert.equal((await invoke('student:import')).unchanged, true, '같은 버전은 다시 업데이트하지 않음');
  const stranger = createWorkspace('다른 수업');
  stranger.lessons.push({ ...structuredClone(w.lessons[0]) });
  selected = await lessonFile(stranger, 1, path.join(root, 'other.classtime'));
  await assert.rejects(invoke('student:import'), /다른 수업의 파일/);

  await invoke('student:save', { codes: { f: 'class Main { int unsent; }' } });
  selected = resultPath; cancel = true;
  assert.equal(await invoke('student:restore'), null);
  assert.match((await invoke('student:current')).codes.f, /unsent/);
  cancel = false; const restored = (await invoke('student:restore')).session;
  assert.match(notices.at(-1).detail, /제출 버전 1 → 현재 수업 버전 2/);
  assert.match(restored.codes.f, /submitted/);
  assert.equal(restored.distribution.metadata.contentVersion, 2);
  assert.equal(restored.workspace.settings.passPercent, 80);
  assert.ok(restored.conflicts.some(item => item.fileId === 'f'));
  const history = await invoke('student:history');
  assert.ok(history.some(item => item.reason === 'course-update'));
  const before = history.find(item => item.reason === 'result-restore'); assert.ok(before);
  assert.match((await invoke('student:undo-restore', { id: before.id })).codes.f, /unsent/);
});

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
  await lessonFile(w, 1, mine);
  const oldPath = await lessonFile(w, 1, path.join(root, 'v1.classtime'));
  const { lesson: info } = await learning.dropLesson({}, mine);
  await invoke('student:file', { op: 'setup', path: info.path, identity: { name: '테스트', grade: '1', className: '1', number: '1' }, password: '123456' });
  await invoke('student:save', { codes: { f: 'class Main { int submitted; }' } }); await invoke('student:submit');

  // The teacher's new version: the student updates the open file from it and keeps the work.
  w.settings.passPercent = 80; w.lessons[0].problems[0].files[0].content = 'class Main { int newStarter; }';
  selected = await lessonFile(w, 2, path.join(root, 'v2.classtime'));
  const { lesson: incoming } = await learning.dropLesson({}, selected);
  assert.equal((await invoke('student:file', { op: 'update-target', path: incoming.path })).current, true);
  await invoke('student:file', { op: 'close' });
  const chosen = await invoke('student:file', { op: 'choose' });
  const target = await invoke('student:file', { op: 'update-target', path: chosen.path });
  assert.equal(target.current, false);
  assert.equal(target.existing.path, mine);
  assert.match(notices.at(-1).detail, /기존 수업 v1 → 받은 수업 v2/);
  await invoke('student:file', { op: 'login', path: target.existing.path, name: '테스트', password: '123456' });
  const asked = notices.length;
  const updated = await invoke('student:import', { path: incoming.path });
  assert.equal(notices.length, asked, '이어가기를 고른 뒤에는 같은 수업 적용을 다시 묻지 않음');
  assert.equal(updated.session.distribution.metadata.contentVersion, 2);
  assert.match(updated.session.codes.f, /submitted/);
  assert.equal((await invoke('student:import')).unchanged, true, '같은 버전은 다시 업데이트하지 않음');
  await learning.dropLesson({}, oldPath);
  await assert.rejects(invoke('student:import', { path: oldPath }), /이전 버전/);
  const stranger = createWorkspace('다른 수업');
  stranger.lessons.push({ ...structuredClone(w.lessons[0]) });
  selected = await lessonFile(stranger, 1, path.join(root, 'other.classtime'));
  await assert.rejects(invoke('student:import'), /다른 수업의 파일/);
  assert.equal((await learning.dropLesson({}, selected)).lesson.workspaceId, stranger.id);
  assert.equal((await invoke('student:file', { op: 'info' })).path, mine);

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
  await learning.close();
  const { resetSource } = classtimeFile.parse(await fs.readFile(mine));
  const source = classtimeFile.readFresh(classtimeFile.parse(resetSource));
  assert.equal(source.distribution.metadata.contentVersion, 2);
  assert.match(source.workspace.lessons[0].problems[0].files[0].content, /newStarter/);
});

test('잠긴 학습 파일은 초기화를 확인한 뒤에만 새 학생이 시작할 수 있다', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-reset-'));
  const handlers = new Map(); let response = 1, warning, selected;
  const target = path.join(root, 'student.classtime');
  const dialog = {
    showOpenDialog: async () => ({ canceled: false, filePaths: [selected ?? target] }),
    showMessageBox: async options => { warning = options; return { response }; }
  };
  const learning = registerLearningHandlers({ handle: (name, handler) => handlers.set(name, handler) }, dialog, root, undefined, null, null, { kdf: FAST });
  t.after(async () => { await learning.close(); await fs.rm(root, { recursive: true, force: true }); });
  const invoke = (name, payload) => handlers.get(name)({}, payload);
  const fileOp = (op, extra) => invoke('student:file', { op, path: target, ...extra });
  const workspace = createWorkspace();
  workspace.lessons.push({ id: 'l', title: '기초', settings: {}, problems: [{ id: 'p', title: '문제', description: '', type: 'console', points: 10, settings: {},
    files: [{ id: 'f', path: 'Main.java', content: 'class Main {}', readOnly: false }], tests: [] }] });
  await lessonFile(workspace, 1, target);
  const original = await fs.readFile(target);
  const identity = { name: '이전 학생', grade: '1', className: '1', number: '1' };
  await fileOp('choose');
  await fileOp('setup', { identity, password: '123456' });
  await invoke('student:save', { codes: { f: 'class Main { int privateWork; }' } });
  await fileOp('close');
  const locked = await fs.readFile(target);
  const { studentId } = await fileOp('inspect');
  assert.equal(await fileOp('reset-progress', { studentId }), null);
  assert.equal(warning.type, 'warning');
  assert.equal(warning.defaultId, warning.cancelId);
  assert.deepEqual(await fs.readFile(target), locked);

  response = 0;
  assert.equal((await fileOp('reset-progress', { studentId })).state, 'fresh');
  const next = await fileOp('setup', { identity: { ...identity, name: '새 학생', number: '2' }, password: '654321' });
  assert.notEqual(next.file.profile.id, studentId);
  assert.equal(next.session.codes.f, 'class Main {}');
  assert.equal(next.session.progress.p.used, 0);
  assert.deepEqual(await invoke('student:history'), []);
  await fileOp('close');

  // Older files have only the encrypted body. They still open with the original password.
  const { resetSource } = classtimeFile.parse(locked);
  const legacy = locked.subarray(0, locked.length - resetSource.length);
  legacy[classtimeFile.MAGIC.length] = classtimeFile.FORMAT;
  await fs.writeFile(target, legacy);
  const previous = await fileOp('login', { name: identity.name, password: '123456' });
  assert.match(previous.session.codes.f, /privateWork/);
  await fileOp('close');

  selected = await lessonFile(workspace, 2, path.join(root, 'wrong-version.classtime'));
  await assert.rejects(fileOp('reset-progress', { studentId }), /같은 버전/);
  assert.deepEqual(await fs.readFile(target), legacy);
  selected = path.join(root, 'original.classtime');
  await fs.writeFile(selected, original);
  assert.equal((await fileOp('reset-progress', { studentId })).state, 'fresh');
  assert.deepEqual(await fs.readFile(target), original);
});

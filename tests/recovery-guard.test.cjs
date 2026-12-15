'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { registerLearningHandlers } = require('../electron/learning-ipc.cjs');
const { registerGradebookHandlers } = require('../electron/gradebook-ipc.cjs');
const classtimeFile = require('../core/classtime-file.cjs');
const { WorkspaceStore } = require('../core/workspace-store.cjs');
const { Gradebook } = require('../core/gradebook.cjs');
const { createWorkspace } = require('../core/workspace.cjs');
const { workspaceBackupDirectory } = require('../core/workspace-files.cjs');

test('앱을 닫으면 열린 학습 파일을 저장하고, 원래 파일이 사라져도 이 PC의 복구 사본에 남긴다', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-file-guard-'));
  const handlers = new Map();
  const ipc = { handle: (channel, handler) => handlers.set(channel, handler) };
  const lessonFile = path.join(root, 'usb', 'lesson.classtime');
  const dialog = { showMessageBox: async () => ({ response: 0 }), showOpenDialog: async () => ({ canceled: false, filePaths: [lessonFile] }) };
  const workspace = createWorkspace('보호 수업');
  workspace.lessons = [{ id: 'l', title: '1', settings: {}, problems: [{ id: 'p', title: '문제', description: '', type: 'console', points: 10, settings: {},
    files: [{ id: 'f', path: 'Main.java', content: 'class Main {}', readOnly: false }], tests: [] }] }];
  await fs.mkdir(path.dirname(lessonFile), { recursive: true });
  await fs.writeFile(lessonFile, classtimeFile.encodeFresh({ workspace, distribution: { id: 'd1', contentHash: 'a'.repeat(64), metadata: { workspaceId: workspace.id, contentVersion: 1 } } }));
  const FAST = { N: 1 << 14, r: 8, p: 1 };
  let learning = registerLearningHandlers(ipc, dialog, path.join(root, 'app'), undefined, null, null, { kdf: FAST });
  t.after(async () => { await learning.close(); await fs.rm(root, { recursive: true, force: true }); });
  const invoke = (channel, data) => handlers.get(channel)({}, data);
  const info = await invoke('student:file', { op: 'choose' });
  await invoke('student:file', { op: 'setup', path: info.path, identity: { name: '학생', grade: '1', className: '1', number: '2' }, password: '123456' });
  await invoke('student:save', { codes: { f: 'class Main { int saved; }' } });
  await invoke('student:save', { codes: { f: 'class Main { int saved; int added; }' } });
  await invoke('student:save', { codes: { f: 'class Main { int saved; }' } });
  await learning.close();
  learning = registerLearningHandlers(ipc, dialog, path.join(root, 'app'), undefined, null, null, { kdf: FAST });
  const reopened = await invoke('student:file', { op: 'login', path: lessonFile, name: '학생', password: '123456' });
  assert.match(reopened.session.codes.f, /saved/, '자동 저장 대기 중이던 변경도 닫을 때 저장');
  const timeline = await invoke('student:timeline', { problemId: 'p' });
  assert.deepEqual(timeline.map(entry => [entry.beforeText, entry.text]), [
    ['class Main {}', 'class Main { int saved; }'],
    ['class Main { int saved; }', 'class Main { int saved; int added; }'],
    ['class Main { int saved; int added; }', 'class Main { int saved; }']
  ]);

  // The USB stick is pulled out: the work goes to this PC's recovery folder and the student is told.
  await fs.rm(path.dirname(lessonFile), { recursive: true });
  await fs.writeFile(path.dirname(lessonFile), 'not a folder any more');
  const saved = await invoke('student:save', { codes: { f: 'class Main { int rescued; }' }, checkpoint: true });
  assert.match(saved.warning, /복구 사본/);
  const copies = await fs.readdir(path.join(root, 'app', 'recovery', reopened.file.profile.id));
  assert.ok(copies.some(name => name.endsWith('.classtime')));
});

test('계정으로 만든 온라인 강의 파일은 저장된 로그인을 지우지 못하게 한다', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-account-login-'));
  const handlers = new Map();
  const ipc = { handle: (channel, handler) => handlers.set(channel, handler) };
  const workspace = createWorkspace('온라인 강의');
  const fresh = classtimeFile.encodeFresh({ workspace, distribution: { id: 'd1', contentHash: 'a'.repeat(64), metadata: { workspaceId: workspace.id, contentVersion: 1 } } });
  const files = ['online.classtime', 'offline.classtime'].map(name => path.join(root, name));
  for (const name of files) await fs.writeFile(name, fresh);
  let chosen = files[0];
  const dialog = { showMessageBox: async () => ({ response: 1 }), showOpenDialog: async () => ({ canceled: false, filePaths: [chosen] }) };
  const keyring = { available: () => true, encrypt: value => Buffer.from(value), decrypt: value => Buffer.from(value) };
  const learning = registerLearningHandlers(ipc, dialog, path.join(root, 'app'), undefined, null, null, { kdf: { N: 1 << 14, r: 8, p: 1 }, keyring });
  t.after(async () => { await learning.close(); await fs.rm(root, { recursive: true, force: true }); });
  const invoke = data => handlers.get('student:file')({}, data);
  const setup = async (filename, identity) => {
    chosen = filename;
    const info = await invoke({ op: 'choose' });
    await invoke({ op: 'setup', path: info.path, identity, password: '123456', remember: true });
  };
  await setup(files[0], { name: '이학생', grade: '-', className: '-', number: '-' });
  await assert.rejects(invoke({ op: 'remember-login', remember: false }), /로그인한 계정으로 열리므로/);
  await invoke({ op: 'close' });
  assert.ok(await invoke({ op: 'remembered', path: files[0] }), '비밀번호 없이 다시 열린다');
  await setup(files[1], { name: '김학생', grade: '1', className: '2', number: '3' });
  await invoke({ op: 'remember-login', remember: false });
});

test('교사 학생 정보 변경 전에 워크스페이스 DB의 이전 상태를 백업한다', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-grade-guard-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const filename = path.join(root, 'editor.classworkspace');
  const userData = path.join(root, 'app-data');
  const workspace = new WorkspaceStore(filename, { create: true });
  workspace.save(createWorkspace(), 0); workspace.close();
  const handlers = new Map();
  registerGradebookHandlers({ handle: (channel, handler) => handlers.set(channel, handler) },
    {}, { getFilename: () => filename }, () => ({}), null, null, userData);
  const registered = handlers.get('teacher:student-save')({}, { name: '학생', className: '1', number: '2' });
  const live = new Gradebook(filename, { shared: true });
  try { assert.equal(live.students()[0].id, registered.id); } finally { live.close(); }
  const names = (await fs.readdir(workspaceBackupDirectory(filename, userData))).filter(name => name.endsWith('.classworkspace'));
  assert.equal(names.length, 2);
  const snapshots = [];
  for (const name of names) {
    const backup = new Gradebook(path.join(workspaceBackupDirectory(filename, userData), name), { shared: true });
    try { snapshots.push(backup.students()); } finally { backup.close(); }
  }
  assert.ok(snapshots.some(students => students.length === 0), '변경 직전 데이터를 백업해야 함');
  assert.ok(snapshots.some(students => students.length === 1 && students[0].id === registered.id), '변경 직후 데이터도 백업해야 함');
});

test('교사 비밀번호 재설정은 확인 후 학생 파일이 변경되면 원본을 덮어쓰지 않는다', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-reset-conflict-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const filename = path.join(root, 'teacher.classworkspace'), target = path.join(root, 'student.classtime');
  const workspace = createWorkspace('복구 수업');
  const store = new WorkspaceStore(filename, { create: true });
  store.save(workspace, 0); const pair = store.recoveryKey(); store.close();
  const { newSession } = require('../core/learning.cjs');
  const fresh = classtimeFile.parse(classtimeFile.encodeFresh({ workspace, distribution: {
    id: 'dist1', contentHash: 'a'.repeat(64), metadata: { workspaceId: workspace.id, contentVersion: 1 }
  }, recoveryKey: pair.publicKey }));
  const locked = await classtimeFile.lockFresh(fresh, { identity: { name: '학생', grade: '1', className: '1', number: '2' }, password: '123456',
    session: (profile, lesson) => newSession(profile, lesson.workspace, lesson.distribution), kdf: { N: 1 << 14, r: 8, p: 1 } });
  await fs.writeFile(target, locked.buffer);
  const handlers = new Map(), event = { sender: {} };
  registerGradebookHandlers({ handle: (channel, handler) => handlers.set(channel, handler) }, {
    showOpenDialog: async () => ({ canceled: false, filePaths: [target] })
  }, { getFilename: () => filename }, () => ({}));
  const invoke = payload => handlers.get('teacher:student-file')(event, payload);
  await invoke({ op: 'open' });
  const changed = classtimeFile.encodeLocked(locked.header, locked.dek, locked.data);
  await fs.writeFile(target, changed);
  await assert.rejects(invoke({ op: 'reset', password: 'new long password' }), /변경/);
  assert.deepEqual(await fs.readFile(target), changed);
  await invoke({ op: 'open' });
  await invoke({ op: 'reset', password: 'new long password' });
  const reset = classtimeFile.parse(await fs.readFile(target));
  assert.equal(classtimeFile.decrypt(reset, await classtimeFile.unlockWithPassword(reset, '학생', 'new long password')).profile.name, '학생');
});

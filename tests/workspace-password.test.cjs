'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { registerWorkspaceHandlers } = require('../electron/workspace-ipc.cjs');
const { passwordRecord, verifyPassword } = require('../core/workspace-password.cjs');
test('선택형 교사 비밀번호: 설정·취소·오답·재열기·변경·해제', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-teacher-password-'));
  const target = path.join(dir, 'teacher.classworkspace');
  let answer = null;
  function instance() {
    const handlers = new Map();
    const api = registerWorkspaceHandlers({ handle: (channel, handler) => handlers.set(channel, handler) }, {
      showSaveDialog: async () => ({ canceled: false, filePath: target }),
      showOpenDialog: async () => ({ canceled: false, filePaths: [target] })
    }, undefined, null, undefined, null, null, null, null, async () => answer);
    return { api, invoke: (name, payload) => handlers.get(name)(null, payload) };
  }
  const a = instance(), b = instance();
  t.after(async () => { a.api.close(); b.api.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const saved = await a.invoke('workspace:create');
  const workspaceId = saved.workspace.id;
  assert.deepEqual(a.invoke('workspace:password-status'), { enabled: false });
  await assert.rejects(a.invoke('workspace:password-change', { workspaceId, nextPassword: 'short' }), /12~128/);
  const old = 'correct long passphrase', next = 'a different long passphrase';
  assert.deepEqual(await a.invoke('workspace:password-change', { workspaceId, nextPassword: old }), { enabled: true });
  const record = passwordRecord(target);
  assert.ok(record && !record.includes(old));
  assert.equal(await verifyPassword(record, old), true);
  a.api.close();
  assert.equal(await b.invoke('workspace:open'), null);
  assert.equal(b.api.hasOpenWorkspace(), false);
  answer = 'wrong long passphrase';
  await assert.rejects(b.invoke('workspace:open'), /비밀번호가 맞지/);
  assert.equal(b.api.hasOpenWorkspace(), false);
  answer = old;
  assert.equal((await b.invoke('workspace:open')).workspace.id, workspaceId);
  await assert.rejects(b.invoke('workspace:password-change', { workspaceId, currentPassword: 'wrong long passphrase', remove: true }), /맞지/);
  assert.deepEqual(await b.invoke('workspace:password-change', { workspaceId, currentPassword: old, nextPassword: next }), { enabled: true });
  b.api.close();
  answer = old;
  await assert.rejects(a.invoke('workspace:open'), /맞지/);
  answer = next;
  assert.equal((await a.invoke('workspace:open')).workspace.id, workspaceId);
  assert.deepEqual(await a.invoke('workspace:password-change', { workspaceId, currentPassword: next, remove: true }), { enabled: false });
  a.api.close();
  answer = null;
  assert.equal((await b.invoke('workspace:open')).workspace.id, workspaceId);
  assert.equal(passwordRecord(target), null);
});

test('비밀번호 확인 도중 원본 리비전이 바뀌면 이전 저장본을 열지 않는다', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-password-race-'));
  const target = path.join(dir, 'teacher.classworkspace');
  const { updateWorkspace } = require('../core/workspace-store.cjs');
  const handlers = new Map();
  let changeDuringPrompt = false;
  const password = 'long race test password';
  const api = registerWorkspaceHandlers({ handle: (name, fn) => handlers.set(name, fn) }, {
    showSaveDialog: async () => ({ canceled: false, filePath: target }),
    showOpenDialog: async () => ({ canceled: false, filePaths: [target] })
  }, undefined, null, undefined, null, null, null, null, async () => {
    if (changeDuringPrompt) updateWorkspace(target, store => {
      const saved = store.load();
      return store.save({ ...saved.workspace, title: '외부 변경' }, saved.revision);
    });
    return password;
  });
  t.after(async () => { api.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const saved = await handlers.get('workspace:create')();
  await handlers.get('workspace:password-change')(null, { workspaceId: saved.workspace.id, nextPassword: password });
  api.close();
  changeDuringPrompt = true;
  await assert.rejects(handlers.get('workspace:open')(), /변경/);
  assert.equal(api.hasOpenWorkspace(), false);
  changeDuringPrompt = false;
  assert.equal((await handlers.get('workspace:open')()).workspace.title, '외부 변경');
});

test('손상된 교사 비밀번호 기록은 JSON 오류 대신 손상 안내로 거부한다', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-password-damaged-'));
  const target = path.join(dir, 'teacher.classworkspace');
  const { updateWorkspace } = require('../core/workspace-store.cjs');
  const handlers = new Map();
  const api = registerWorkspaceHandlers({ handle: (name, fn) => handlers.set(name, fn) }, {
    showSaveDialog: async () => ({ canceled: false, filePath: target }),
    showOpenDialog: async () => ({ canceled: false, filePaths: [target] })
  });
  t.after(async () => { api.close(); await fs.rm(dir, { recursive: true, force: true }); });
  await handlers.get('workspace:create')();
  api.close();
  updateWorkspace(target, store => {
    store.db.exec('CREATE TABLE IF NOT EXISTS secrets(name TEXT PRIMARY KEY, document TEXT NOT NULL) STRICT');
    store.db.prepare('INSERT INTO secrets(name, document) VALUES (?, ?)').run('editor-password', '{not json');
  });
  assert.throws(() => passwordRecord(target), error => !(error instanceof SyntaxError) && /손상/.test(error.message));
});

'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { registerWorkspaceHandlers } = require('../electron/workspace-ipc.cjs');

test('워크스페이스 IPC 생성·재열기·복원·취소·기존 파일 보호', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'classtime-workspace-ipc-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const filename = path.join(dir, '선생님.classworkspace');
  const handlers = new Map(); let canceled = false, selected = filename;
  const ipc = { handle: (channel, handler) => handlers.set(channel, handler) };
  const dialog = { showSaveDialog: async () => ({ canceled, filePath: selected }),
    showOpenDialog: async () => ({ canceled, filePaths: [selected] }) };
  registerWorkspaceHandlers(ipc, dialog);
  const invoke = (channel, payload) => handlers.get(channel)(null, payload);
  assert.throws(() => invoke('workspace:history'), /먼저/);
  const first = await invoke('workspace:create');
  const next = invoke('workspace:save', { workspace: { ...first.workspace, title: '수정' }, revision: first.revision });
  assert.equal(next.revision, 2);
  assert.equal((await invoke('workspace:open')).workspace.title, '수정');
  assert.equal(invoke('workspace:restore', { targetRevision: 1, revision: 2 }).workspace.title, '새 워크스페이스');
  assert.equal(invoke('workspace:history').length, 3);
  const before = await fs.readFile(filename);
  await assert.rejects(invoke('workspace:create'), { code: 'EEXIST' });
  assert.deepEqual(await fs.readFile(filename), before);
  canceled = true;
  assert.equal(await invoke('workspace:open'), null);
  assert.equal(await invoke('workspace:create'), null);
  canceled = false; selected = path.join(dir, '손상.classworkspace');
  await fs.writeFile(selected, 'broken');
  await assert.rejects(invoke('workspace:open'));
  assert.equal(invoke('workspace:history').length, 3, '잘못된 파일 열기 후 기존 작업 유지');
});

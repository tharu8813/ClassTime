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
  const history = invoke('workspace:history');
  assert.equal(history.length, 3);
  assert.equal(history.find(item => item.revision === 2).outline.title, '수정');
  assert.equal(invoke('workspace:save', { workspace: { ...first.workspace, title: '직접' }, revision: history[0].revision, reason: 'manual' }).revision, 4);
  assert.equal(invoke('workspace:history')[0].reason, 'manual');
  assert.equal(invoke('workspace:save', { workspace: { ...first.workspace, title: '거절된 이유' }, revision: 4, reason: 'restore:1' }).revision, 5);
  assert.equal(invoke('workspace:history')[0].reason, 'save');
  const before = await fs.readFile(filename);
  await assert.rejects(invoke('workspace:create'), { code: 'EEXIST' });
  assert.deepEqual(await fs.readFile(filename), before);
  canceled = true;
  assert.equal(await invoke('workspace:open'), null);
  assert.equal(await invoke('workspace:create'), null);
  canceled = false; selected = path.join(dir, '손상.classworkspace');
  await fs.writeFile(selected, 'broken');
  await assert.rejects(invoke('workspace:open'));
  assert.equal(invoke('workspace:history').length, 5, '잘못된 파일 열기 후 기존 작업 유지');
});

test('교사용 실행 작업이 완료될 때까지 중복 실행과 중지가 유지된다', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'classtime-execution-ipc-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const filename = path.join(dir, '실행.classworkspace');
  const handlers = new Map();
  const ipc = { handle: (channel, handler) => handlers.set(channel, handler) };
  const dialog = { showSaveDialog: async () => ({ canceled: false, filePath: filename }) };
  let activeSignal, finishExecution, starts = 0;
  const fakeRunner = ({ signal }) => new Promise(resolve => {
    starts++; activeSignal = signal; finishExecution = resolve;
  });
  registerWorkspaceHandlers(ipc, dialog, () => ({}), null, { runProblem: fakeRunner, judge: fakeRunner });
  const invoke = (channel, payload) => handlers.get(channel)(null, payload);
  const created = await invoke('workspace:create');
  const workspace = structuredClone(created.workspace);
  workspace.lessons = [{ id: 'lesson', title: '수업', settings: {}, problems: [{
    id: 'problem', title: '실행 중단', type: 'console', description: '', points: 10, settings: {},
    files: [{ id: 'source', path: 'Main.java', content: 'public class Main {}', readOnly: false }],
    tests: []
  }] }];
  invoke('workspace:save', { workspace, revision: created.revision });
  const request = { lessonId: 'lesson', problemId: 'problem', mode: 'run' };
  const running = invoke('workspace:execute', request);
  assert.equal(starts, 1);
  await assert.rejects(invoke('workspace:execute', request), /이미 실행 중/);
  assert.equal(invoke('workspace:stop'), true);
  assert.equal(activeSignal.aborted, true, '실행 중 중지 요청은 실제 실행의 AbortSignal에 전달');
  finishExecution({ exitCode: -1, canceled: true });
  assert.deepEqual(await running, { exitCode: -1, canceled: true });
  const restarted = invoke('workspace:execute', request);
  assert.equal(starts, 2, '실행이 끝나면 다음 실행 가능');
  finishExecution({ exitCode: 0, stdout: 'ok' });
  assert.deepEqual(await restarted, { exitCode: 0, stdout: 'ok' });
});

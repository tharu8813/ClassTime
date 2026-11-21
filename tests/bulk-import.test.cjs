'use strict';
// T28 대량 제출 가져오기: 중복·손상·크기 초과 파일이 섞여도 배치를 끝까지 처리하고,
// 성적 저장소에 제출이 한 번씩만 들어가는지 확인한다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { registerWorkspaceHandlers } = require('../electron/workspace-ipc.cjs');
const { registerGradebookHandlers } = require('../electron/gradebook-ipc.cjs');
const { createSubmission } = require('../core/submission.cjs');
const { newSession } = require('../core/learning.cjs');
const { LIMITS } = require('../core/package-engine.cjs');

test('대량 제출 가져오기는 중복·손상 파일을 건너뛰고 나머지를 모두 등록한다', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-bulk-'));
  t.after(async () => {
    assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
    await fs.rm(root, { recursive: true, force: true });
  });
  let savePath = path.join(root, 'teacher.classworkspace');
  let openPaths = [];
  const dialog = {
    showSaveDialog: async () => ({ canceled: false, filePath: savePath }),
    showOpenDialog: async () => ({ canceled: false, filePaths: openPaths }),
    showMessageBox: async () => ({ response: 0 })
  };
  const handlers = new Map();
  const ipc = { handle: (name, handler) => handlers.set(name, handler) };
  const invoke = (name, payload) => handlers.get(name)({ sender: { isDestroyed: () => true } }, payload);
  const workspaceApi = registerWorkspaceHandlers(ipc, dialog, () => ({}));
  registerGradebookHandlers(ipc, dialog, workspaceApi, () => ({}));

  const created = await invoke('workspace:create'), workspace = created.workspace;
  // Python keeps the official check out of javac, so this stays an import test.
  workspace.lessons.push({ id: 'l', title: '수업', settings: { language: 'python' }, problems: [{
    id: 'p', title: '문제', type: 'console', description: '', points: 10, settings: {},
    files: [{ id: 'f', path: 'main.py', content: 'print(1)', readOnly: false }],
    tests: [{ id: 't', type: 'console', visibility: 'private', input: '', expectedOutput: '1\n', weight: 1, required: true }] }] });
  await invoke('workspace:save', { workspace, revision: created.revision });
  openPaths = [savePath];
  const reopened = await invoke('workspace:open');
  const authority = reopened.workspace;

  const distribution = { id: 'dist-1', contentHash: 'a'.repeat(64), metadata: { workspaceId: workspace.id, contentVersion: 1 } };
  async function writeSubmission(name, index) {
    const session = newSession({ id: `student-${index}`, name: `학생${index}`, className: '1', number: String(index) }, authority, distribution);
    session.codes.f = `print(${index})`;
    const file = path.join(root, name);
    await fs.writeFile(file, Buffer.from((await createSubmission(session)).buffer));
    return file;
  }

  const valid = [];
  for (let index = 1; index <= 12; index++) valid.push(await writeSubmission(`s${index}.classresult`, index));
  // Same file submitted twice, a file that is not a package, and one over the size limit.
  const duplicate = path.join(root, 'duplicate.classresult');
  await fs.copyFile(valid[0], duplicate);
  const broken = path.join(root, 'broken.classresult');
  await fs.writeFile(broken, Buffer.from('not a package at all'));
  const huge = path.join(root, 'huge.classresult');
  await fs.writeFile(huge, Buffer.alloc(LIMITS.compressed + 1024));

  openPaths = [...valid, duplicate, broken, huge];
  const results = await invoke('teacher:import-results');
  assert.equal(results.length, openPaths.length, '모든 파일이 결과에 보고돼야 한다');
  const accepted = results.filter(entry => entry.id && !entry.duplicate);
  const duplicates = results.filter(entry => entry.duplicate);
  const failures = results.filter(entry => entry.error);
  assert.equal(accepted.length, 12);
  assert.equal(duplicates.length, 1, '같은 제출 ID는 중복으로 표시돼야 한다');
  assert.equal(failures.length, 2, '손상 파일과 크기 초과 파일만 실패해야 한다');
  assert.match(failures.map(entry => entry.error).join(' '), /크기 제한 초과/);

  const book = await invoke('teacher:gradebook');
  assert.equal(book.records.length, 12, '중복 제출이 저장소에 두 번 들어가면 안 된다');
  assert.equal(new Set(book.records.map(record => record.id)).size, 12);
  assert.equal(book.students.length, 12);
  assert.ok(book.students.every(student => student.status === 'pending'), '새 학생은 승인 대기여야 한다');
  // Verification runs for every accepted submission; python has no official check, so each
  // one is recorded as unavailable rather than silently scored zero.
  assert.ok(book.records.every(record => record.score === null));

  // A second import of the same files adds nothing new.
  const again = await invoke('teacher:import-results');
  assert.equal(again.filter(entry => entry.duplicate).length, 13);
  assert.equal((await invoke('teacher:gradebook')).records.length, 12);
});

test('한 번에 가져오는 제출은 300개로 제한하고 진행률을 알린다', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-bulk-cap-'));
  t.after(async () => {
    assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
    await fs.rm(root, { recursive: true, force: true });
  });
  let savePath = path.join(root, 'teacher.classworkspace');
  let openPaths = [];
  const dialog = {
    showSaveDialog: async () => ({ canceled: false, filePath: savePath }),
    showOpenDialog: async () => ({ canceled: false, filePaths: openPaths }),
    showMessageBox: async () => ({ response: 0 })
  };
  const handlers = new Map();
  const ipc = { handle: (name, handler) => handlers.set(name, handler) };
  const progress = [];
  const sender = { isDestroyed: () => false, send: (channel, payload) => progress.push({ channel, ...payload }) };
  const invoke = (name, payload) => handlers.get(name)({ sender }, payload);
  const workspaceApi = registerWorkspaceHandlers(ipc, dialog, () => ({}));
  registerGradebookHandlers(ipc, dialog, workspaceApi, () => ({}));

  const created = await invoke('workspace:create'), workspace = created.workspace;
  workspace.lessons.push({ id: 'l', title: '수업', settings: { language: 'python' }, problems: [{
    id: 'p', title: '문제', type: 'console', description: '', points: 10, settings: {},
    files: [{ id: 'f', path: 'main.py', content: 'print(1)', readOnly: false }],
    tests: [{ id: 't', type: 'console', visibility: 'private', input: '', expectedOutput: '1\n', weight: 1, required: true }] }] });
  await invoke('workspace:save', { workspace, revision: created.revision });
  openPaths = [savePath];
  const authority = (await invoke('workspace:open')).workspace;

  const session = newSession({ id: 'one', name: '학생', className: '1', number: '1' }, authority,
    { id: 'dist-1', contentHash: 'a'.repeat(64), metadata: { workspaceId: workspace.id, contentVersion: 1 } });
  const first = path.join(root, 'first.classresult');
  await fs.writeFile(first, Buffer.from((await createSubmission(session)).buffer));
  // Copies of one submission stay cheap: each is detected as a duplicate, not re-verified.
  const copies = [first];
  for (let index = 1; index < 320; index++) {
    const copy = path.join(root, `copy-${index}.classresult`);
    await fs.copyFile(first, copy);
    copies.push(copy);
  }
  openPaths = copies;
  const results = await invoke('teacher:import-results');
  assert.equal(results.length, 320, '상한을 넘는 파일도 결과에 보고돼야 한다');
  assert.equal(results.filter(entry => entry.duplicate).length, 299);
  const overflow = results.filter(entry => /한 번에/.test(entry.error || ''));
  assert.equal(overflow.length, 20, '상한을 넘은 파일은 이유와 함께 알려야 한다');
  assert.equal((await invoke('teacher:gradebook')).records.length, 1);
  assert.equal(progress.length, 300, '파일마다 진행률을 보내야 한다');
  assert.deepEqual(progress.at(-1), { channel: 'teacher:verification', completed: 300, total: 300 });
});

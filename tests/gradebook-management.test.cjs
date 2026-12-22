'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { registerGradebookHandlers, fileStem } = require('../electron/gradebook-ipc.cjs');
const { Gradebook } = require('../core/gradebook.cjs');
const { WorkspaceStore } = require('../core/workspace-store.cjs');
const { createWorkspace } = require('../core/workspace.cjs');
const { newSession } = require('../core/learning.cjs');
const { workspaceBackupDirectory } = require('../core/workspace-files.cjs');
async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-grade-management-')), filename = path.join(root, 'teacher.classworkspace');
  const userData = path.join(root, 'app-data');
  t.after(async () => { assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)); await fs.rm(root, { recursive: true, force: true }); });
  const w = createWorkspace(), store = new WorkspaceStore(filename, { create: true }); store.save(w, 0); store.close();
  const book = new Gradebook(filename, { shared: true });
  book.add({ session: newSession({ id: 's', name: '=테스트', className: '1', number: '1' }, w, { id: 'd', metadata: {} }), manifest: { id: 'submission', contentHash: 'hash', metadata: { distributionId: 'd', distributionHash: 'a'.repeat(64) } } }, w.id);
  book.recordVerification('submission', { id: 'v', status: 'verified', score: 10 }); book.close();
  const state = { response: 0, saveCanceled: false, target: path.join(root, 'export'), notices: [] }, handlers = new Map();
  const api = registerGradebookHandlers({ handle: (channel, handler) => handlers.set(channel, handler) }, {
    showMessageBox: async options => { state.notices.push(options); return { response: state.response }; },
    showSaveDialog: async options => { state.saveOptions = options; return { canceled: state.saveCanceled, filePath: state.target }; }
  }, { getFilename: () => filename }, () => ({}), null, null, userData);
  return { root, filename, userData, state, api, invoke: (channel, payload) => handlers.get(channel)({}, payload),
    read(callback) { const current = new Gradebook(filename, { shared: true }); try { return callback(current); } finally { current.close(); } } };
}
test('교사 삭제 IPC는 취소 시 보존하고 삭제 전 전체 DB 백업을 반환한다', async t => {
  const app = await setup(t); app.state.response = 1;
  assert.equal(await app.invoke('teacher:submission-delete', { id: 'submission' }), null);
  assert.equal(app.read(book => book.records().length), 1);
  app.state.response = 0;
  const deleted = await app.invoke('teacher:student-delete', { id: 's' });
  assert.match(app.state.notices.at(-1).detail, /제출 1개/); assert.match(app.state.notices.at(-1).detail, /이전 기록이 남/);
  assert.equal(app.read(book => book.records().length), 0); assert.equal(app.read(book => book.students().length), 0);
  const backup = new Gradebook(deleted.backup, { shared: true });
  try { assert.equal(backup.records().length, 1); assert.equal(backup.history('submission').length, 1); assert.equal(backup.students().length, 1); } finally { backup.close(); }
});
test('교사 삭제 IPC는 백업 실패 시 현재 학생·제출·검증을 삭제하지 않는다', async t => {
  const app = await setup(t), backupDirectory = workspaceBackupDirectory(app.filename, app.userData);
  await fs.mkdir(path.dirname(backupDirectory), { recursive: true });
  await fs.writeFile(backupDirectory, 'not a directory');
  await assert.rejects(app.invoke('teacher:submission-delete', { id: 'submission' }));
  assert.equal(app.read(book => book.records().length), 1); assert.equal(app.read(book => book.history('submission').length), 1);
  assert.equal(app.read(book => book.students().length), 1);
});
test('CSV IPC는 교사 DB로 생성하고 취소·범위·확장자를 처리한다', async t => {
  const app = await setup(t); app.state.saveCanceled = true;
  assert.equal(await app.invoke('teacher:export-csv', { scope: 'latest' }), null);
  app.state.saveCanceled = false;
  const exported = await app.invoke('teacher:export-csv', { scope: 'latest', rows: [['forged', 9999]] });
  assert.equal(exported.path, app.state.target + '.csv'); assert.equal(exported.count, 1);
  const content = await fs.readFile(exported.path, 'utf8');
  assert.ok(content.startsWith('\ufeff'));
  assert.ok(content.includes("'=테스트")); assert.ok(content.includes('"10"')); assert.equal(content.includes('9999'), false);
  await assert.rejects(app.invoke('teacher:export-csv', { scope: 'unknown' }), /범위/);
  app.state.target = path.join(app.root, 'directory.csv'); await fs.mkdir(app.state.target);
  await assert.rejects(app.invoke('teacher:export-csv', { scope: 'all' }));
  assert.equal(app.read(book => book.records().length), 1);
});

test('진행 중인 재채점과 삭제는 겹치지 않는다', async t => {
  const app = await setup(t);
  const grading = app.invoke('teacher:regrade', { id: 'submission' });
  assert.match(app.api.busyReason(), /재채점/);
  await assert.rejects(app.invoke('teacher:submission-delete', { id: 'submission' }), /재채점이 끝난/);
  await grading;
  assert.equal(app.api.busyReason(), null);
  assert.equal(app.read(book => book.records().length), 1);
  assert.ok(await app.invoke('teacher:submission-delete', { id: 'submission' }));
  assert.equal(app.read(book => book.records().length), 0);
});

test('재채점 완료 후 별도 자동 백업은 새 검증 이력까지 포함한다', async t => {
  const app = await setup(t);
  const result = await app.invoke('teacher:regrade', { id: 'submission' });
  assert.equal(result.warning, undefined);
  const dir = workspaceBackupDirectory(app.filename, app.userData);
  const expected = app.read(book => book.history('submission'));
  assert.equal(expected.length, 2);
  const files = (await fs.readdir(dir)).filter(name => name.startsWith('auto-'));
  assert.ok(files.length >= 1);
  let found = false;
  for (const name of files) {
    const book = new Gradebook(path.join(dir, name), { shared: true });
    try { if (book.history('submission').length === expected.length) { assert.deepEqual(book.history('submission'), expected); found = true; } }
    finally { book.close(); }
  }
  assert.equal(found, true);
});
test('새 학생 등록 후 자동 백업을 생성한다', async t => {
  const app = await setup(t);
  const saved = await app.invoke('teacher:student-save', { name: '새 학생', grade: '1', className: '2', number: '3' });
  assert.equal(saved.warning, undefined);
  const dir = workspaceBackupDirectory(app.filename, app.userData);
  let found = false;
  for (const name of (await fs.readdir(dir)).filter(n => n.startsWith('auto-'))) {
    const book = new Gradebook(path.join(dir, name), { shared: true });
    try { if (book.students().some(s => s.id === saved.id)) found = true; } finally { book.close(); }
  }
  assert.equal(found, true);
});

test('일괄 재채점은 부분 오류에도 계속 처리하고 마지막 검증 이력을 백업한다', async t => {
  const app = await setup(t);
  const store = new WorkspaceStore(app.filename);
  const workspaceId = store.load().workspace.id; store.close();
  const book = new Gradebook(app.filename, { shared: true });
  try {
    const original = book.submission('submission');
    for (let i = 0; i < 12; i++) book.add({ session: original.session, manifest: { ...original.manifest, id: 'batch-' + i, contentHash: 'hash-' + i } }, workspaceId);
  } finally { book.close(); }
  const ids = ['missing', ...Array.from({ length: 12 }, (_, i) => 'batch-' + i)];
  const pending = app.invoke('teacher:regrade-batch', { ids, workspaceId });
  await assert.rejects(app.invoke('teacher:submission-delete', { id: 'submission' }), /재채점이 끝난/);
  const result = await pending;
  assert.equal(result.remaining, 0); assert.equal(result.warning, null);
  assert.equal(result.results.length, 13); assert.match(result.results[0].error, /제출 기록/);
  assert.ok(result.results.slice(1).every(entry => !entry.error));
  const dir = workspaceBackupDirectory(app.filename, app.userData);
  const backups = (await fs.readdir(dir)).filter(name => name.startsWith('auto-'));
  assert.equal(backups.length, 3, '배치 전, 10건 완료, 마지막 2건 완료 후 백업');
  let found = false;
  for (const name of backups) {
    const copy = new Gradebook(path.join(dir, name), { shared: true });
    try { if (ids.slice(1).every(id => copy.history(id).length === 1)) found = true; } finally { copy.close(); }
  }
  assert.equal(found, true);
  await assert.rejects(app.invoke('teacher:regrade-batch', { ids: ['batch-0', 'batch-0'], workspaceId }), /중복/);
  await assert.rejects(app.invoke('teacher:regrade-batch', { ids: ['batch-0'], workspaceId: 'other' }), /바뀌었습니다/);
});

test('Phase 7: 실제 SQLite 성적 조회 핸들러 및 직렬화 크기 측정', async t => {
  const app = await setup(t);
  const count = 500, students = 100;
  const book = new Gradebook(app.filename, { shared: true });
  try {
    const original = book.submission('submission');
    // Use the production insertion and verification APIs. No runtime execution.
    for (let i = 0; i < count; i++) {
      const session = structuredClone(original.session);
      session.profile = { ...session.profile, id: 'perf-student-' + (i % students), name: '측정 학생 ' + (i % students) };
      const id = 'perf-submission-' + i;
      book.add({ session, manifest: { ...original.manifest, id, contentHash: 'perf-hash-' + i } }, session.workspace.id);
      book.recordVerification(id, { id: 'perf-verification-' + i, status: 'verified', score: i % 101 });
    }
  } finally { book.close(); }
  const samples = [], sizes = [];
  for (let i = 0; i < 3; i++) {
    const start = performance.now();
    const data = await app.invoke('teacher:gradebook');
    const handlerMs = performance.now() - start;
    assert.equal(data.students.length, students + 1);
    assert.equal(data.records.length, count + 1);
    const serializationStart = performance.now();
    const serialized = require('node:v8').serialize(data);
    const serializeMs = performance.now() - serializationStart;
    const restored = require('node:v8').deserialize(serialized);
    assert.deepEqual(restored, data);
    samples.push({ handlerMs, serializeMs });
    sizes.push({ jsonUtf8Bytes: Buffer.byteLength(JSON.stringify(data), 'utf8'), v8Bytes: serialized.byteLength });
  }
  t.diagnostic(JSON.stringify({ method: 'real SQLite + direct IPC handler, v8 serialization proxy; no Electron transport', students: students + 1, records: count + 1, samples, sizes }));
});

test('성적표·복원용 제출 파일의 기본 이름은 워크스페이스 제목을 쓰고 경로 문자를 넣지 않는다', async t => {
  const app = await setup(t); app.state.saveCanceled = true;
  assert.equal(await app.invoke('teacher:export-csv', { scope: 'all' }), null);
  assert.match(app.state.saveOptions.defaultPath, /_제출이력\.csv$/);
  assert.doesNotMatch(app.state.saveOptions.defaultPath, /^ClassTime_/);
  assert.equal(await app.invoke('teacher:submission-export', { id: 'submission' }), null);
  assert.equal(app.state.saveOptions.defaultPath, '1반_1번_=테스트_제출1.classresult');
  assert.equal(fileStem('1반_2번_..\\..\\a/b:c*?_제출1'), '1반_2번_.._.._a_b_c___제출1');
  assert.equal(fileStem('  수업. '), '수업');
  assert.equal(fileStem(''), '');
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { Gradebook, verifySubmission, officialScore } = require('../core/gradebook.cjs');
const { createWorkspace, normalizeWorkspace } = require('../core/workspace.cjs');
const { newSession } = require('../core/learning.cjs');
function fixture() {
  const w = createWorkspace('교사 수업'); w.settings = { officialScore: 'private' };
  w.lessons.push({ id: 'l', title: '수업', settings: {}, problems: [{ id: 'p', title: '문제', description: '', type: 'console', points: 20,
    settings: {}, files: [{ id: 'f', path: 'Main.java', content: 'starter', readOnly: false }],
    tests: [{ id: 't', type: 'console', visibility: 'private', weight: 1, required: true, input: '', expectedOutput: 'private expectation' }] }] });
  const authority = normalizeWorkspace(w), session = newSession({ id: 's', name: '학생', className: '1', number: '1' }, authority,
    { id: 'd', contentHash: 'a'.repeat(64), metadata: { workspaceId: w.id, contentVersion: 1 } });
  session.codes.f = 'latest code';
  return { authority, imported: { session, manifest: { id: 'submission-1', contentHash: 'b'.repeat(64), metadata: { workspaceId: w.id, distributionId: 'd', distributionHash: 'a'.repeat(64) } } } };
}
test('신규 학생 승인·중복 감지·검증 이력·실패 후 공식 점수 보존', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-gradebook-')), book = new Gradebook(path.join(dir, 'grades.db'));
  t.after(() => { book.close(); assert.ok(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep)); fs.rmSync(dir, { recursive: true, force: true }); });
  const { authority, imported } = fixture();
  assert.equal(book.add(imported, authority.id).duplicate, false); assert.equal(book.records()[0].studentId, null);
  assert.equal(book.add(imported, authority.id).duplicate, true);
  assert.throws(() => book.add({ ...imported, manifest: { ...imported.manifest, contentHash: 'different' } }, authority.id), /내용/);
  book.recordVerification('submission-1', { id: 'v1', status: 'verified', score: 20 }); assert.equal(book.records()[0].status, 'pending-approval');
  book.approve('s'); assert.equal(book.records()[0].status, 'verified');
  book.recordVerification('submission-1', { id: 'v2', status: 'verified', score: 10 });
  book.recordVerification('submission-1', { id: 'v3', status: 'unavailable', score: null });
  assert.equal(book.records()[0].score, 10); assert.equal(book.history('submission-1').length, 3); assert.equal(book.approvalHistory().length, 1);
});
test('공식 채점은 제출 시점 최신 코드와 교사 저장소의 비공개 테스트를 사용', async () => {
  const { authority, imported } = fixture(); let inspected = false;
  const verification = await verifySubmission({ ...imported, id: imported.manifest.id }, authority, { judge: async options => {
    assert.equal(options.files[0].content, 'latest code'); assert.equal(options.tests[0].expectedOutput, 'private expectation'); inspected = true;
    return { passed: true, available: true, score: 20, details: [] };
  } });
  assert.equal(inspected, true); assert.equal(verification.score, 20); assert.equal(verification.status, 'verified');
  assert.equal((await verifySubmission({ ...imported, id: 'x' }, null)).score, null);
});
test('공식 점수 가중치 미지정·환경 장애는 0점 처리하지 않음', () => {
  assert.equal(officialScore({ officialScore: 'weighted' }, { available: true, score: 10 }, { available: true, score: 0 }), null);
  assert.equal(officialScore({ officialScore: 'weighted', localWeight: .25 }, { available: true, score: 20 }, { available: true, score: 0 }), 5);
  assert.equal(officialScore({ officialScore: 'private' }, null, { available: false, score: 0 }), null);
});
test('워크스페이스 DB 백업은 학생 승인·제출·검증 이력을 함께 보존', t => {
  const { WorkspaceStore } = require('../core/workspace-store.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-grade-backup-')), filename = path.join(root, 'teacher.db');
  t.after(() => { assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)); fs.rmSync(root, { recursive: true, force: true }); });
  const { authority, imported } = fixture(); const store = new WorkspaceStore(filename, { create: true }); store.save(authority, 0); store.close();
  const book = new Gradebook(filename, { shared: true }); book.add(imported, authority.id); book.approve('s'); book.recordVerification('submission-1', { id: 'v', status: 'verified', score: 20 }); book.close();
  const reopened = new WorkspaceStore(filename), backup = reopened.backup(); reopened.close();
  const restored = new Gradebook(backup, { shared: true });
  assert.equal(restored.records()[0].score, 20); assert.equal(restored.students()[0].status, 'approved'); assert.equal(restored.history('submission-1').length, 1); restored.close();
});
test('별도 성적 DB를 원본 변경 없이 통합하고 중복 이관하지 않음', t => {
  const { WorkspaceStore, updateWorkspace } = require('../core/workspace-store.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-grade-migrate-')), filename = path.join(root, 'teacher.db');
  t.after(() => { assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)); fs.rmSync(root, { recursive: true, force: true }); });
  const { authority, imported } = fixture(); const store = new WorkspaceStore(filename, { create: true }); store.save(authority, 0); store.close();
  const legacy = new Gradebook(`${filename}.grades.sqlite`); legacy.add(imported, authority.id); legacy.close();
  const before = fs.readFileSync(`${filename}.grades.sqlite`); updateWorkspace(filename, () => {}); updateWorkspace(filename, () => {});
  const merged = new Gradebook(filename, { shared: true }); assert.equal(merged.records().length, 1); merged.close(); assert.deepEqual(fs.readFileSync(`${filename}.grades.sqlite`), before);
});

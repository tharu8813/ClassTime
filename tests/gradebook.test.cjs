const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { Gradebook, verifySubmission } = require('../core/gradebook.cjs');
const { createWorkspace, normalizeWorkspace } = require('../core/workspace.cjs');
const { newSession } = require('../core/learning.cjs');
function fixture() {
  const w = createWorkspace('교사 수업'); w.settings = { officialScore: 'private', localWeight: .5 }; // removed settings from older files are ignored
  w.lessons.push({ id: 'l', title: '수업', settings: {}, problems: [{ id: 'p', title: '문제', description: '', type: 'console', points: 20,
    settings: {}, files: [{ id: 'f', path: 'Main.java', content: 'starter', readOnly: false }],
    tests: [{ id: 't', type: 'console', weight: 1, required: true, input: '', expectedOutput: 'teacher expectation' }] }] });
  const authority = normalizeWorkspace(w), session = newSession({ id: 's', name: '학생', className: '1', number: '1' }, authority,
    { id: 'd', contentHash: 'a'.repeat(64), metadata: { workspaceId: w.id, contentVersion: 1 } });
  session.codes.f = 'latest code';
  return { authority, imported: { session, manifest: { id: 'submission-1', contentHash: 'b'.repeat(64), metadata: { workspaceId: w.id, distributionId: 'd', distributionHash: 'a'.repeat(64) } } } };
}
test('신규 학생 자동 등록·중복 감지·검증 이력·실패 후 공식 점수 보존', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-gradebook-')), book = new Gradebook(path.join(dir, 'grades.db'));
  t.after(() => { book.close(); assert.ok(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep)); fs.rmSync(dir, { recursive: true, force: true }); });
  const { authority, imported } = fixture();
  assert.equal(book.add(imported, authority.id).duplicate, false); assert.equal(book.records()[0].studentId, 's'); assert.equal(book.students()[0].status, 'approved');
  assert.equal(book.add(imported, authority.id).duplicate, true);
  assert.throws(() => book.add({ ...imported, manifest: { ...imported.manifest, contentHash: 'different' } }, authority.id), /내용/);
  book.recordVerification('submission-1', { id: 'v1', status: 'verified', score: 20 }); assert.equal(book.records()[0].status, 'verified');
  book.recordVerification('submission-1', { id: 'v2', status: 'verified', score: 10 });
  book.recordVerification('submission-1', { id: 'v3', status: 'unavailable', score: null });
  assert.equal(book.records()[0].score, 10); assert.equal(book.history('submission-1').length, 3);
});
test('학습 파일을 잃은 학생의 새 서명 키를 교사가 다시 등록할 수 있음', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-gradebook-key-')), book = new Gradebook(path.join(dir, 'grades.db'));
  t.after(() => { book.close(); assert.ok(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep)); fs.rmSync(dir, { recursive: true, force: true }); });
  const { authority, imported } = fixture(), keyA = 'a'.repeat(64), keyB = 'b'.repeat(64);
  book.add({ ...imported, signer: { id: 's', publicKey: keyA } }, authority.id);
  assert.equal(book.students()[0].publicKey, keyA);
  const second = structuredClone(imported); second.manifest.id = 'submission-2'; second.signer = { id: 's', publicKey: keyB };
  assert.equal(book.add(second, authority.id).signature, 'key-changed');
  assert.equal(book.records().find(record => record.id === 'submission-2').official, false);
  book.resetStudentKey('s');
  assert.equal(book.students()[0].publicKey, undefined);
  const third = structuredClone(imported); third.manifest.id = 'submission-3'; third.signer = { id: 's', publicKey: keyB };
  assert.equal(book.add(third, authority.id).signature, 'signed');
  assert.equal(book.records().find(record => record.id === 'submission-3').official, true);
});
test('공식 채점은 제출 시점 최신 코드와 교사 저장소의 채점 테스트 전체를 사용', async () => {
  const { authority, imported } = fixture(); let inspected = false;
  const verification = await verifySubmission({ ...imported, id: imported.manifest.id }, authority, { judge: async options => {
    assert.equal(options.files[0].content, 'latest code'); assert.equal(options.tests[0].expectedOutput, 'teacher expectation'); inspected = true;
    return { passed: true, available: true, score: 20, details: [] };
  } });
  assert.equal(inspected, true); assert.equal(verification.score, 20); assert.equal(verification.status, 'verified');
  assert.equal((await verifySubmission({ ...imported, id: 'x' }, null)).score, null);
});
test('채점 환경 장애는 0점 처리하지 않고, 테스트가 없으면 점수를 내지 않음', async () => {
  const { authority, imported } = fixture();
  const broken = await verifySubmission({ ...imported, id: imported.manifest.id }, authority, { judge: async () => ({ available: false, score: 0, error: '실행 환경 없음', details: [] }) });
  assert.equal(broken.score, null); assert.equal(broken.status, 'unavailable'); assert.equal(broken.problems[0].error, '실행 환경 없음');
  const empty = structuredClone(authority); empty.lessons[0].problems[0].tests = [];
  const none = await verifySubmission({ ...imported, id: imported.manifest.id }, empty, { judge: async () => { throw new Error('호출되면 안 됨'); } });
  assert.equal(none.score, null); assert.match(none.problems[0].error, /채점 테스트가 없습니다/);
});
test('워크스페이스 DB 백업은 학생 승인·제출·검증 이력을 함께 보존', t => {
  const { WorkspaceStore } = require('../core/workspace-store.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-grade-backup-')), filename = path.join(root, 'teacher.db');
  t.after(() => { assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)); fs.rmSync(root, { recursive: true, force: true }); });
  const { authority, imported } = fixture(); const store = new WorkspaceStore(filename, { create: true }); store.save(authority, 0); store.close();
  const book = new Gradebook(filename, { shared: true }); book.add(imported, authority.id); book.recordVerification('submission-1', { id: 'v', status: 'verified', score: 20 }); book.close();
  const reopened = new WorkspaceStore(filename), backup = reopened.backup(); reopened.close();
  const restored = new Gradebook(backup, { shared: true });
  assert.equal(restored.records()[0].score, 20); assert.equal(restored.students()[0].status, 'approved'); assert.equal(restored.history('submission-1').length, 1); restored.close();
});
test('별도 성적 DB를 원본 변경 없이 통합하고 중복 이관하지 않음', t => {
  const { WorkspaceStore, updateWorkspace } = require('../core/workspace-store.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-grade-migrate-')), filename = path.join(root, 'teacher.db');
  t.after(() => { assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)); fs.rmSync(root, { recursive: true, force: true }); });
  const { authority, imported } = fixture(); const store = new WorkspaceStore(filename, { create: true }); store.save(authority, 0); store.close();
  const legacy = new Gradebook(`${filename}.grades.sqlite`); legacy.add(imported, authority.id);
  legacy.recordVerification('submission-1', { id: 'legacy-v', status: 'verified', score: 17 });
  legacy.db.exec('UPDATE submissions SET rowid = 42'); legacy.close();
  const before = fs.readFileSync(`${filename}.grades.sqlite`); updateWorkspace(filename, () => {}); updateWorkspace(filename, () => {});
  const merged = new Gradebook(filename, { shared: true }); assert.equal(merged.records().length, 1);
  assert.equal(merged.records()[0].score, 17); assert.equal(merged.records()[0].sequence, 42);
  assert.equal(merged.history('submission-1').length, 1);
  merged.close(); assert.deepEqual(fs.readFileSync(`${filename}.grades.sqlite`), before);
});

test('제출 비교는 접수 순서·공식 0점·파일 추가/삭제/이름 변경과 점수 기준을 구분한다', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-compare-')), book = new Gradebook(path.join(dir, 'grades.db'));
  t.after(() => { book.close(); assert.ok(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep)); fs.rmSync(dir, { recursive: true, force: true }); });
  const { authority, imported } = fixture();
  imported.session.workspace.lessons[0].problems[0].files.push({ id: 'removed', path: 'Old.java', content: 'old', readOnly: false });
  imported.session.codes.removed = 'old';
  book.add(imported, authority.id);
  const second = structuredClone(imported); second.manifest.id = 'submission-2';
  const files = second.session.workspace.lessons[0].problems[0].files;
  files[0].path = 'Renamed.java'; files.splice(1, 1, { id: 'added', path: 'Added.java', content: 'new', readOnly: false });
  delete second.session.codes.removed; second.session.codes.added = 'new'; second.session.codes.f = 'modified';
  book.add(second, authority.id);
  assert.equal(book.compare('submission-2', 'submission-1').scoreChange.delta, null, '미확정을 0점으로 처리하지 않음');
  const runtime = { javaVersion: '21.0.1', isolated: true, platform: 'win32' };
  book.recordVerification('submission-1', { id: 'v1', status: 'verified', score: 0, criteriaHash: 'same', runtime });
  book.recordVerification('submission-2', { id: 'v2', status: 'verified', score: 12.5, criteriaHash: 'same', runtime });
  const compared = book.compare('submission-2', 'submission-1');
  assert.equal(compared.before.id, 'submission-1'); assert.equal(compared.after.id, 'submission-2');
  assert.equal(compared.before.score, 0); assert.equal(compared.scoreChange.delta, 12.5);
  assert.equal(compared.files.find(file => file.id === 'removed').path, 'Old.java');
  assert.equal(compared.files.find(file => file.id === 'removed').after, null);
  assert.equal(compared.files.find(file => file.id === 'added').before, null);
  assert.equal(compared.files.find(file => file.id === 'f').beforePath, 'Main.java');
  assert.equal(compared.files.find(file => file.id === 'f').afterPath, 'Renamed.java');
  book.recordVerification('submission-2', { id: 'failed', status: 'unavailable', score: null });
  assert.equal(book.compare('submission-1', 'submission-2').scoreChange.delta, 12.5, '유지 중인 공식 점수의 성공 검증 기록 사용');
  book.recordVerification('submission-2', { id: 'criteria', status: 'verified', score: 10, criteriaHash: 'changed', runtime });
  assert.match(book.compare('submission-1', 'submission-2').scoreChange.notice, /채점 기준이 다릅니다/);
  book.recordVerification('submission-2', { id: 'environment', status: 'verified', score: 10, criteriaHash: 'same', runtime: { ...runtime, javaVersion: '25' } });
  assert.match(book.compare('submission-1', 'submission-2').scoreChange.notice, /실행 환경이 다릅니다/);
  book.recordVerification('submission-2', { id: 'unknown', status: 'verified', score: 10, criteriaHash: 'same', runtime: { ...runtime, javaVersion: 'unknown' } });
  assert.equal(book.compare('submission-1', 'submission-2').scoreChange.delta, null);
  assert.throws(() => book.compare('submission-1', 'submission-1'), /서로 다른/);
  const third = structuredClone(imported); third.manifest.id = 'other'; third.session.profile.id = 'other';
  book.add(third, authority.id); assert.throws(() => book.compare('submission-1', 'other'), /같은 학생/);
});

test('학생·제출 삭제는 연결된 검증과 이력만 원자적으로 제거한다', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-delete-')), book = new Gradebook(path.join(dir, 'grades.db'));
  t.after(() => { book.close(); assert.ok(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep)); fs.rmSync(dir, { recursive: true, force: true }); });
  const { authority, imported } = fixture(); book.add(imported, authority.id);
  const alias = structuredClone(imported); alias.manifest.id = 'alias-submission'; alias.session.profile.id = 'alias'; book.add(alias, authority.id); 
  const other = structuredClone(imported); other.manifest.id = 'other-submission'; other.session.profile.id = 'other'; book.add(other, authority.id);
  for (const id of ['submission-1', 'alias-submission', 'other-submission']) book.recordVerification(id, { id: id + '-v', status: 'verified', score: 10 });
  book.db.exec("CREATE TRIGGER prevent_delete BEFORE DELETE ON submissions BEGIN SELECT RAISE(ABORT, 'write failed'); END");
  assert.throws(() => book.deleteSubmission('submission-1'), /write failed/);
  assert.equal(book.history('submission-1').length, 1, '검증 삭제도 함께 롤백'); book.db.exec('DROP TRIGGER prevent_delete');
  book.deleteSubmission('submission-1'); assert.equal(book.history('submission-1').length, 0); assert.equal(book.students().length, 3);
  assert.equal(book.studentDeletionInfo('alias').submissions, 1);
  book.deleteStudent('alias'); assert.equal(book.history('alias-submission').length, 0);
  assert.equal(book.students().some(student => student.id === 'alias'), false); assert.equal(book.students().some(student => student.id === 's'), true);
  assert.deepEqual(book.records().map(record => record.id), ['other-submission']); assert.equal(book.history('other-submission').length, 1);
  assert.throws(() => book.deleteStudent('missing'), /학생 기록/);
});

test('공식 성적표는 등록 학생 최신 접수를 사용하고 미확정 점수를 이전 점수로 채우지 않는다', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-export-')), book = new Gradebook(path.join(dir, 'grades.db'));
  t.after(() => { book.close(); assert.ok(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep)); fs.rmSync(dir, { recursive: true, force: true }); });
  const { authority, imported } = fixture(); book.add(imported, authority.id);
  book.recordVerification('submission-1', { id: 'old', status: 'verified', score: 20 });
  const later = structuredClone(imported); later.manifest.id = 'later'; book.add(later, authority.id);
  const pending = structuredClone(imported); pending.manifest.id = 'pending'; pending.session.profile.id = 'pending'; book.add(pending, authority.id);
  book.recordVerification('pending', { id: 'new-student', status: 'verified', score: 999 });
  book.editStudent({ id: 'no-submission', name: '등록만', className: '1', number: '2' });
  const byId = id => book.exportRows().find(row => row[8] === id);
  let rows = book.exportRows(); assert.equal(rows.length, 4, '제출한 새 학생도 바로 성적표에 오른다');
  assert.equal(byId('later')[6], ''); assert.equal(byId('pending')[6], 999); assert.equal(rows.find(row => row[2] === '등록만')[7], '제출 없음');
  book.recordVerification('later', { id: 'zero', status: 'verified', score: 0 });
  book.recordVerification('later', { id: 'failed', status: 'unavailable', score: null });
  assert.equal(byId('later')[6], 0); assert.match(byId('later')[7], /이전 공식 점수 유지/);
  const all = book.exportRows('all'); assert.equal(all.length, 4); assert.equal(all.find(row => row[8] === 'pending')[6], 999);
  assert.throws(() => book.exportRows('invalid'), /범위/);
});

test('성적표는 학년과 이 PC의 접수 시각을 싣고 학년·반·번호 순이며, 제출 상세는 테스트 ID 대신 번호로 부른다', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-gradebook-csv-')), book = new Gradebook(path.join(dir, 'grades.db'));
  t.after(() => { book.close(); assert.ok(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep)); fs.rmSync(dir, { recursive: true, force: true }); });
  const { authority, imported } = fixture();
  for (const [id, grade, className] of [['second', '2', '1'], ['first', '1', '3']]) {
    const next = structuredClone(imported);
    next.manifest.id = 'submission-' + id; next.session.profile = { id, name: id, grade, className, number: '1' };
    book.add(next, authority.id);
  }
  const [head, ...rows] = book.exportRows('latest');
  assert.equal(head.at(-1), '학년');
  assert.deepEqual(rows.map(row => [row[2], row.at(-1)]), [['first', '1'], ['second', '2']]);
  const at = new Date(book.records().find(record => record.id === 'submission-first').receivedAt);
  assert.match(rows[0][5], /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.equal(new Date(rows[0][5].replace(' ', 'T')).getTime(), Math.floor(at.getTime() / 60000) * 60000);
  book.recordVerification('submission-first', { id: 'v', status: 'verified', score: 0, problems: [{ lessonId: 'l', problemId: 'p', state: 'wrong', score: 0, result: { details: [{ id: 't', passed: false }] } }] });
  const names = JSON.stringify(book.detail('submission-first'));
  assert.ok(names.includes('"name":"콘솔 테스트 1"'), names.slice(0, 2000));
});
test('CSV는 한글 BOM·인용·개행을 보존하고 수식 삽입을 중화한다', () => {
  const { encodeCsv } = require('../core/csv.cjs');
  const csv = encodeCsv([['한글', 'a,"b"\nc'], [' =SUM(1,2)', '\t+1', '-1', '@cmd', 'safe\0value', 0, null]]);
  assert.ok(csv.startsWith('\ufeff"한글"')); assert.ok(csv.includes('"a,""b""\nc"'));
  for (const value of ["' =SUM(1,2)", "'\t+1", "'-1", "'@cmd"]) assert.ok(csv.includes(value));
  assert.ok(csv.endsWith('"safevalue","0",""')); assert.ok(csv.includes('\r\n'));
});

test('모든 문제를 풀지 않아도 점수가 나오고 푼·맞은·틀린 문제 수를 센다', async () => {
  const { authority, imported } = fixture();
  const problem = authority.lessons[0].problems[0];
  const second = { ...structuredClone(problem), id: 'p2', title: '두 번째', files: [{ id: 'f2', path: 'Two.java', content: 'starter two', readOnly: false }] };
  const third = { ...structuredClone(problem), id: 'p3', title: '세 번째', files: [{ id: 'f3', path: 'Three.java', content: 'starter three', readOnly: false }] };
  authority.lessons[0].problems.push(second, third);
  imported.session.codes.f2 = 'wrong code'; imported.session.codes.f3 = 'starter three'; // p3 untouched
  const judged = [];
  const verification = await verifySubmission({ ...imported, id: 'x' }, authority, { judge: async options => {
    judged.push(options.files[0].id);
    return options.files[0].id === 'f' ? { passed: true, available: true, score: 20, details: [] } : { passed: false, available: true, score: 5, details: [] };
  } });
  assert.deepEqual(judged, ['f', 'f2'], '손대지 않은 문제는 실행하지 않음');
  assert.equal(verification.status, 'verified'); assert.equal(verification.score, 25);
  assert.deepEqual(verification.problems.map(p => p.state), ['correct', 'wrong', 'unattempted']);
  assert.deepEqual(verification.summary, { total: 3, attempted: 2, correct: 1, wrong: 1, unattempted: 1, unavailable: 0, maxScore: 60 });
});

test('제출 상세는 문제별 코드·결과·확인 이력을 돌려주고 예전 승인 대기 기록은 자동 등록된다', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-detail-')), filename = path.join(dir, 'grades.db');
  t.after(() => { assert.ok(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep)); fs.rmSync(dir, { recursive: true, force: true }); });
  const { authority, imported } = fixture();
  let book = new Gradebook(filename); book.add(imported, authority.id);
  book.recordVerification('submission-1', { id: 'v', status: 'verified', score: 20, summary: { total: 1, attempted: 1, correct: 1, wrong: 0, unattempted: 0, unavailable: 0, maxScore: 20 },
    problems: [{ problemId: 'p', state: 'correct', score: 20, maxScore: 20, result: { details: [{ label: '예제', passed: true }] } }] });
  const detail = book.detail('submission-1');
  assert.equal(detail.lessons[0].problems[0].files[0].content, 'latest code');
  assert.equal(detail.lessons[0].problems[0].files[0].starter, 'starter');
  assert.equal(detail.lessons[0].problems[0].result.state, 'correct');
  assert.deepEqual(detail.lessons[0].problems[0].result.details, [{ name: '예제', passed: true, message: '' }]);
  assert.equal(book.records()[0].summary.correct, 1);
  // Data left by the old approval step.
  book.db.exec("UPDATE students SET status = 'pending'; UPDATE submissions SET student_id = NULL, status = 'pending-approval'"); book.close();
  book = new Gradebook(filename);
  assert.equal(book.students()[0].status, 'approved'); assert.equal(book.records()[0].studentId, 's'); assert.equal(book.records()[0].status, 'verified');
  book.close();
});

test('검증된 백업은 학생·제출·성적·접수 순서·채점 기록을 보존하고 논리적 손상을 거부한다', t => {
  const { WorkspaceStore } = require('../core/workspace-store.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-grade-integrity-')), filename = path.join(root, 'teacher.classworkspace');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { authority, imported } = fixture();
  const original = new WorkspaceStore(filename, { create: true }); original.save(authority, 0); original.close();
  const book = new Gradebook(filename, { shared: true });
  book.add(imported, authority.id);
  book.recordVerification('submission-1', { id: 'v1', status: 'verified', score: 12 });
  book.db.exec('UPDATE submissions SET rowid = 42');
  const before = { students: book.students(), records: book.records(), history: book.history('submission-1') }; book.close();
  const source = new WorkspaceStore(filename);
  let backup; try { backup = source.backup(path.join(root, 'valid')); } finally { source.close(); }
  const copy = new Gradebook(backup, { shared: true });
  try {
    assert.deepEqual(copy.students(), before.students);
    assert.deepEqual(copy.records(), before.records);
    assert.deepEqual(copy.history('submission-1'), before.history);
  } finally { copy.close(); }
  const db = new WorkspaceStore(filename, { readOnly: false });
  const checks = [
    ['students', 'document', 'broken', /학생 기록/],
    ['submissions', 'document', 'null', /제출 기록/],
    ['submissions', 'manifest', '{"id":"wrong"}', /제출 목록/],
    ['submissions', 'workspace_id', 'other-workspace', /제출 기록/],
    ['verifications', 'document', '{"problems":42}', /채점 이력/]
  ];
  try {
    for (const [table, column, broken, pattern] of checks) {
      const old = db.db.prepare('SELECT ' + column + ' AS value FROM ' + table).get().value;
      db.db.prepare('UPDATE ' + table + ' SET ' + column + ' = ?').run(broken);
      assert.equal(db.db.prepare('PRAGMA quick_check').get().quick_check, 'ok', 'SQLite 구조 자체는 정상');
      assert.throws(() => db.backup(path.join(root, 'rejected')), pattern);
      assert.deepEqual(fs.readdirSync(path.join(root, 'rejected')), []);
      db.db.prepare('UPDATE ' + table + ' SET ' + column + ' = ?').run(old);
    }
    assert.ok(db.validateIntegrity());
  } finally { db.close(); }
});

test('부분 확정 점수와 추후 채점·시스템 오류의 배점을 구분하고 최종 점수를 미확정으로 둔다', async () => {
  const { authority, imported } = fixture();
  const p = authority.lessons[0].problems[0];
  authority.lessons[0].problems.push(
    { ...structuredClone(p), id: 'p2', deferredGrading: true, points: 30, files: [{ ...p.files[0], id: 'f2' }] },
    { ...structuredClone(p), id: 'p3', points: 40, files: [{ ...p.files[0], id: 'f3' }] });
  imported.session.codes.f2 = 'student answer'; imported.session.codes.f3 = 'student answer';
  const result = await verifySubmission({ ...imported, id: 'partial' }, authority, { judge: async ({problem}) =>
    problem.id === 'p' ? { available: true, score: 10 } : { available: false, error: 'runtime unavailable' } });
  assert.equal(result.status, 'unavailable');
  assert.equal(result.score, null);
  assert.deepEqual(result.scoreBreakdown, { confirmedScore: 10, confirmedMaxScore: 20, pendingMaxScore: 70, deferred: 1, unavailable: 1 });
});

test('평가 제출은 교사 본인 확인 후에만 공식 성적에 반영되며 폐기 키를 재등록하지 않는다', t => {
  const book = new Gradebook(':memory:'); t.after(() => book.close());
  const { authority, imported } = fixture(), a = 'key-a', b = 'key-b';
  const add = (id, key) => book.add({...imported, manifest:{...imported.manifest,id}, signer:key ? {id:'s',publicKey:key}:null},authority.id,{requiresIdentityConfirmation:true});
  add('a',a); book.recordVerification('a',{status:'verified',score:20});
  assert.equal(book.records()[0].identityPending,true); assert.equal(book.records()[0].official,false);
  assert.equal(book.exportRows('all')[1][6],''); assert.match(book.exportRows('latest')[1][7],/본인 확인 대기/);
  const { identity } = require('../core/gradebook.cjs');
  book.confirmStudentIdentity('s',a,identity(book.students()[0]));
  assert.equal(book.records()[0].official,true); assert.equal(book.exportRows('latest')[1][6],20);
  book.resetStudentKey('s'); assert.equal(book.records()[0].signature,'key-changed'); assert.equal(book.records()[0].official,false);
  assert.equal(add('revoked',a).signature,'key-changed'); assert.equal(book.students()[0].publicKey,undefined);
  add('b',b); assert.equal(book.records()[0].official,false);
  assert.throws(()=>book.confirmStudentIdentity('s',a,identity(book.students()[0])),/변경/);
  book.confirmStudentIdentity('s',b,identity(book.students()[0]));
  add('unsigned',null);
  assert.equal(book.records().find(r=>r.id==='b').official,true);
  assert.equal(book.records().find(r=>r.id==='unsigned').official,false);
  assert.deepEqual(book.students()[0].keyHistory.map(e=>e.action),['registered','identity-confirmed','revoked','registered','identity-confirmed']);
  book.editStudent({id:'s',name:'변경',className:'1',number:'1'});
  assert.equal(book.students()[0].identityConfirmation,undefined);
  assert.equal(book.records().some(r=>r.official),false);
});

test('배포 실행 환경 지문이 다르면 채점하지 않고 동일한 경우만 공식 점수를 확정한다',async()=>{
  const {authority,imported}=fixture();
  const gradingEnvironments={p:{status:'recorded',fingerprint:'teacher-hash'}};
  const submission={...imported,id:'fingerprint'};
  const mismatch=await verifySubmission(submission,authority,{gradingEnvironments,captureEnvironment:async()=>({fingerprint:'changed-hash'}),judge:async()=>assert.fail('환경이 다른 경우 실행 금지')});
  assert.equal(mismatch.status,'unavailable');assert.equal(mismatch.score,null);assert.match(mismatch.problems[0].error,/지문/);
  const match=await verifySubmission(submission,authority,{gradingEnvironments,captureEnvironment:async()=>({fingerprint:'teacher-hash'}),judge:async()=>({available:true,score:20,passed:true,runtime:{language:'java',version:'21',isolated:true,platform:process.platform}})});
  assert.equal(match.score,20);assert.equal(match.runtime.environments[0].fingerprint,'teacher-hash');
});
test('평가 모드에서는 정답 확인 이력 없이 시작 코드를 그대로 제출해도 공식 테스트로 채점한다',async()=>{
  const {authority,imported}=fixture();
  authority.lessons[0].problems[0].assessmentMode='assessment';
  imported.session.codes.f='starter';
  const result=await verifySubmission({...imported,id:'eval'},authority,{judge:async()=>({available:true,passed:true,score:20})});
  assert.equal(result.score,20);assert.equal(result.requiresIdentityConfirmation,false);
  authority.lessons[0].problems[0].requireIdentityConfirmation=true;
  const strict=await verifySubmission({...imported,id:'eval-confirm'},authority,{judge:async()=>({available:true,passed:true,score:20})});
  assert.equal(strict.score,20);assert.equal(strict.requiresIdentityConfirmation,true);
});

test('채점 도중 실행 환경 지문이 변경되면 점수를 확정하지 않는다',async()=>{
  const {authority,imported}=fixture();let checks=0;
  const result=await verifySubmission({...imported,id:'drift'},authority,{
    gradingEnvironments:{p:{status:'recorded',fingerprint:'initial'}},
    captureEnvironment:async()=>({fingerprint:++checks===1?'initial':'changed'}),
    judge:async()=>({available:true,score:20,passed:true})
  });
  assert.equal(checks,2);assert.equal(result.score,null);assert.equal(result.status,'unavailable');assert.match(result.problems[0].error,/채점 중/);
});
test('현재 기준 평가 재채점도 기존 미확인 제출의 성적 반영을 제한한다',t=>{
  const book=new Gradebook(':memory:');t.after(()=>book.close());
  const {authority,imported}=fixture();book.add(imported,authority.id);
  book.recordVerification(imported.manifest.id,{status:'verified',score:20,requiresIdentityConfirmation:true});
  assert.equal(book.records()[0].scoreEligible,false);assert.equal(book.records()[0].official,false);
  assert.equal(book.detail(imported.manifest.id).scoreEligible,false);
  assert.equal(book.exportRows('all')[1][6],'');
});

test('공식 DB 채점의 서버 지문 불일치는 실행 전에 차단하고 같은 지문이면 채점한다',async()=>{
  const {authority,imported}=fixture(),p=authority.lessons[0].problems[0];
  p.externalIde={enabled:true,projectName:'Demo',java:{compliance:12,windowBuilder:true},csharp:{framework:'v4.7.2',efModel:'student'},database:{engine:'mysql',name:'test'}};
  const {captureDbEvidence}=require('../core/grading-environment.cjs');
  const db=version=>({engine:'mysql',evidence:async()=>({engine:'mysql',settings:{version},definitionHash:'data'})});
  const expected=await captureDbEvidence(db('8.4'));
  const options={gradingEnvironments:{[p.id]:{status:'recorded',fingerprint:'runtime',database:expected}},captureEnvironment:async()=>({fingerprint:'runtime'}),databaseFor:()=>db('8.0'),
    judgeExternal:async()=>assert.fail('서버 버전이 다르면 실행하면 안 됨')};
  const mismatch=await verifySubmission({...imported,id:'db-mismatch'},authority,options);
  assert.equal(mismatch.status,'unavailable');assert.match(mismatch.problems[0].error,/DB 서버/);
  const match=await verifySubmission({...imported,id:'db-match'},authority,{...options,databaseFor:()=>db('8.4'),judgeExternal:async()=>({available:true,passed:true,score:20,runtime:{language:'java',version:'21'}})});
  assert.equal(match.score,20);assert.equal(match.runtime.environments[0].databaseFingerprint,expected.fingerprint);
});

test('취소·시스템 오류·비정상 점수는 0점 또는 확정 점수가 되지 않는다',async()=>{
  const {authority,imported}=fixture();
  const cases=[
    {available:true,score:0,passed:false,details:[{canceled:true}]},
    {available:true,score:20,passed:true,infrastructure:true,error:'system'},
    {available:true,score:20,passed:true,details:[{error:'system'}]},
    {available:true,score:NaN},{available:true,score:21},{available:true,score:-1},{available:true,score:null}
  ];
  for(const result of cases){
    const verified=await verifySubmission({...imported,id:'bad'},authority,{judge:async()=>result});
    assert.equal(verified.status,'unavailable');assert.equal(verified.score,null);assert.equal(verified.problems[0].state,'error');
  }
  const controller=new AbortController();controller.abort();
  const canceled=await verifySubmission({...imported,id:'aborted'},authority,{signal:controller.signal,judge:async()=>assert.fail('취소 후 실행 금지')});
  assert.equal(canceled.status,'unavailable');assert.equal(canceled.score,null);
  const wrong=await verifySubmission({...imported,id:'wrong'},authority,{judge:async()=>({available:true,score:0,passed:false,details:[{timedOut:true}]})});
  assert.equal(wrong.status,'verified');assert.equal(wrong.score,0);
});

test('과거 배포 JDK 선택은 현재 java/javac 별칭보다 우선하며 원래 설정은 변경하지 않는다',async()=>{
  const {authority,imported}=fixture();
  const original={jdk:'current-jdk',java:'current-java',javac:'current-javac',selected:{java:{root:'current-jdk',version:'25'}},selectForGrading:async(language,criteria)=>{
    assert.equal(language,'java');assert.equal(criteria.version,'21');return {root:'teacher-jdk',version:'21'};
  }};
  let ran=0;
  const result=await verifySubmission({...imported,id:'pinned'},authority,{toolchains:original,gradingToolchains:[{language:'java',version:'21'}],judge:async({toolchains})=>{
    ran++;assert.equal(toolchains.jdk,'teacher-jdk');assert.equal(toolchains.java,undefined);assert.equal(toolchains.javac,undefined);
    return {available:true,score:20,passed:true,runtime:{language:'java',version:'21'}};
  }});
  assert.equal(ran,1);assert.equal(result.score,20);assert.equal(original.java,'current-java');assert.equal(original.jdk,'current-jdk');
});
test('평가 배포의 환경 기록이 일부 누락되면 공식 점수를 확정하지 않되 구버전 배포는 호환한다',async()=>{
  const {authority,imported}=fixture();authority.lessons[0].problems[0].assessmentMode='assessment';
  const missing=await verifySubmission({...imported,id:'missing'},authority,{gradingEnvironments:{},judge:async()=>assert.fail('환경 증거 누락')});
  assert.equal(missing.status,'unavailable');assert.match(missing.problems[0].error,/기록이 누락/);
  const legacy=await verifySubmission({...imported,id:'legacy'},authority,{judge:async()=>({available:true,score:20,passed:true})});
  assert.equal(legacy.score,20);
});

test('기본 평가는 서명 일치만으로 성적 반영, 본인 확인은 교사 선택이며 실패한 재채점은 기존 자격 유지',async t=>{
 const book=new Gradebook(':memory:');t.after(()=>book.close());
 const {authority,imported}=fixture();authority.lessons[0].problems[0].assessmentMode='assessment';
 const signed={...imported,signer:{id:'s',publicKey:'registered-key'}};
 book.add(signed,authority.id);
 const judge=async()=>({available:true,passed:true,score:20});
 const submission={...signed,id:imported.manifest.id};
 const initial=await verifySubmission(submission,authority,{judge});
 book.recordVerification(submission.id,initial);assert.equal(book.records()[0].official,true);
 authority.lessons[0].problems[0].requireIdentityConfirmation=true;
 const failed=await verifySubmission(submission,authority,{judge:async()=>({available:false,error:'환경 오류'})});
 book.recordVerification(submission.id,failed);assert.equal(book.records()[0].official,true);
 const required=await verifySubmission(submission,authority,{judge});
 book.recordVerification(submission.id,required);assert.equal(book.records()[0].identityPending,true);assert.equal(book.records()[0].official,false);
 delete authority.lessons[0].problems[0].requireIdentityConfirmation;
 const relaxed=await verifySubmission(submission,authority,{judge});
 book.recordVerification(submission.id,relaxed);assert.equal(book.records()[0].official,true);
});
test('외부 DB 채점 준비 오류는 제출 전체를 중단하지 않고 해당 문제만 검증 대기로 유지',async()=>{
  const {authority,imported}=fixture();
  const lesson=authority.lessons[0],problem=lesson.problems[0];
  problem.externalIde={enabled:true,database:{engine:'mysql',name:'school'}};
  lesson.problems.push({...structuredClone(problem),id:'next',externalIde:{enabled:false},files:[{id:'other',path:'Main.java',content:'starter',readOnly:false}]});
  imported.session.codes.other='changed';
  let checked=0;
  const result=await verifySubmission({...imported,id:imported.manifest.id},authority,{
    databaseFor:()=>{throw Error('DB 보호 준비 실패');},
    judgeExternal:()=>{throw Error('must not run');},
    judge:async()=>{checked++;return {passed:true,available:true,score:20,details:[]};}
  });
  assert.equal(checked,1);
  assert.equal(result.status,'unavailable');assert.equal(result.score,null);
  assert.equal(result.problems[0].error,'DB 보호 준비 실패');
  assert.equal(result.problems[1].score,20);
});
test('공식 채점 실행 취소 또는 호스트 종료 결과는 확정 점수로 기록하지 않음',async()=>{
  const {authority,imported}=fixture();
  for(const detail of [{canceled:true},{ownerExited:true}]){
    const result=await verifySubmission({...imported,id:imported.manifest.id},authority,{
      judge:async()=>({available:true,score:0,details:[detail]})
    });
    assert.equal(result.score,null);assert.equal(result.status,'unavailable');
  }
});

test('공식 채점은 문제마다 진행 순서를 알린다', async () => {
  const { authority, imported } = fixture(), steps = [];
  const submission = { id: 's', manifest: imported.manifest, session: imported.session };
  await verifySubmission(submission, authority, { judge: async () => ({ passed: true, score: 0, details: [] }), onProblem: step => steps.push(step) });
  const total = authority.lessons.reduce((sum, lesson) => sum + lesson.problems.length, 0);
  assert.ok(total > 0); assert.deepEqual(steps, Array.from({ length: total }, (_, index) => ({ index: index + 1, total })));
});

test('교사가 직접 등록한 학생은 같은 이름·반·번호의 첫 제출과 연결되어 미제출로 남거나 중복되지 않는다', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-placeholder-')), book = new Gradebook(path.join(dir, 'grades.db'));
  t.after(() => { book.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const { authority, imported } = fixture();
  book.editStudent({ id: 'teacher-made', name: ' 학생 ', grade: '2', className: '1', number: '1' });
  book.editStudent({ id: 'other', name: '다른 학생', className: '1', number: '2' });
  const added = book.add({ ...imported, signer: { id: 's', publicKey: 'a'.repeat(64) } }, authority.id);
  assert.equal(added.linkedStudent, 'teacher-made');
  const students = book.students();
  assert.deepEqual(students.map(s => s.id).sort(), ['other', 's']);
  const linked = students.find(s => s.id === 's');
  assert.equal(linked.grade, '2', '교사가 입력한 학년은 학년 없는 제출에서도 유지된다');
  assert.equal(linked.publicKey, 'a'.repeat(64));
  assert.equal(book.records()[0].official, true);
  // An entry that already has a submission or a key is never taken over by another student's file.
  const twin = structuredClone(imported); twin.manifest.id = 'twin'; twin.session.profile.id = 'twin-id';
  assert.equal(book.add(twin, authority.id).linkedStudent, undefined);
  assert.equal(book.students().length, 3);
  // Two hand-made entries with the same identity are ambiguous: nothing is merged.
  book.editStudent({ id: 'dup-1', name: '동명', className: '3', number: '3' });
  book.editStudent({ id: 'dup-2', name: '동명', className: '3', number: '3' });
  const ambiguous = structuredClone(imported); ambiguous.manifest.id = 'ambiguous'; ambiguous.session.profile = { id: 'amb', name: '동명', className: '3', number: '3' };
  assert.equal(book.add(ambiguous, authority.id).linkedStudent, undefined);
  assert.ok(book.students().some(s => s.id === 'dup-1') && book.students().some(s => s.id === 'dup-2'));
});

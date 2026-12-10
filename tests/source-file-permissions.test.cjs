'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createWorkspace, normalizeWorkspace } = require('../core/workspace.cjs');
const { newSession, changeSourceFile, createStudentItem, updateCodes, updateSession, sources, reopenProblem } = require('../core/learning.cjs');
const { createSubmission, readSubmission } = require('../core/submission.cjs');
function setup() {
  const w = createWorkspace('파일 권한');
  w.lessons.push({ id: 'l', title: '수업', problems: [{ id: 'p', title: '문제', type: 'console', points: 10, description: '', files: [
    { id: 'a', path: 'Main.java', content: 'class Main {}', readOnly: false },
    { id: 'b', path: 'Helper.java', content: 'class Helper {}', readOnly: false, allowStudentDelete: true },
    { id: 'c', path: 'Extra.java', content: 'class Extra {}', readOnly: false, allowStudentRename: true }
  ] }] });
  return newSession({ id: 'student', name: '학생', className: '1', number: '1' }, normalizeWorkspace(w), { id: 'd', contentHash: 'a'.repeat(64), metadata: { workspaceId: w.id, contentVersion: 1 } });
}
test('교사 파일 권한은 독립적이며 기본적으로 삭제 및 이름 변경을 금지한다', () => {
  const s = setup(), p = s.workspace.lessons[0].problems[0];
  assert.throws(() => changeSourceFile(s, 'p', 'a', 'delete'), /삭제/);
  assert.throws(() => changeSourceFile(s, 'p', 'a', 'rename', 'Other.java'), /이름 변경/);
  assert.throws(() => changeSourceFile(s, 'p', 'b', 'rename', 'Other.java'), /이름 변경/);
  assert.throws(() => changeSourceFile(s, 'p', 'c', 'delete'), /삭제/);
  assert.throws(() => changeSourceFile(s, 'p', 'c', 'rename', 'Main.java'), /중복/);
  assert.throws(() => changeSourceFile(s, 'p', 'c', 'rename', '../Other.java'));
  changeSourceFile(s, 'p', 'b', 'delete');
  changeSourceFile(s, 'p', 'c', 'rename', 'Other.java');
  assert.deepEqual(sources(s, p).map(f => f.path), ['Main.java', 'Other.java']);
  assert.equal(p.files.length, 3);
  reopenProblem(s, 'p', true);
  assert.deepEqual(sources(s, p).map(f => f.path), ['Main.java', 'Helper.java', 'Extra.java']);
});
test('제출 파일에 삭제와 이름 변경이 보존된다', async () => {
  const s = setup();
  changeSourceFile(s, 'p', 'b', 'delete');
  changeSourceFile(s, 'p', 'c', 'rename', 'Other.java');
  const loaded = (await readSubmission((await createSubmission(s)).buffer)).session;
  assert.deepEqual(sources(loaded, loaded.workspace.lessons[0].problems[0]).map(f => f.path), ['Main.java', 'Other.java']);
});

test('학생 파일과 폴더 생성 권한은 독립적이며 원본 배포를 수정하지 않는다', () => {
  const s = setup(), p = s.workspace.lessons[0].problems[0];
  assert.throws(() => createStudentItem(s, 'p', 'create-file', '', 'New.java'), /허용/);
  assert.throws(() => createStudentItem(s, 'p', 'create-folder', '', 'model'), /허용/);
  p.allowStudentCreateFolder = true;
  createStudentItem(s, 'p', 'create-folder', '', 'model');
  assert.throws(() => createStudentItem(s, 'p', 'create-file', 'model', 'Member.java'), /허용/);
  p.allowStudentCreateFile = true;
  assert.throws(() => createStudentItem(s, 'p', 'create-file', '', 'main.java'), /충돌/);
  assert.throws(() => createStudentItem(s, 'p', 'create-file', 'missing', 'Foo.java'), /상위 폴더/);
  assert.throws(() => createStudentItem(s, 'p', 'create-folder', '', '../escape'));
  createStudentItem(s, 'p', 'create-file', 'model', 'Member.java', 'package model; class Member {}');
  const added = sources(s,p).find(f => f.path === 'model/Member.java');
  assert.equal(p.files.length, 3);
  updateCodes(s, { [added.id]: 'package model; public class Member {}' });
  assert.equal(sources(s,p).find(f => f.id === added.id).content, 'package model; public class Member {}');
  changeSourceFile(s, 'p', added.id, 'rename', 'Person.java');
  assert.ok(sources(s,p).some(f => f.path === 'model/Person.java'));
  reopenProblem(s, 'p', true);
  assert.equal(s.studentProject.p, undefined);
  assert.equal(s.codes[added.id], undefined);
});
test('학생 추가 파일의 제출과 복원은 교사 권한을 검증한다', async () => {
  const { restoreSubmission } = require('../core/submission.cjs');
  const s = setup(), p = s.workspace.lessons[0].problems[0];
  p.allowStudentCreateFolder = p.allowStudentCreateFile = true;
  createStudentItem(s, 'p', 'create-folder', '', 'model');
  createStudentItem(s, 'p', 'create-file', 'model', 'Member.java', 'package model; class Member {}');
  const file = sources(s,p).find(f => f.path === 'model/Member.java');
  const loaded = (await readSubmission((await createSubmission(s)).buffer)).session;
  assert.equal(loaded.codes[file.id], 'package model; class Member {}');
  assert.deepEqual(loaded.studentProject.p.folders, ['model']);
  const existing = newSession(s.profile, s.workspace, s.distribution);
  const restored = restoreSubmission(existing, loaded);
  assert.equal(sources(restored, restored.workspace.lessons[0].problems[0]).find(f => f.id === file.id).content, s.codes[file.id]);
  const incoming = structuredClone(s.workspace);
  delete incoming.lessons[0].problems[0].allowStudentCreateFile;
  const migrated = updateSession(s, incoming, s.distribution);
  assert.ok(migrated.archived.some(item => item.file?.id === file.id && item.code === s.codes[file.id]));
});

test('공식 채점은 학생 추가 파일을 포함하되 교사 원본의 생성 권한을 우선한다', async () => {
  const { verifySubmission } = require('../core/gradebook.cjs');
  const s = setup(), p = s.workspace.lessons[0].problems[0];
  p.allowStudentCreateFile = true;
  // Official verification only runs when the teacher registered a test.
  p.tests.push({ id: 'official-test', type: 'console', weight: 1, required: true, input: '', expectedOutput: '' });
  createStudentItem(s, 'p', 'create-file', '', 'Member.java', 'class Member {}');
  const imported = await readSubmission((await createSubmission(s)).buffer);
  const authority = structuredClone(s.workspace);
  let ran = false;
  const result = await verifySubmission({ ...imported, id: 'student-added' }, authority, { judge: async ({files}) => {
    ran = true;
    assert.ok(files.some(f => f.path === 'Member.java' && f.content === 'class Member {}'));
    return { available: true, passed: true, score: 10 };
  } });
  assert.equal(ran, true, result.problems[0]?.error || '공식 채점기가 호출되어야 합니다.');
  assert.equal(result.problems[0].score, 10);
  delete authority.lessons[0].problems[0].allowStudentCreateFile;
  const rejected = await verifySubmission({ ...imported, id: 'student-added-denied' }, authority, { judge: async () => assert.fail('허용되지 않은 파일을 실행해서는 안 됩니다.') });
  assert.match(rejected.problems[0].error, /허용/);
});

test('excluded lesson restores student files, folders, renames, deleted code and progress after re-publication', async () => {
  const s = setup(), p = s.workspace.lessons[0].problems[0];
  p.allowStudentCreateFolder = p.allowStudentCreateFile = true;
  updateCodes(s, { a: 'class Main { int student; }', b: 'class Helper { int saved; }', c: 'class Extra { int changed; }' });
  changeSourceFile(s, 'p', 'b', 'delete');
  changeSourceFile(s, 'p', 'c', 'rename', 'Renamed.java');
  createStudentItem(s, 'p', 'create-folder', '', 'model');
  createStudentItem(s, 'p', 'create-folder', '', 'empty');
  createStudentItem(s, 'p', 'create-file', 'model', 'Member.java', 'package model; class Member {}');
  const member = sources(s,p).find(f => f.path === 'model/Member.java');
  s.progress.p.used = 2; s.progress.p.bonusUsed = true; s.progress.p.everPassed = true; s.progress.p.bestScore = 10;
  const original = structuredClone(s.workspace);
  const other = { ...structuredClone(p), id: 'other', title: '다른 수업', files: [{ id: 'other_file', path: 'Main.java', content: '', readOnly: false }] };
  original.lessons.push({ id: 'second', title: '다른 수업', problems: [other] });
  const excluded = structuredClone(original);
  excluded.lessons.shift();
  const hidden = updateSession(s, excluded, { ...s.distribution, id: 'd2' });
  assert.equal(hidden.progress.p, undefined);
  assert.equal(hidden.codes[member.id], undefined);
  assert.ok(hidden.archived.some(a => a.problem?.id === 'p'));
  // Persist the archive through the normal submission package, not just an in-memory update.
  const loaded = (await readSubmission((await createSubmission(hidden)).buffer)).session;
  const restored = updateSession(loaded, original, { ...s.distribution, id: 'd3' });
  assert.deepEqual(restored.sourceEdits.p, { b: null, c: 'Renamed.java' });
  assert.deepEqual(restored.studentProject.p.folders.sort(), ['empty','model']);
  assert.equal(restored.codes[member.id], 'package model; class Member {}');
  assert.equal(restored.codes.b, 'class Helper { int saved; }');
  assert.equal(restored.codes.a, s.codes.a);
  assert.equal(restored.progress.p.used, 2);
  assert.equal(restored.progress.p.bonusUsed, true);
  assert.equal(restored.progress.p.bestScore, 10);
  assert.deepEqual(sources(restored, restored.workspace.lessons[0].problems[0]).map(f => f.path), ['Main.java','Renamed.java','model/Member.java']);
  // New teacher permissions still take priority; never resurrect files into an active forbidden project.
  const restricted = structuredClone(original);
  const rp = restricted.lessons[0].problems[0];
  delete rp.allowStudentCreateFile; delete rp.allowStudentCreateFolder;
  delete rp.files[1].allowStudentDelete; delete rp.files[2].allowStudentRename;
  const denied = updateSession(loaded, restricted, { ...s.distribution, id: 'd4' });
  assert.equal(denied.studentProject?.p, undefined);
  assert.equal(denied.sourceEdits?.p, undefined);
  assert.equal(denied.codes[member.id], undefined);
  assert.ok(denied.archived.some(a => a.file?.id === member.id && a.code === s.codes[member.id]));
  assert.equal(denied.progress.p.used, 2);
  // Restoring again while active must not use older archived structural edits.
  const reset = structuredClone(restored);
  reset.progress.p.currentPassed = false;
  reopenProblem(reset, 'p', true);
  const later = updateSession(reset, original, { ...s.distribution, id: 'd5' });
  assert.equal(later.studentProject?.p, undefined);
  assert.equal(later.sourceEdits?.p, undefined);
  assert.equal(later.codes.a, 'class Main {}');
  assert.equal(later.progress.p.used, 2);
});

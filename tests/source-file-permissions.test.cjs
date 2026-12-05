'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createWorkspace, normalizeWorkspace } = require('../core/workspace.cjs');
const { newSession, changeSourceFile, sources, reopenProblem } = require('../core/learning.cjs');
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

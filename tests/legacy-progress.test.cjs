const { test } = require('node:test');
const assert = require('node:assert/strict');
const { migrateLesson } = require('../core/workspace.cjs');
const { newSession, updateCodes } = require('../core/learning.cjs');
const { readLegacyProgress } = require('../core/legacy-progress.cjs');
test('기존 진도는 일치하는 수업 코드만 명시적으로 복사하며 원본과 횟수 보존', () => {
  const lesson = { kind: 'classtime.lesson', schemaVersion: 1, id: 'legacy', title: '수업', language: 'java', tasks: [
    { id: 'task', title: '문제', description: '', starterCode: 'start', tests: [{ input: '', expectedOutput: '' }] }] };
  const workspace = migrateLesson(lesson), session = newSession({ id: 'profile', name: '학생', className: '1', number: '1' }, workspace, { id: 'legacy', contentHash: 'digest' });
  const raw = JSON.stringify({ kind: 'classtime.progress', schemaVersion: 2, lessonId: 'legacy', studentName: '예전 이름', codes: { task: 'saved' } });
  const imported = readLegacyProgress(raw, session), file = workspace.lessons[0].problems[0].files[0], problem = workspace.lessons[0].problems[0];
  assert.equal(imported.studentName, '예전 이름'); assert.equal(session.codes[file.id], 'start');
  updateCodes(session, imported.codes); assert.equal(session.codes[file.id], 'saved'); assert.equal(session.progress[problem.id].used, 0); assert.equal(session.progress[problem.id].currentPassed, false);
  assert.throws(() => readLegacyProgress(raw.replace('"legacy"', '"different"'), session), /일치하지/);
  assert.throws(() => readLegacyProgress(raw.replace('"saved"', '123'), session), /일치하지/);
});

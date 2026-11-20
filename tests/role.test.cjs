'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { determineRole } = require('../electron/role.cjs');
test('개발 학생 실행과 교사 실행을 분리', () => {
  assert.equal(determineRole({ args: ['electron', '.', '--student'] }), 'student');
  assert.equal(determineRole({ args: ['electron', '.', '--teacher'] }), 'teacher');
});
test('배포 실행 파일 이름에 따라 역할 고정', () => {
  assert.equal(determineRole({ packaged: true, executable: 'C:\\ClassTime Teacher.exe', args: ['--student'] }), 'teacher');
  assert.equal(determineRole({ packaged: true, executable: 'C:\\ClassTime Editor.exe', args: ['--student'] }), 'teacher');
  assert.equal(determineRole({ packaged: true, executable: 'C:\\ClassTime Student.exe', args: ['--teacher'] }), 'student');
});

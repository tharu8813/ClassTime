'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { determineRole } = require('../electron/role.cjs');
test('개발 학생 실행과 교사 실행을 분리', () => {
  assert.equal(determineRole({ args: ['electron', '.', '--student'] }), 'student');
  assert.equal(determineRole({ args: ['electron', '.', '--teacher'] }), 'teacher');
});
test('배포 역할은 빌드 표식으로 고정: 실행 파일 이름을 바꿔도 교사 모드가 열리지 않음', () => {
  assert.equal(determineRole({ packaged: true, marker: 'student',args:['Renamed Editor.exe','--teacher'] }), 'student');
  assert.equal(determineRole({ packaged: true, marker: 'teacher' }), 'teacher');
});
test('빌드 표식이 없거나 잘못되면 학생으로 fail-closed', () => {
  assert.equal(determineRole({ packaged: true, marker: null }), 'student');
  assert.equal(determineRole({ packaged: true, marker: 'editor' }), 'student');
});

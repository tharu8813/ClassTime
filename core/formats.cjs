'use strict';
const crypto = require('node:crypto');
const LESSON = 'classtime.lesson';
const RESULT = 'classtime.result';
const VERSION = 1;
const MAX_TASKS = 100;
const MAX_TESTS = 30;

function string(value, max = 20000) {
  return typeof value === 'string' && value.length <= max;
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}
function parseLesson(raw) {
  const x = typeof raw === 'string' ? JSON.parse(raw) : raw;
  assert(x && typeof x === 'object' && !Array.isArray(x), '수업 파일 형식이 올바르지 않습니다.');
  assert(x.kind === LESSON && x.schemaVersion === VERSION, '지원하지 않는 수업 파일 버전입니다.');
  assert(string(x.id, 80) && x.id.length > 0, '수업 ID가 없습니다.');
  assert(string(x.title, 150) && x.title.trim(), '수업 제목이 없습니다.');
  assert(x.language === 'java', '현재 버전은 Java만 지원합니다.');
  assert(Array.isArray(x.tasks) && x.tasks.length > 0 && x.tasks.length <= MAX_TASKS, '문제 수가 올바르지 않습니다.');
  const seen = new Set();
  for (const task of x.tasks) {
    assert(task && typeof task === 'object', '문제 형식 오류');
    assert(string(task.id, 80) && task.id, '문제 ID 오류');
    assert(!seen.has(task.id), '중복된 문제 ID');
    seen.add(task.id);
    assert(string(task.title, 150) && task.title.trim(), '문제 제목 오류');
    assert(string(task.description, 20000), '문제 설명 오류');
    assert(string(task.starterCode, 150000), '시작 코드 오류');
    assert(Array.isArray(task.tests) && task.tests.length > 0 && task.tests.length <= MAX_TESTS, '테스트는 문제당 1~30개여야 합니다.');
    for (const test of task.tests) {
      assert(test && string(test.input, 10000) && string(test.expectedOutput, 10000), '테스트 입출력 오류');
    }
  }
  return x;
}
function makeLesson({ title, tasks }) {
  return parseLesson({
    kind: LESSON, schemaVersion: VERSION, id: crypto.randomUUID(), title,
    language: 'java', createdAt: new Date().toISOString(), tasks: tasks.map(t => ({
      id: t.id || crypto.randomUUID(), title: t.title,
      description: t.description || '', starterCode: t.starterCode || '', tests: t.tests
    }))
  });
}
function normalizeOutput(text) {
  return String(text).replace(/\r\n?/g, '\n').replace(/[\t ]+$/gm, '').trimEnd();
}
function compareOutput(actual, expected) {
  return normalizeOutput(actual) === normalizeOutput(expected);
}
function parseResult(raw) {
  const x = typeof raw === 'string' ? JSON.parse(raw) : raw;
  assert(x && x.kind === RESULT && x.schemaVersion === VERSION, '결과 파일 형식이 올바르지 않습니다.');
  assert(string(x.lessonId, 80) && x.lessonId, '수업 ID가 없습니다.');
  assert(string(x.lessonTitle, 150) && x.lessonTitle, '수업 제목이 없습니다.');
  assert(string(x.studentName, 100) && x.studentName.trim(), '학생 이름이 없습니다.');
  assert(Array.isArray(x.tasks) && x.tasks.length <= MAX_TASKS, '결과 문제 목록 오류');
  for (const task of x.tasks) {
    assert(task && string(task.id, 80) && string(task.code, 150000), '제출 코드 형식 오류');
    assert(typeof task.passed === 'boolean', '채점 상태 형식 오류');
  }
  return x;
}
module.exports = { LESSON, RESULT, VERSION, parseLesson, parseResult, makeLesson, compareOutput, normalizeOutput };

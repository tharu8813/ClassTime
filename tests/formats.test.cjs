'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeLesson, parseLesson, parseResult, compareOutput } = require('../core/formats.cjs');

const tasks = [{
  title: '두 수의 합', description: '두 정수를 더하기',
  starterCode: 'public class Main {}',
  tests: [{ input: '3 5\n', expectedOutput: '8\n' }]
}];

test('수업 생성과 파싱', () => {
  const lesson = makeLesson({ title: 'Java 실습', tasks });
  assert.equal(lesson.language, 'java');
  assert.equal(parseLesson(JSON.stringify(lesson)).tasks[0].title, '두 수의 합');
});
test('중복 ID와 테스트 누락 거부', () => {
  const lesson = makeLesson({ title: 'Java', tasks: [tasks[0], tasks[0]] });
  lesson.tasks[1].id = lesson.tasks[0].id;
  assert.throws(() => parseLesson(lesson), /중복/);
  lesson.tasks[1].id = 'another';
  lesson.tasks[0].tests = [];
  assert.throws(() => parseLesson(lesson), /테스트/);
});
test('출력 비교에서 CRLF와 trailing spaces 허용', () => {
  assert.equal(compareOutput('8 \r\n', '8\n'), true);
  assert.equal(compareOutput('8\n', '9\n'), false);
});
test('결과 파일 형식 검증', () => {
  const good = {
    kind: 'classtime.result', schemaVersion: 1, lessonId: 'a', lessonTitle: 'Java',
    studentName: '홍길동', tasks: [{ id: '1', code: 'class Main {}', passed: false }]
  };
  assert.equal(parseResult(good).studentName, '홍길동');
  assert.throws(() => parseResult({ ...good, studentName: '' }), /이름/);
});

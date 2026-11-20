'use strict';
const { test } = require('node:test'); const assert = require('node:assert/strict');
const { createLesson, normalizeLesson, normalizeResult, createResult, gradeSummary, LANGUAGES } = require('../core/course-v2.cjs');
const draft = { title: '오프라인 실습', tasks: [
  { title: '출력', language: 'python', description: '', starterCode: 'print(1)', tests: [{ input: '', expectedOutput: '1\n' }] },
  { title: '합계', language: 'cpp', description: '합계', starterCode: '', tests: [{ input: '3 5', expectedOutput: '8' }] }] };
test('다섯 언어 지원', () => assert.deepEqual(Object.keys(LANGUAGES).sort(), ['c','cpp','csharp','java','python']));
test('v2 혼합언어 수업 저장과 재열기', () => { const lesson = createLesson(draft); assert.equal(lesson.tasks[0].language, 'python'); assert.equal(normalizeLesson(JSON.stringify(lesson)).tasks[1].language, 'cpp'); });
test('v1 Java 수업 마이그레이션', () => { const lesson = normalizeLesson({ kind: 'classtime.lesson', schemaVersion: 1, id: 'old', title: '기존', language: 'java', tasks: [{ id: 't1', title: '문제', description: '', starterCode: '', tests: [{ input: '', expectedOutput: '' }] }] }); assert.equal(lesson.tasks[0].language, 'java'); assert.equal(lesson.importedFromV1, true); });
test('입력 데이터 및 중복 문제 검증', () => { const lesson = createLesson(draft); lesson.tasks[1].id = lesson.tasks[0].id; assert.throws(() => normalizeLesson(lesson), /중복/); });
test('결과 파일 채점 요약', () => { const lesson = createLesson(draft); const grades = { [lesson.tasks[0].id]: { passed: true, details: [{ number:1, passed:true }] }}; const result = createResult({ lesson, studentName: '학생', codes: {}, grades }); assert.equal(normalizeResult(result).tasks.length, 2); assert.equal(gradeSummary(result).score, 10); });

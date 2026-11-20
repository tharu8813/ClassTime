'use strict';
const crypto = require('node:crypto');
const { normalizeOutput } = require('./formats.cjs');

const LANGUAGES = Object.freeze({
  java: { label: 'Java', extension: 'java', filename: 'Main.java', monaco: 'java' },
  python: { label: 'Python', extension: 'py', filename: 'main.py', monaco: 'python' },
  c: { label: 'C', extension: 'c', filename: 'main.c', monaco: 'cpp' },
  cpp: { label: 'C++', extension: 'cpp', filename: 'main.cpp', monaco: 'cpp' },
  csharp: { label: 'C#', extension: 'cs', filename: 'Program.cs', monaco: 'csharp' }
});
const LESSON = 'classtime.lesson';
const RESULT = 'classtime.result';
const VERSION = 2;
const assert = (value, message) => { if (!value) throw new Error(message); };
const text = (value, limit = 20000) => typeof value === 'string' && value.length <= limit;
const json = (raw) => typeof raw === 'string' ? JSON.parse(raw) : raw;
const uuid = () => crypto.randomUUID();
const validLanguage = (language) => Object.prototype.hasOwnProperty.call(LANGUAGES, language);
const validId = value => text(value, 100) && value.length > 0 && !/[\\/\x00-\x1f]/.test(value);

function normalizeLesson(raw) {
  const source = json(raw);
  assert(source && typeof source === 'object' && !Array.isArray(source) && source.kind === LESSON,
    '올바르지 않은 ClassTime 수업 파일입니다.');
  assert(source.schemaVersion === 1 || source.schemaVersion === VERSION, '지원하지 않는 수업 파일 버전입니다.');
  assert(validId(source.id) && text(source.title, 150) && source.title.trim(), '수업 ID 또는 제목 오류');
  assert(Array.isArray(source.tasks) && source.tasks.length > 0 && source.tasks.length <= 100, '문제는 1~100개여야 합니다.');
  if (source.schemaVersion === 1) assert(source.language === 'java', 'v1 수업은 Java만 지원합니다.');
  const seen = new Set();
  const tasks = source.tasks.map((task, i) => {
    assert(task && typeof task === 'object' && validId(task.id) && !seen.has(task.id), `문제 ${i + 1}: 중복되거나 잘못된 ID`);
    seen.add(task.id);
    const language = source.schemaVersion === 1 ? 'java' : task.language;
    assert(validLanguage(language), `문제 ${i + 1}: 지원하지 않는 언어`);
    assert(text(task.title, 150) && task.title.trim(), `문제 ${i + 1}: 제목 오류`);
    assert(text(task.description, 20000) && text(task.starterCode, 150000), `문제 ${i + 1}: 설명 또는 시작 코드 오류`);
    assert(Array.isArray(task.tests) && task.tests.length > 0 && task.tests.length <= 30, `문제 ${i + 1}: 테스트는 1~30개여야 합니다.`);
    const tests = task.tests.map((test, j) => {
      assert(test && text(test.input, 10000) && text(test.expectedOutput, 10000), `문제 ${i + 1} 테스트 ${j + 1}: 입력/출력 오류`);
      assert(test.visibility === undefined || ['public', 'hidden'].includes(test.visibility), '테스트 공개 설정 오류');
      return { input: test.input, expectedOutput: test.expectedOutput,
        visibility: test.visibility || 'public' };
    });
    return { id: task.id, title: task.title, description: task.description,
      language, starterCode: task.starterCode, tests,
      hint: text(task.hint, 10000) ? task.hint : '', points: Number.isInteger(task.points) && task.points >= 1 && task.points <= 100 ? task.points : 10 };
  });
  return { kind: LESSON, schemaVersion: VERSION, id: source.id, title: source.title,
    description: text(source.description, 10000) ? source.description : '',
    createdAt: text(source.createdAt, 60) ? source.createdAt : '',
    tasks, importedFromV1: source.schemaVersion === 1 };
}
function createLesson({ id, title, description = '', tasks }) {
  return normalizeLesson({ kind: LESSON, schemaVersion: VERSION, id: id || uuid(), title, description,
    createdAt: new Date().toISOString(), tasks: tasks.map(t => ({ ...t, id: t.id || uuid() })) });
}
function normalizeResult(raw) {
  const result = json(raw);
  assert(result && result.kind === RESULT && [1, VERSION].includes(result.schemaVersion), '제출 파일 형식 오류');
  assert(validId(result.lessonId) && text(result.lessonTitle, 150) && text(result.studentName, 100) && result.studentName.trim(), '제출자/수업 정보 오류');
  assert(Array.isArray(result.tasks) && result.tasks.length <= 100, '제출 목록 오류');
  result.tasks.forEach((task, i) => {
    assert(task && validId(task.id) && text(task.code, 150000) && typeof task.passed === 'boolean', `제출 문제 ${i + 1}: 형식 오류`);
    assert(!task.language || validLanguage(task.language), '제출 언어 형식 오류');
  });
  return result;
}
function createResult({ lesson, studentName, codes, grades }) {
  assert(text(studentName, 100) && studentName.trim(), '학생 이름을 입력하세요.');
  const tasks = lesson.tasks.map(task => ({ id: task.id, title: task.title, language: task.language,
    code: codes[task.id] ?? task.starterCode, passed: grades[task.id]?.passed === true,
    points: grades[task.id]?.passed ? task.points : 0,
    maxPoints: task.points,
    tests: (grades[task.id]?.details || []).map(({ number, passed }) => ({ number, passed })) }));
  return normalizeResult({ kind: RESULT, schemaVersion: VERSION,
    lessonId: lesson.id, lessonTitle: lesson.title, studentName: studentName.trim(),
    submittedAt: new Date().toISOString(), tasks });
}
function gradeSummary(result) {
  const tasks = result.tasks || [];
  return { passed: tasks.filter(t => t.passed).length, total: tasks.length,
    score: tasks.reduce((n, t) => n + (Number(t.points) || 0), 0),
    max: tasks.reduce((n, t) => n + (Number(t.maxPoints) || 0), 0) };
}
module.exports = { LANGUAGES, LESSON, RESULT, VERSION, normalizeLesson, createLesson,
  normalizeResult, createResult, gradeSummary, validLanguage, normalizeOutput };

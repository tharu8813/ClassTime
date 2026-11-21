'use strict';
const { randomUUID, createHash } = require('node:crypto');
const { LANGUAGES, normalizeLesson } = require('./course-v2.cjs');

const KIND = 'classtime.workspace';
const SCHEMA_VERSION = 3;
// Editable authoring presets; grading weights and the JDK distribution are not product decisions.
const DEFAULT_SETTINGS = Object.freeze({ language: 'java', progression: 'free', attemptLimit: 3,
  exhaustionAction: 'practice', unlockOnExhaustion: false, partialCredit: false, feedback: 'basic',
  officialScore: 'private', comparison: 'strict', passPercent: 100, timeLimitMs: 5000, memoryMb: 128, mainClass: 'Main' });
const check = (ok, message) => { if (!ok) throw new Error(message); };
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const text = (value, max) => typeof value === 'string' && value.length <= max;

function normalizeSettings(value = {}) {
  check(record(value), '설정 형식 오류');
  const result = {};
  for (const [key, v] of Object.entries(value)) {
    check([...Object.keys(DEFAULT_SETTINGS), 'javaVersion', 'localWeight'].includes(key), `지원하지 않는 설정: ${key}`);
    // null means inherit; explicit false/zero values must never be handled by truthiness.
    if (v === null) continue;
    if (key === 'language') check(Object.hasOwn(LANGUAGES, v), '지원하지 않는 언어');
    if (key === 'javaVersion') check(Number.isInteger(v) && v >= 8 && v <= 99, 'Java 버전 오류');
    if (key === 'progression') check(['free', 'sequential'].includes(v), '진행 방식 오류');
    if (key === 'attemptLimit') check(Number.isInteger(v) && v >= 0 && v <= 1000, '확인 횟수 오류');
    if (key === 'exhaustionAction') check(['auto', 'manual', 'practice'].includes(v), '소진 후 동작 오류');
    if (['unlockOnExhaustion', 'partialCredit'].includes(key)) check(typeof v === 'boolean', '정책 값 오류');
    if (key === 'feedback') check(['minimal', 'basic', 'detailed', 'full'].includes(v), '피드백 설정 오류');
    if (key === 'officialScore') check(['public', 'private', 'weighted'].includes(v), '공식 점수 정책 오류');
    if (key === 'comparison') check(['strict', 'trim-lines', 'whitespace'].includes(v), '출력 비교 설정 오류');
    if (key === 'passPercent') check(Number.isFinite(v) && v > 0 && v <= 100, '통과 기준 오류');
    if (key === 'localWeight') check(Number.isFinite(v) && v >= 0 && v <= 1, '로컬 가중치 오류');
    if (key === 'timeLimitMs') check(Number.isInteger(v) && v >= 100 && v <= 60000, '실행 시간 제한 오류');
    if (key === 'memoryMb') check(Number.isInteger(v) && v >= 32 && v <= 1024, '메모리 제한 오류');
    if (key === 'mainClass') check(text(v, 200) && /^(?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$][\w$]*$/.test(v) && !v.startsWith('classtime.internal.'), '실행 클래스 오류');
    result[key] = v;
  }
  return result;
}
function resolveSettings(workspace, lesson, problem) {
  return Object.assign({}, DEFAULT_SETTINGS, normalizeSettings(workspace?.settings),
    normalizeSettings(lesson?.settings), normalizeSettings(problem?.settings));
}
function validSourcePath(value) {
  return text(value, 240) && value.length > 0 && !/[\\:\x00-\x1f<>"|?*]/.test(value) &&
    value.split('/').every(part => part && part !== '.' && part !== '..' &&
      !/[. ]$/.test(part) && !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part));
}
function normalizeWorkspace(raw) {
  const w = typeof raw === 'string' ? JSON.parse(raw) : raw;
  check(record(w) && w.kind === KIND && [1, 2, SCHEMA_VERSION].includes(w.schemaVersion), '지원하지 않는 워크스페이스 형식/버전');
  const seen = new Set();
  const id = value => {
    check(text(value, 100) && /^[A-Za-z0-9_-]+$/.test(value) && !['__proto__', 'constructor', 'prototype'].includes(value.toLowerCase()) && !seen.has(value.toLowerCase()), '중복되거나 잘못된 고유 ID');
    seen.add(value.toLowerCase()); return value;
  };
  const title = value => { check(text(value, 150) && value.trim(), '제목을 150자 이내로 입력하세요.'); return value; };
  const list = (value, max, label) => { check(Array.isArray(value) && value.length <= max, `${label} 개수 오류`); return value; };
  const result = { kind: KIND, schemaVersion: SCHEMA_VERSION, id: id(w.id), title: title(w.title),
    settings: normalizeSettings(w.settings), lessons: [] };
  result.libraries = list(w.libraries ?? [], 30, '라이브러리').map(lib => {
    check(record(lib) && text(lib.name, 100) && validSourcePath(lib.name) && !lib.name.includes('/') && /\.jar$/i.test(lib.name), 'JAR 파일명 오류');
    check(text(lib.data, 7_000_000) && Buffer.from(lib.data, 'base64').toString('base64') === lib.data, 'JAR 데이터 오류');
    const bytes = Buffer.from(lib.data, 'base64');
    check(bytes.length >= 4 && bytes.readUInt32LE(0) === 0x04034b50, 'JAR 압축 파일 형식 오류');
    return { id: id(lib.id), name: lib.name, data: lib.data, sha256: createHash('sha256').update(bytes).digest('hex'), purpose: lib.purpose === 'junit' ? 'junit' : 'classpath' };
  });
  result.lessons = list(w.lessons, 100, '수업').map(l => {
    check(record(l), '수업 형식 오류');
    return { id: id(l.id), title: title(l.title), settings: normalizeSettings(l.settings),
      problems: list(l.problems, 100, '문제').map(p => {
        check(record(p), '문제 형식 오류');
        check(text(p.description, 20000), '문제 설명 오류');
        check(['console', 'method', 'class'].includes(p.type), '문제 유형 오류');
        check(Number.isFinite(p.points) && p.points > 0 && p.points <= 10000, '문제 배점 오류');
        check(p.learningObjectives === undefined || text(p.learningObjectives, 10000), '학습 목표 오류');
        check(p.difficulty === undefined || ['', 'beginner', 'intermediate', 'advanced'].includes(p.difficulty), '난이도 오류');
        const paths = new Set();
        return { id: id(p.id), title: title(p.title), description: p.description, type: p.type,
          points: p.points, settings: normalizeSettings(p.settings),
          learningObjectives: p.learningObjectives ?? '', difficulty: p.difficulty ?? '',
          examples: list(p.examples ?? [], 30, '예제').map(example => {
            check(record(example) && text(example.input, 10000) && text(example.output, 10000), '예제 입출력 오류');
            return { input: example.input, output: example.output };
          }),
          hint: text(p.hint, 10000) ? p.hint : '', teacherNotes: text(p.teacherNotes, 20000) ? p.teacherNotes : '',
          gradingVersion: Number.isSafeInteger(p.gradingVersion) && p.gradingVersion > 0 ? p.gradingVersion : 1,
          libraryIds: list(p.libraryIds ?? [], 30, '연결 라이브러리').map(value => {
            check(result.libraries.some(lib => lib.id === value), '연결된 JAR이 없습니다.'); return value;
          }),
          tests: list(p.tests ?? [], 100, '테스트').map(t => {
            check(record(t) && ['console', 'method', 'junit'].includes(t.type) && ['public', 'private'].includes(t.visibility), '테스트 형식 오류');
            check(Number.isFinite(t.weight) && t.weight > 0 && t.weight <= 10000 && typeof t.required === 'boolean', '테스트 배점 오류');
            const test = { id: id(t.id), type: t.type, visibility: t.visibility, weight: t.weight, required: t.required };
            if (t.type === 'console') {
              check(text(t.input, 10000) && text(t.expectedOutput, 10000), '테스트 입출력 오류');
              return { ...test, input: t.input, expectedOutput: t.expectedOutput };
            }
            if (t.type === 'junit') {
              check(text(t.className, 200) && /^(?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$][\w$]*$/.test(t.className) && text(t.source, 150000), '고급 테스트 코드 오류');
              return { ...test, className: t.className, source: t.source };
            }
            check(text(t.className, 200) && /^(?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$][\w$]*$/.test(t.className) && text(t.methodName, 100) && /^[A-Za-z_$][\w$]*$/.test(t.methodName), '메서드 테스트 오류');
            check(Array.isArray(t.arguments) && t.arguments.length <= 30 && text(JSON.stringify(t.arguments), 10000), '메서드 인수 오류');
            check(t.expected !== undefined && text(JSON.stringify(t.expected), 10000), '기대 반환값 오류');
            return { ...test, className: t.className, methodName: t.methodName, arguments: structuredClone(t.arguments),
              expected: structuredClone(t.expected), isStatic: t.isStatic === true, expectedException: text(t.expectedException, 200) ? t.expectedException : '' };
          }),
          files: list(p.files, 100, '파일').map(f => {
            check(record(f) && validSourcePath(f.path), '잘못된 소스 상대 경로');
            const key = f.path.toLowerCase();
            check(![...paths].some(other => other === key || other.startsWith(key + '/') || key.startsWith(other + '/')), '중복 파일 경로'); paths.add(key);
            check(text(f.content, 150000) && typeof f.readOnly === 'boolean', '소스 파일 내용/권한 오류');
            return { id: id(f.id), path: f.path, content: f.content, readOnly: f.readOnly };
          }) };
      }) };
  });
  check(Buffer.byteLength(JSON.stringify(result)) <= 10_000_000, '워크스페이스가 10MB를 초과합니다.');
  return result;
}
function migrateLesson(raw) {
  const legacy = normalizeLesson(raw);
  const stable = (type, value) => createHash('sha256').update(`${type}\0${legacy.id}\0${value}`).digest('hex');
  const workspace = createWorkspace(legacy.title);
  workspace.id = stable('workspace', legacy.id);
  workspace.lessons.push({ id: stable('lesson', legacy.id), title: legacy.title, settings: {}, problems: legacy.tasks.map(t => ({
    id: stable('problem', t.id), title: t.title, description: t.description, hint: t.hint, teacherNotes: '',
    type: 'console', points: t.points, settings: { language: t.language, comparison: 'trim-lines' },
    files: [{ id: stable('file', t.id), path: LANGUAGES[t.language].filename, content: t.starterCode, readOnly: false }],
    tests: t.tests.map((test, index) => ({ id: stable('test', `${t.id}:${index}`), type: 'console',
      visibility: test.visibility === 'hidden' ? 'private' : 'public', input: test.input, expectedOutput: test.expectedOutput, weight: 1, required: true }))
  })) });
  return normalizeWorkspace(workspace);
}
function legacyFileId(lessonId, taskId) {
  return createHash('sha256').update(`file\0${lessonId}\0${taskId}`).digest('hex');
}
function createWorkspace(title = '새 워크스페이스') {
  return normalizeWorkspace({ kind: KIND, schemaVersion: SCHEMA_VERSION, id: randomUUID(), title, settings: {}, lessons: [] });
}

module.exports = { KIND, SCHEMA_VERSION, DEFAULT_SETTINGS, normalizeSettings, resolveSettings,
  validSourcePath, normalizeWorkspace, createWorkspace, migrateLesson, legacyFileId };

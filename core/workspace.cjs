'use strict';
const { randomUUID, createHash } = require('node:crypto');
const { LANGUAGES, normalizeLesson } = require('./course-v2.cjs');
const { QUIZ_TYPES, CODE_TYPES, normalizeQuiz } = require('./quiz.cjs');

const KIND = 'classtime.workspace';
const SCHEMA_VERSION = 3;
// Editable authoring presets; grading weights and the JDK distribution are not product decisions.
// Every test is visible to students (there is no public/private split); older files may still carry
// the removed officialScore / localWeight settings and a test "visibility", which are dropped on read.
const REMOVED_SETTINGS = new Set(['officialScore', 'localWeight']);
const DEFAULT_SETTINGS = Object.freeze({ language: 'java', progression: 'free', attemptLimit: 10,
  exhaustionAction: 'practice', unlockOnExhaustion: false, partialCredit: true, feedback: 'basic',
  comparison: 'trim-lines', passPercent: 100, timeLimitMs: 10000, runCpuSeconds: 10, memoryMb: 128, mainClass: 'Main' });
const check = (ok, message) => { if (!ok) throw new Error(message); };
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const text = (value, max) => typeof value === 'string' && value.length <= max;

function normalizeSettings(value = {}) {
  check(record(value), '설정 형식 오류');
  const result = {};
  for (const [key, v] of Object.entries(value)) {
    if (REMOVED_SETTINGS.has(key)) continue;
    check([...Object.keys(DEFAULT_SETTINGS), 'javaVersion'].includes(key), `지원하지 않는 설정: ${key}`);
    // null means inherit; explicit false/zero values must never be handled by truthiness.
    if (v === null) continue;
    if (key === 'language') check(Object.hasOwn(LANGUAGES, v), '지원하지 않는 언어');
    if (key === 'javaVersion') check(Number.isInteger(v) && v >= 8 && v <= 99, 'Java 버전 오류');
    if (key === 'progression') check(['free', 'sequential'].includes(v), '진행 방식 오류');
    if (key === 'attemptLimit') check(Number.isInteger(v) && v >= 0 && v <= 1000, '확인 횟수 오류');
    if (key === 'exhaustionAction') check(['auto', 'manual', 'practice'].includes(v), '소진 후 동작 오류');
    if (['unlockOnExhaustion', 'partialCredit'].includes(key)) check(typeof v === 'boolean', '정책 값 오류');
    if (key === 'feedback') check(['minimal', 'basic', 'detailed', 'full'].includes(v), '피드백 설정 오류');
    if (key === 'comparison') check(['strict', 'trim-lines', 'whitespace'].includes(v), '출력 비교 설정 오류');
    if (key === 'passPercent') check(Number.isFinite(v) && v > 0 && v <= 100, '통과 기준 오류');
    if (key === 'timeLimitMs') check(Number.isInteger(v) && v >= 100 && v <= 60000, '실행 시간 제한 오류');
    if (key === 'runCpuSeconds') check(Number.isInteger(v) && v >= 1 && v <= 600, '실행 CPU 시간 제한 오류');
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
// "외부 IDE로 풀이 허용" (docs/COMPETITION_DESIGN.md §2). Java → Eclipse, C# → Visual Studio.
// Absent or disabled means the problem is solved in ClassTime's own editor as before.
const EXTERNAL_IDE_DEFAULTS = Object.freeze({
  enabled: false, editInClassTime: false, projectName: '',
  java: Object.freeze({ compliance: 12, windowBuilder: true }),
  csharp: Object.freeze({ framework: 'v4.7.2', efModel: 'student' }),
  database: Object.freeze({ engine: 'none', name: '' })
});
const PROJECT_NAME = /^[\p{L}_][\p{L}\p{N}_]{0,63}$/u;
// The project type is independent of whether an external IDE is required.
function isInternalSwing(problem, language) {
  return language === 'java' && problem?.externalIde?.java?.projectType === 'swing' && !problem.externalIde.enabled;
}
function normalizeExternalIde(value) {
  if (value === undefined || value === null) return undefined;
  check(record(value), '외부 IDE 설정 형식 오류');
  const java = { ...EXTERNAL_IDE_DEFAULTS.java, ...(value.java ?? {}) }, csharp = { ...EXTERNAL_IDE_DEFAULTS.csharp, ...(value.csharp ?? {}) };
  const database = { ...EXTERNAL_IDE_DEFAULTS.database, ...(value.database ?? {}) };
  check(typeof (value.enabled ?? false) === 'boolean' && typeof (value.editInClassTime ?? false) === 'boolean', '외부 IDE 설정 값 오류');
  check(value.projectName === undefined || value.projectName === '' || (text(value.projectName, 64) && PROJECT_NAME.test(value.projectName)), '프로젝트 이름은 문자·숫자·밑줄 64자 이내이며 문자나 밑줄로 시작해야 합니다.');
  check(Number.isInteger(java.compliance) && java.compliance >= 8 && java.compliance <= 99 && typeof java.windowBuilder === 'boolean' && (java.projectType === undefined || ['console', 'swing'].includes(java.projectType)), 'Eclipse 프로젝트 설정 오류');
  check(['v4.7.2', 'v4.8', 'v4.8.1'].includes(csharp.framework) && ['student', 'provided'].includes(csharp.efModel) && (csharp.projectType === undefined || ['console', 'windows-forms'].includes(csharp.projectType)), 'Visual Studio 프로젝트 설정 오류');
  check(['none', 'mysql', 'mssql'].includes(database.engine) && (database.name === '' || (text(database.name, 64) && /^[\p{L}\p{N}_]+$/u.test(database.name))), 'DB 설정 오류');
  return { enabled: value.enabled ?? false, editInClassTime: value.editInClassTime ?? false, projectName: value.projectName ?? '',
    java: { compliance: java.compliance, windowBuilder: java.windowBuilder, ...(java.projectType === undefined ? {} : { projectType: java.projectType }) }, csharp: { framework: csharp.framework, efModel: csharp.efModel, ...(csharp.projectType === undefined ? {} : { projectType: csharp.projectType }) },
    database: normalizeDatabaseDefinition(database) };
}
// Competition DB definition (docs/COMPETITION_DESIGN.md §4): the teacher's DDL, the structure the
// server built from it (read back with core/db/provision.cjs) and the table data as text/null cells.
// Only shape and limits are checked here; types, keys and references are checked before a DB is made.
const DB_LIMITS = Object.freeze({ schema: 200_000, tables: 50, columns: 200, rows: 5000, cells: 200_000, cell: 4000 });
const DB_FAMILIES = ['int', 'decimal', 'float', 'bit', 'date', 'datetime', 'time', 'string', 'other'];
function normalizeDatabaseDefinition(database) {
  const result = { engine: database.engine, name: database.name };
  if (database.schema !== undefined) { check(text(database.schema, DB_LIMITS.schema), 'DB 정의 쿼리는 200,000자 이하여야 합니다.'); result.schema = database.schema; }
  const identifier = value => text(value, 128) && value.length > 0;
  if (database.structure !== undefined && database.structure !== null) {
    const s = database.structure;
    check(record(s) && Array.isArray(s.tables) && s.tables.length <= DB_LIMITS.tables, 'DB 구조 형식 오류');
    const names = new Set();
    result.structure = { engine: s.engine === 'mssql' ? 'mssql' : 'mysql', views: Array.isArray(s.views) ? s.views.filter(v => identifier(v)).slice(0, 100) : [], tables: s.tables.map(t => {
      check(record(t) && identifier(t.name) && !names.has(t.name.toLowerCase()) && Array.isArray(t.columns) && t.columns.length > 0 && t.columns.length <= DB_LIMITS.columns, 'DB 테이블 구조 오류');
      names.add(t.name.toLowerCase());
      const columnNames = new Set();
      const columns = t.columns.map(c => {
        check(record(c) && identifier(c.name) && !columnNames.has(c.name.toLowerCase()) && DB_FAMILIES.includes(c.family) && text(c.dataType, 64) && text(c.sqlType ?? '', 200), 'DB 열 구조 오류');
        columnNames.add(c.name.toLowerCase());
        const n = v => v === null || v === undefined ? null : (check(Number.isInteger(v) && v >= 0 && v <= 2 ** 31, 'DB 열 크기 오류'), v);
        return { name: c.name, dataType: c.dataType, family: c.family, sqlType: c.sqlType ?? c.dataType, nullable: c.nullable === true, auto: c.auto === true,
          hasDefault: c.hasDefault === true, computed: c.computed === true, length: n(c.length), precision: n(c.precision), scale: n(c.scale),
          ...(c.byteLength ? { byteLength: true } : {}), ...(c.unsigned ? { unsigned: true } : {}), ...(c.boolean ? { boolean: true } : {}),
          ...(Array.isArray(c.enumValues) ? { enumValues: c.enumValues.filter(v => text(v, 500)).slice(0, 200) } : {}) };
      });
      const keyList = list => { check(Array.isArray(list) && list.length <= DB_LIMITS.columns && list.every(name => columnNames.has(String(name).toLowerCase())), 'DB 키 구조 오류'); return [...list]; };
      return { name: t.name, columns, primaryKey: keyList(t.primaryKey ?? []), uniques: (t.uniques ?? []).slice(0, 50).map(keyList),
        foreignKeys: (t.foreignKeys ?? []).slice(0, 50).map(fk => {
          check(record(fk) && identifier(fk.refTable) && Array.isArray(fk.refColumns) && fk.refColumns.every(identifier), 'DB 외래키 구조 오류');
          return { name: text(fk.name, 128) ? fk.name : '', columns: keyList(fk.columns), refTable: fk.refTable, refColumns: [...fk.refColumns] };
        }) };
    }) };
  }
  if (database.data !== undefined && database.data !== null) {
    check(record(database.data), 'DB 데이터 형식 오류');
    const tables = new Map((result.structure?.tables || []).map(t => [t.name, t]));
    let cells = 0; result.data = {};
    for (const [name, rows] of Object.entries(database.data)) {
      const table = tables.get(name);
      check(table && Array.isArray(rows) && rows.length <= DB_LIMITS.rows, `DB 데이터 오류: ${name}`);
      result.data[name] = rows.map(row => {
        check(Array.isArray(row) && row.length === table.columns.length && row.every(v => v === null || text(v, DB_LIMITS.cell)), `DB 데이터 행 오류: ${name}`);
        cells += row.length; return [...row];
      });
    }
    check(cells <= DB_LIMITS.cells, 'DB 데이터 칸 수가 200,000개를 넘습니다.');
  }
  return result;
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
    check(record(lib) && text(lib.name, 100) && validSourcePath(lib.name) && !lib.name.includes('/') && /\.(?:jar|dll)$/i.test(lib.name), '라이브러리 파일명 오류');
    check(text(lib.data, 7_000_000) && Buffer.from(lib.data, 'base64').toString('base64') === lib.data, 'JAR 데이터 오류');
    const bytes = Buffer.from(lib.data, 'base64');
    if (/\.jar$/i.test(lib.name)) check(bytes.length >= 4 && bytes.readUInt32LE(0) === 0x04034b50, 'JAR 압축 파일 형식 오류');
    else check(bytes.length >= 64 && bytes.readUInt16LE(0) === 0x5a4d, 'DLL 실행 파일 형식 오류');
    return { id: id(lib.id), name: lib.name, data: lib.data, sha256: createHash('sha256').update(bytes).digest('hex'),
      ...( /\.jar$/i.test(lib.name) ? { purpose: lib.purpose === 'junit' ? 'junit' : 'classpath' } : { purpose: 'assembly' }) };
  });
  result.lessons = list(w.lessons, 100, '수업').map(l => {
    check(record(l), '수업 형식 오류');
    return { id: id(l.id), title: title(l.title), settings: normalizeSettings(l.settings),
      problems: list(l.problems, 100, '문제').map(p => {
        check(record(p), '문제 형식 오류');
        check(text(p.description, 20000), '문제 설명 오류');
        check([...CODE_TYPES, ...QUIZ_TYPES].includes(p.type), '문제 유형 오류');
        const quiz = QUIZ_TYPES.includes(p.type) ? normalizeQuiz(p.type, p.quiz) : undefined;
        check(p.assessmentMode === undefined || ['learning', 'assignment', 'assessment'].includes(p.assessmentMode), '평가 운영 모드 오류');
        check(!quiz || !p.assessmentMode || p.assessmentMode === 'learning' || (p.type !== 'theory' && p.assessmentMode === 'assessment'), '이론 문제 또는 비코드 과제 모드는 지원하지 않습니다.');
        check(!quiz?.withheld || p.assessmentMode === 'assessment', '비공개 정답은 평가 모드에서만 지원합니다.');
        check(p.requireIdentityConfirmation === undefined || typeof p.requireIdentityConfirmation === 'boolean', '본인 확인 설정 오류');
        // Quiz problems (core/quiz.cjs) have no sources, tests or external IDE.
        check(!quiz || ((p.files ?? []).length === 0 && (p.tests ?? []).length === 0 && !p.externalIde?.enabled && !(p.libraryIds ?? []).length),
          '코드를 실행하지 않는 문제에는 소스 파일·채점 테스트·외부 IDE를 넣을 수 없습니다.');
        check(Number.isFinite(p.points) && p.points > 0 && p.points <= 10000, '문제 배점 오류');
        check(p.learningObjectives === undefined || text(p.learningObjectives, 10000), '학습 목표 오류');
        check(p.difficulty === undefined || ['', 'beginner', 'intermediate', 'advanced'].includes(p.difficulty), '난이도 오류');
        for (const key of ['allowStudentCreateFile', 'allowStudentCreateFolder']) check(p[key] === undefined || typeof p[key] === 'boolean', '학생 프로젝트 생성 권한 오류');
        const paths = new Set();
        const folderKeys = new Set();
        const projectFolders = list(p.projectFolders ?? [], 100, '프로젝트 폴더').map(folder => {
          check(!quiz && validSourcePath(folder), '잘못된 프로젝트 폴더 경로');
          const key = folder.toLowerCase();
          check(!folderKeys.has(key), '중복 프로젝트 폴더'); folderKeys.add(key);
          return folder;
        });
        const referenceCode = {};
        check(p.referenceCode === undefined || (!quiz && record(p.referenceCode)), '완성 코드 형식 오류');
        return { id: id(p.id), title: title(p.title), description: p.description, type: p.type,
          points: p.points, settings: normalizeSettings(p.settings),
          learningObjectives: p.learningObjectives ?? '', difficulty: p.difficulty ?? '',
          examples: list(p.examples ?? [], 30, '예제').map(example => {
            check(record(example) && text(example.input, 10000) && text(example.output, 10000), '예제 입출력 오류');
            return { input: example.input, output: example.output };
          }),
          hint: text(p.hint, 10000) ? p.hint : '', teacherNotes: text(p.teacherNotes, 20000) ? p.teacherNotes : '',
          // The teacher's approval for the student AI tutor (docs/AI_ASSIST.md). Absent means not approved.
          ...(p.aiHelp === true ? { aiHelp: true } : {}),
          ...(text(p.aiTutorGuidance, 2000) && p.aiTutorGuidance.trim() ? { aiTutorGuidance: p.aiTutorGuidance.trim() } : {}),
          ...(!quiz && p.deferredGrading === true ? { deferredGrading: true } : {}),
          ...(p.assessmentMode && p.assessmentMode !== 'learning' ? { assessmentMode: p.assessmentMode } : {}),
          ...(p.assessmentMode === 'assessment' && p.requireIdentityConfirmation === true ? { requireIdentityConfirmation: true } : {}),
          gradingVersion: Number.isSafeInteger(p.gradingVersion) && p.gradingVersion > 0 ? p.gradingVersion : 1,
          libraryIds: list(p.libraryIds ?? [], 30, '연결 라이브러리').map(value => {
            check(result.libraries.some(lib => lib.id === value), '연결된 라이브러리가 없습니다.'); return value;
          }),
          ...(p.nugetPackages === undefined ? {} : { nugetPackages: list(p.nugetPackages, 30, 'NuGet 패키지').map(pkg => {
            check(record(pkg) && text(pkg.id, 100) && /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(pkg.id)
              && text(pkg.version, 100) && /^\d+(?:\.\d+){1,3}(?:[-+][0-9A-Za-z.-]+)?$/.test(pkg.version), 'NuGet 패키지 ID 또는 버전 오류');
            return { id: pkg.id, version: pkg.version };
          }) }),
          tests: list(p.tests ?? [], 100, '테스트').map(t => {
            check(record(t) && ['console', 'method', 'junit', 'unittest', 'gui'].includes(t.type), '테스트 형식 오류');
            check(Number.isFinite(t.weight) && t.weight > 0 && t.weight <= 10000 && typeof t.required === 'boolean', '테스트 배점 오류');
            check(t.officialOnly === undefined || typeof t.officialOnly === 'boolean', '테스트 공개 범위 오류');
            const test = { id: id(t.id), type: t.type, weight: t.weight, required: t.required, ...(t.officialOnly === true ? { officialOnly: true } : {}) };
            if (t.type === 'console') {
              check(text(t.input, 10000) && text(t.expectedOutput, 10000), '테스트 입출력 오류');
              // C5: an external-IDE DB problem may check the database after the program ran, and may
              // skip the output comparison (programs that only change data).
              check(t.compareOutput === undefined || typeof t.compareOutput === 'boolean', '출력 비교 설정 오류');
              const database = t.database === undefined || t.database === null ? undefined : t.database;
              check(database === undefined || (record(database) && text(database.query, 20000) && database.query.trim() && text(database.expected, 100000)), 'DB 검사 쿼리·기대 결과 오류');
              check(t.compareOutput !== false || database, '출력 비교를 끄려면 DB 검사를 넣으세요.');
              return { ...test, input: t.input, expectedOutput: t.expectedOutput, ...(t.compareOutput === false ? { compareOutput: false } : {}),
                ...(database ? { database: { query: database.query, expected: database.expected } } : {}) };
            }
            // C6: a GUI scenario (core/external-ide/gui-harness.cjs) for Swing / WinForms programs.
            if (t.type === 'gui') {
              // Blank form / control names may be saved while the teacher edits; grading reports them.
              check(text(t.form, 200) && (t.form === '' || /^[\p{L}_$][\p{L}\p{N}_$]*(?:\.[\p{L}_$][\p{L}\p{N}_$]*)*$/u.test(t.form)), '화면 테스트의 폼 클래스 이름 오류');
              check(Array.isArray(t.steps) && t.steps.length > 0 && t.steps.length <= 100, '화면 테스트 단계는 1~100개여야 합니다.');
              const steps = t.steps.map(step => {
                check(record(step) && ['set', 'click', 'read', 'message', 'answer', 'enabled', 'visible', 'count', 'doubleClick', 'wait', 'focus', 'close', 'key', 'formOpen', 'messageTitle'].includes(step.action) && text(step.target ?? '', 200) && text(step.value ?? '', 10000), '화면 테스트 단계 형식 오류');
                check(!/[\x00-\x1f]/.test(step.target ?? ''), '컨트롤 이름에 줄바꿈·탭을 쓸 수 없습니다.');
                return { action: step.action, target: (step.target ?? '').trim(), value: step.value ?? '' };
              });
              const database = t.database === undefined || t.database === null ? undefined : t.database;
              check(database === undefined || (record(database) && text(database.query, 20000) && database.query.trim() && text(database.expected, 100000)), 'DB 검사 쿼리·기대 결과 오류');
              return { ...test, form: t.form, steps, ...(database ? { database: { query: database.query, expected: database.expected } } : {}) };
            }
            if (t.type === 'junit') {
              check(text(t.className, 200) && /^(?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$][\w$]*$/.test(t.className) && text(t.source, 150000), '고급 테스트 코드 오류');
              return { ...test, className: t.className, source: t.source };
            }
            if (t.type === 'unittest') {
              check(text(t.source, 150000), 'Python unittest 테스트 코드 오류');
              return { ...test, source: t.source };
            }
            check(text(t.className, 200) && /^(?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$][\w$]*$/.test(t.className) && text(t.methodName, 100) && /^[A-Za-z_$][\w$]*$/.test(t.methodName), '메서드 테스트 오류');
            check(Array.isArray(t.arguments) && t.arguments.length <= 30 && text(JSON.stringify(t.arguments), 10000), '메서드 인수 오류');
            check(t.expected !== undefined && text(JSON.stringify(t.expected), 10000), '기대 반환값 오류');
            return { ...test, className: t.className, methodName: t.methodName, arguments: structuredClone(t.arguments),
              expected: structuredClone(t.expected), isStatic: t.isStatic === true, expectedException: text(t.expectedException, 200) ? t.expectedException : '' };
          }),
          ...(quiz ? { quiz } : {}),
          ...(projectFolders.length ? { projectFolders } : {}),
          ...(!quiz && p.allowStudentCreateFile === true ? { allowStudentCreateFile: true } : {}),
          ...(!quiz && p.allowStudentCreateFolder === true ? { allowStudentCreateFolder: true } : {}),
          files: list(quiz ? (p.files ?? []) : p.files, 100, '파일').map(f => {
            check(record(f) && validSourcePath(f.path), '잘못된 소스 상대 경로');
            const key = f.path.toLowerCase();
            check(![...folderKeys].some(folder => folder === key || folder.startsWith(key + '/')), '파일과 프로젝트 폴더 경로 충돌');
            check(![...paths].some(other => other === key || other.startsWith(key + '/') || key.startsWith(other + '/')), '중복 파일 경로'); paths.add(key);
            check(text(f.content, 150000) && typeof f.readOnly === 'boolean', '소스 파일 내용/권한 오류');
            const fileId = id(f.id);
            if (p.referenceCode && Object.hasOwn(p.referenceCode, fileId)) {
              check(text(p.referenceCode[fileId], 150000), '완성 코드는 파일당 150,000자 이하여야 합니다.');
              if (p.referenceCode[fileId].trim()) referenceCode[fileId] = p.referenceCode[fileId];
            }
            let guiForm;
            if (f.guiForm !== undefined) {
              const form = f.guiForm;
              const identifier = /^[\p{L}_$][\p{L}\p{N}_$]*$/u;
              check(record(form) && text(form.className, 200) && form.className.split('.').every(n => identifier.test(n)), '필수 폼 클래스 이름 오류');
              check(Array.isArray(form.controls) && form.controls.length <= 100, '필수 컨트롤 수 제한');
              const names = new Set();
              const controls = form.controls.map(control => {
                check(record(control) && text(control.name, 100) && identifier.test(control.name) && text(control.type, 100) && identifier.test(control.type), '필수 컨트롤 이름·종류 오류');
                check(!names.has(control.name), '필수 컨트롤 이름 중복'); names.add(control.name);
                return { name: control.name, type: control.type };
              });
              check(f.allowStudentDelete !== true && f.allowStudentRename !== true, '필수 폼 소스 파일은 삭제·이름 변경을 허용할 수 없습니다.');
              guiForm = { className: form.className, controls };
            }
            return { id: fileId, path: f.path, content: f.content, readOnly: f.readOnly, ...(guiForm ? { guiForm } : {}),
              ...(f.allowStudentDelete === true ? { allowStudentDelete: true } : {}),
              ...(f.allowStudentRename === true ? { allowStudentRename: true } : {}) };
          }),
          ...(Object.keys(referenceCode).length ? { referenceCode } : {}),
          ...(p.externalIde !== undefined && p.externalIde !== null ? { externalIde: normalizeExternalIde(p.externalIde) } : {}) };
      }) };
  });
  for (const lesson of result.lessons) for (const problem of lesson.problems) {
    const language = resolveSettings(result, lesson, problem).language;
    for (const libraryId of problem.libraryIds) {
      const library = result.libraries.find(item => item.id === libraryId);
      check(library && (language === 'java' ? /\.jar$/i.test(library.name)
        : language === 'csharp' ? /\.dll$/i.test(library.name) : false),
      language === 'java' ? 'Java 문제에는 JAR만 연결할 수 있습니다.'
        : language === 'csharp' ? 'C# 문제에는 DLL만 연결할 수 있습니다.' : '이 언어에는 외부 라이브러리를 연결할 수 없습니다.');
    }
    check(!problem.files.some(f => f.guiForm) || (language === 'csharp' && problem.externalIde?.enabled && problem.externalIde.csharp?.projectType !== 'console'), '필수 폼 설정은 C# 화면 프로젝트에서만 지원합니다.');
    check(new Set(problem.files.filter(f => f.guiForm).map(f => f.guiForm.className)).size === problem.files.filter(f => f.guiForm).length, '필수 폼 클래스 중복');
    check(language === 'csharp' || !problem.nugetPackages?.length, 'NuGet 패키지는 C# 문제에서만 사용할 수 있습니다.');
    check(language === 'python' || !problem.tests.some(t => t.type === 'unittest'), 'unittest 테스트는 Python 문제에서만 쓸 수 있습니다.');
    // R5: C/C++ are graded with console tests only (tier 2).
    check(!['c', 'cpp'].includes(language) || problem.tests.every(t => t.type === 'console'), 'C·C++ 문제는 콘솔 테스트(입력·출력)만 쓸 수 있습니다.');
    const usesDb = problem.externalIde?.enabled && problem.externalIde.database.engine !== 'none';
    check(usesDb || !problem.tests.some(t => t.database), 'DB 검사는 DB를 쓰는 외부 IDE 문제에서만 쓸 수 있습니다.');
    const internalSwing = isInternalSwing(problem, language);
    check(language !== 'csharp' || problem.externalIde?.csharp?.projectType !== 'windows-forms' || problem.externalIde.enabled, 'C# 화면 프로젝트는 Visual Studio 외부 IDE 풀이가 필요합니다.');
    check(problem.externalIde?.enabled || internalSwing || !problem.tests.some(t => t.type === 'gui'), '화면 테스트는 Java 화면 앱 또는 외부 IDE(Eclipse·Visual Studio) 문제에서만 쓸 수 있습니다.');
    if (internalSwing) check(problem.tests.every(t => t.type === 'console' || t.type === 'gui'), 'Java 화면 앱은 콘솔 테스트와 화면 테스트만 쓸 수 있습니다.');
    if (!problem.externalIde?.enabled) continue;
    check((language !== 'csharp' || problem.externalIde.csharp.projectType !== 'console') && (language !== 'java' || problem.externalIde.java.projectType !== 'console') || !problem.tests.some(t => t.type === 'gui'), '콘솔 프로젝트는 화면 테스트를 사용할 수 없습니다.');
    check(problem.tests.every(t => t.type === 'console' || t.type === 'gui'), '외부 IDE 문제는 콘솔 테스트와 화면 테스트만 쓸 수 있습니다. 메서드·JUnit 테스트를 지우세요.');
    check(language === 'java' || language === 'csharp', '외부 IDE 풀이는 Java(Eclipse)와 C#(Visual Studio) 문제만 지원합니다.');
  }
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
      input: test.input, expectedOutput: test.expectedOutput, weight: 1, required: true }))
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
  validSourcePath, normalizeWorkspace, createWorkspace, migrateLesson, legacyFileId, normalizeExternalIde, EXTERNAL_IDE_DEFAULTS, isInternalSwing };

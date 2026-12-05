'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createWorkspace, normalizeWorkspace, resolveSettings, validSourcePath, DEFAULT_SETTINGS, migrateLesson } = require('../core/workspace.cjs');

function fixture() {
  const w = createWorkspace('자바 수업');
  w.lessons.push({ id: 'lesson-1', title: '기초', settings: {}, problems: [{ id: 'problem-1', title: '출력',
    description: '', points: 10, type: 'console', settings: {}, files: [{ id: 'file-1', path: 'Main.java', content: 'class Main {}', readOnly: false }] }] });
  return w;
}
test('워크스페이스 JSON 왕복 및 제목/순서 변경 시 ID 보존', () => {
  const w = fixture(); const ids = [w.id, w.lessons[0].id, w.lessons[0].problems[0].id];
  w.title = '변경'; w.lessons[0].title = '이름 변경';
  const reopened = normalizeWorkspace(JSON.stringify(w));
  assert.deepEqual([reopened.id, reopened.lessons[0].id, reopened.lessons[0].problems[0].id], ids);
  assert.deepEqual(reopened.lessons[0].problems[0].files, w.lessons[0].problems[0].files);
});

test('학습 목표·난이도·예제는 저장 왕복에서 보존하고 잘못된 값은 거부한다', () => {
  const w = fixture(), p = w.lessons[0].problems[0];
  Object.assign(p, { learningObjectives: '문자열을 출력한다.', difficulty: 'beginner', examples: [{ input: '한글\n', output: '<script>예제</script>\n' }] });
  const reopened = normalizeWorkspace(JSON.stringify(w)).lessons[0].problems[0];
  assert.equal(reopened.learningObjectives, p.learningObjectives);
  assert.equal(reopened.difficulty, p.difficulty);
  assert.deepEqual(reopened.examples, p.examples);
  p.difficulty = 'unknown'; assert.throws(() => normalizeWorkspace(w), /난이도/); p.difficulty = '';
  p.learningObjectives = 'x'.repeat(10001); assert.throws(() => normalizeWorkspace(w), /학습 목표/); p.learningObjectives = '';
  p.examples = [{ input: 1, output: '' }]; assert.throws(() => normalizeWorkspace(w), /예제/);
  p.examples = Array.from({ length: 31 }, () => ({ input: '', output: '' })); assert.throws(() => normalizeWorkspace(w), /예제/);
});

test('문서 스키마 v1·v2는 메타데이터 기본값을 가진 v3로 이관한다', () => {
  for (const version of [1, 2]) {
    const w = fixture(); w.schemaVersion = version;
    const converted = normalizeWorkspace(w), p = converted.lessons[0].problems[0];
    assert.equal(converted.schemaVersion, 3); assert.equal(w.schemaVersion, version);
    assert.equal(p.learningObjectives, ''); assert.equal(p.difficulty, ''); assert.deepEqual(p.examples, []);
  }
});
test('문제 → 수업 → 워크스페이스 → 프로그램 설정 상속, null은 상속', () => {
  const w = fixture(), l = w.lessons[0], p = l.problems[0];
  w.settings = { javaVersion: 21, progression: 'sequential' };
  l.settings = { javaVersion: 25 }; p.settings = { javaVersion: null, progression: 'free' };
  assert.deepEqual(resolveSettings(w, l, p), { ...DEFAULT_SETTINGS, javaVersion: 25, progression: 'free' });
  assert.throws(() => normalizeWorkspace({ ...w, settings: { privateWeight: 1 } }), /지원하지 않는 설정/);
  // [실행] CPU limit (seconds) is inherited like the others; it is not a grading setting.
  w.settings.runCpuSeconds = 30; p.settings.runCpuSeconds = 3;
  assert.equal(resolveSettings(w, l, p).runCpuSeconds, 3);
  assert.equal(resolveSettings(w, l, { ...p, settings: {} }).runCpuSeconds, 30);
  for (const bad of [0, 601, 1.5, '10']) assert.throws(() => normalizeWorkspace({ ...w, settings: { runCpuSeconds: bad } }), /CPU 시간 제한 오류/);
});
test('기존 수업 명시적 이관은 원본을 보존하고 같은 고유 ID를 생성', () => {
  const raw = { kind: 'classtime.lesson', schemaVersion: 1, id: 'legacy', title: '이전', language: 'java',
    tasks: [{ id: 't1', title: '첫 문제', description: '', starterCode: 'class Main {}', tests: [{ input: '', expectedOutput: '1', visibility: 'hidden' }] }] };
  const before = JSON.stringify(raw), first = migrateLesson(raw), second = migrateLesson(raw);
  assert.deepEqual(first, second); assert.equal(JSON.stringify(raw), before);
  assert.equal('visibility' in first.lessons[0].problems[0].tests[0], false, '예전 hidden 테스트도 일반 채점 테스트가 됨');
});
test('예전 파일의 테스트 공개 여부와 공식 점수 정책은 읽을 때 사라지고 모든 테스트가 남는다', () => {
  const w = createWorkspace('예전 수업');
  w.settings = { officialScore: 'weighted', localWeight: .3, attemptLimit: 2 };
  w.lessons.push({ id: 'l', title: '수업', settings: { officialScore: 'public' }, problems: [{ id: 'p', title: '문제', description: '', type: 'console', points: 10,
    settings: { officialScore: 'private' }, files: [{ id: 'f', path: 'Main.java', content: 'class Main {}', readOnly: false }],
    tests: [{ id: 'a', type: 'console', visibility: 'public', input: '', expectedOutput: '1', weight: 1, required: true },
      { id: 'b', type: 'console', visibility: 'private', input: '', expectedOutput: '2', weight: 1, required: true }] }] });
  const normalized = normalizeWorkspace(w), problem = normalized.lessons[0].problems[0];
  assert.deepEqual(normalized.settings, { attemptLimit: 2 });
  assert.deepEqual(normalized.lessons[0].settings, {}); assert.deepEqual(problem.settings, {});
  assert.deepEqual(problem.tests.map(t => [t.id, 'visibility' in t]), [['a', false], ['b', false]]);
  const resolved = resolveSettings(normalized, normalized.lessons[0], problem);
  assert.equal('officialScore' in resolved, false); assert.equal('localWeight' in resolved, false);
});
test('위험한 Windows 경로와 경로 이탈 거부', () => {
  for (const path of ['../Main.java', '/Main.java', 'C:/Main.java', 'a\\Main.java', 'a//Main.java', 'a/./Main.java',
    'NUL.java', 'aux/Main.java', 'Main.java:stream', 'a /Main.java', 'a./Main.java', 'bad?.java']) assert.equal(validSourcePath(path), false, path);
  assert.equal(validSourcePath('학교/Main.java'), true);
});
test('전역 ID와 대소문자만 다른 파일 경로 중복 거부', () => {
  const w = fixture(), p = w.lessons[0].problems[0];
  p.files.push({ ...p.files[0], id: 'file-2', path: 'main.JAVA' });
  assert.throws(() => normalizeWorkspace(w), /중복 파일 경로/);
  p.files.pop(); p.id = w.id;
  assert.throws(() => normalizeWorkspace(w), /고유 ID/);
});
test('미지원 버전, 파일 권한 및 소스 크기 검증', () => {
  const w = fixture();
  assert.throws(() => normalizeWorkspace({ ...w, schemaVersion: 999 }), /버전/);
  w.lessons[0].problems[0].files[0].readOnly = 'false';
  assert.throws(() => normalizeWorkspace(w), /권한/);
  w.lessons[0].problems[0].files[0].readOnly = false;
  w.lessons[0].problems[0].files[0].content = 'x'.repeat(150001);
  assert.throws(() => normalizeWorkspace(w), /내용/);
});
test('딕셔너리 예약 키와 대소문자만 다른 고유 ID 거부', () => {
  const w = fixture(); w.lessons[0].problems[0].files[0].id = '__proto__';
  assert.throws(() => normalizeWorkspace(w), /고유 ID/);
  w.lessons[0].problems[0].files[0].id = 'LESSON-1'; assert.throws(() => normalizeWorkspace(w), /고유 ID/);
});


test('프로젝트 탐색기 표시 순서는 저장 후 복원되고 잘못된 경로는 거부된다', () => {
  const w = fixture(), p = w.lessons[0].problems[0];
  p.projectFolders = ['Empty'];
  p.projectTreeOrder = ['Main.java','Empty','Main.java'];
  assert.deepEqual(normalizeWorkspace(JSON.stringify(w)).lessons[0].problems[0].projectTreeOrder,['Main.java','Empty']);
  p.projectTreeOrder = ['../bad'];
  assert.throws(()=>normalizeWorkspace(w),/탐색기 순서/);
});

// R4: one readable block per test for [정답 확인] (student) and the teacher's test run.
// Passed tests are a single line; failed tests show why (build output, error, timeout, output diff).
const MAX = 2000;
// Windows exception codes a crashed program exits with (C/C++ mostly; any language may hit them).
const CRASHES = { 0xC0000005: '잘못된 메모리 접근 (NULL·해제된 포인터, 배열 범위 밖)', 0xC00000FD: '스택 오버플로 (끝나지 않는 재귀 등)',
  0xC0000094: '정수를 0으로 나눔', 0xC0000409: '버퍼 오버런 감지 또는 abort()로 비정상 종료', 0xC000001D: '잘못된 명령 실행', 0xC0000374: '힙 메모리 손상' };
export function crashNote(exitCode) {
  if (!Number.isFinite(exitCode)) return null;
  const code = exitCode >>> 0;
  return CRASHES[code] ? `${CRASHES[code]} · 0x${code.toString(16).toUpperCase()}` : null;
}
const trim = text => { const s = String(text ?? '').trim(); return s.length > MAX ? `${s.slice(0, MAX)}\n… (생략)` : s; };

export function testLabel(test, index, language = 'java') {
  if (!test) return `테스트 ${index + 1}`;
  if (test.type === 'gui') return `화면 테스트 ${index + 1}`;
  if (test.type === 'console') return `콘솔 테스트 ${index + 1}`;
  if (test.type === 'method') {
    let args = '';
    try { args = JSON.stringify(test.arguments ?? []).slice(1, -1); } catch {}
    return `${language === 'python' ? '함수' : '메서드'} ${test.className}.${test.methodName}(${args.length > 60 ? `${args.slice(0, 60)}…` : args})${test.expectedException ? ` → ${test.expectedException} 예외` : ''}`;
  }
  if (test.type === 'junit') return `JUnit ${test.className}`;
  if (test.type === 'unittest') return `unittest ${index + 1}`;
  return `${test.type} ${index + 1}`;
}

/**
 * @param result  judge() result: { passed, score, infrastructure, error, details[] }
 * @param tests   the tests that were run (to name each detail); may be partial or empty
 */
export function describeCheck(result, tests = [], { teacher = false, title = '', language = 'java' } = {}) {
  const head = `${title}${result.passed ? '통과' : result.infrastructure ? (teacher ? '채점 환경 오류' : '채점 환경 오류 · 확인 횟수 복구') : '미통과'}${result.score === undefined ? '' : ` · ${result.score ?? '채점 불가'}점`}`;
  const blocks = [[head, result.error].filter(Boolean).join('\n')];
  const compileShown = new Set();
  (result.details || []).forEach((d, index) => {
    const test = tests.find(t => t.id === d.id), label = d.stage === 'compile' ? `빌드 · ${testLabel(test, index, language)}` : testLabel(test, index, language);
    if (d.passed) { blocks.push(`통과 · ${label}`); return; }
    const lines = [`미통과 · ${label}`];
    // The same build error repeats for every test: show it once.
    // A build that failed without compiler output carries its reason in error: compare what is actually shown.
    const buildText = d.stderr || d.error;
    const problem = d.stage === 'compile' ? (buildText && compileShown.has(buildText) ? '(위와 같은 빌드 오류)' : trim(buildText)) : trim(d.error || d.stderr);
    if (d.stage === 'compile' && buildText) compileShown.add(buildText);
    if (problem) lines.push(problem);
    if (d.timedOut) lines.push('시간 제한 안에 끝나지 않았습니다.');
    if (crashNote(d.exitCode)) lines.push(`비정상 종료: ${crashNote(d.exitCode)}`);
    if (d.memoryLimited) lines.push('메모리 제한을 넘었습니다.');
    if (d.canceled) lines.push('중지되었습니다.');
    if (d.stage !== 'compile' && test?.type === 'console' && d.compareOutput !== false) {
      if (d.stdout !== undefined) lines.push(`실제 출력:\n${trim(d.stdout)}`);
      if (d.expectedOutput !== undefined) lines.push(`예상 출력:\n${trim(d.expectedOutput)}`);
    }
    blocks.push(lines.join('\n'));
  });
  return blocks.join('\n\n');
}

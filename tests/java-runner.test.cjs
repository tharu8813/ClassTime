'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { executeJava, evaluateTask, decodeJavaOutput } = require('../core/java-runner.cjs');
const hasJava = spawnSync('javac', ['-version'], { encoding: 'utf8' }).status === 0;
const source = `import java.util.Scanner;
public class Main {
  public static void main(String[] args) {
    Scanner sc = new Scanner(System.in);
    int a = sc.nextInt(); int b = sc.nextInt();
    System.out.println(a + b);
  }
}`;

test('Java를 로컬 컴파일하고 입력에 따라 실행', { skip: !hasJava }, async () => {
  const run = await executeJava({ code: source, input: '3 5\n' });
  assert.equal(run.stage, 'run');
  assert.equal(run.exitCode, 0, `Java 실행 오류 상세:\n${JSON.stringify(run, null, 2)}`);
  assert.equal(run.stdout.trim(), '8');
});
test('여러 테스트 케이스 통과', { skip: !hasJava }, async () => {
  const grade = await evaluateTask({ code: source, tests: [
    { input: '3 5\n', expectedOutput: '8\n' },
    { input: '-5 3\n', expectedOutput: '-2\n' }
  ] });
  assert.equal(grade.passed, true, `테스트 실패 상세:\n${JSON.stringify(grade, null, 2)}`);
  assert.equal(grade.details.length, 2);
});
test('컴파일 오류를 반환', { skip: !hasJava }, async () => {
  const run = await executeJava({ code: 'public class Main { NOPE }' });
  assert.equal(run.stage, 'compile');
  assert.match(run.stderr, /error/);
});

test('빈 JAVA_TOOL_OPTIONS 환경변수는 오류 출력에 표시되지 않음', { skip: !hasJava }, async () => {
  const before = process.env.JAVA_TOOL_OPTIONS;
  try {
    process.env.JAVA_TOOL_OPTIONS = '';
    const run = await executeJava({ code: 'public class Main { public static void main(String[] args) { System.out.println("OK"); } }' });
    assert.equal(run.stage, 'run');
    assert.equal(run.exitCode, 0, JSON.stringify(run));
    assert.equal(run.stdout.trim(), 'OK');
    assert.doesNotMatch(run.stderr, /Picked up JAVA_TOOL_OPTIONS/);
  } finally {
    if (before === undefined) delete process.env.JAVA_TOOL_OPTIONS;
    else process.env.JAVA_TOOL_OPTIONS = before;
  }
});


test('CP949 한글 출력은 Windows에서 정상적으로 복원', () => {
  // CP949 for 짝수, 홀수. The old code produced ¦�� / Ȧ��.
  assert.equal(decodeJavaOutput(Buffer.from('c2a6bcf6', 'hex'), 'win32'), '짝수');
  assert.equal(decodeJavaOutput(Buffer.from('c8a6bcf6', 'hex'), 'win32'), '홀수');
});
test('UTF-8 한글 출력은 정상적으로 복원하고 스트림 분할에도 안전', () => {
  const original = Buffer.from('짝수\n홀수\n', 'utf8');
  const pieces = [original.subarray(0, 1), original.subarray(1, 4), original.subarray(4)];
  assert.equal(decodeJavaOutput(Buffer.concat(pieces), 'win32'), '짝수\n홀수\n');
});
test('한국어 채점 테스트 4개가 모두 통과', { skip: !hasJava }, async () => {
  const code = `import java.util.Scanner;
public class Main {
  public static void main(String[] args) {
    Scanner sc = new Scanner(System.in);
    int n = sc.nextInt();
    System.out.println(n % 2 == 0 ? "짝수" : "홀수");
  }
}`;
  const graded = await evaluateTask({ code, tests: [
    { input: '2\n', expectedOutput: '짝수' },
    { input: '7\n', expectedOutput: '홀수' },
    { input: '0\n', expectedOutput: '짝수' },
    { input: '-3\n', expectedOutput: '홀수' }
  ] });
  assert.equal(graded.passed, true, JSON.stringify(graded, null, 2));
});

'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { runJava, judgeJava, compare, sourceHash } = require('../core/java-engine.cjs');
const available = spawnSync('javac', ['-version'], { timeout: 5000, windowsHide: true }).status === 0;
const files = [
  { id: 'main', path: 'Main.java', content: 'public class Main { public static void main(String[] args) { System.out.println(Helper.sum(3, 5)); } }' },
  { id: 'helper', path: 'Helper.java', content: 'public class Helper { public static int sum(int a, int b) { return a+b; } }' }
];
const consoleTest = { id: 't', type: 'console', visibility: 'public', input: '', expectedOutput: '8\n', weight: 1, required: true };
test('다중 Java 파일 컴파일 및 콘솔 채점', { skip: !available }, async () => {
  assert.equal((await runJava({ files })).stdout, '8\r\n'.replace(/\r/g, process.platform === 'win32' ? '\r' : ''));
  const result = await judgeJava({ files, problem: { points: 10 }, tests: [consoleTest] });
  assert.equal(result.passed, true, JSON.stringify(result)); assert.equal(result.score, 10);
});
test('메서드 반환값/배열/예외와 인스턴스 메서드 검사', { skip: !available }, async () => {
  const tests = [{ id: 'm', type: 'method', visibility: 'public', weight: 1, required: true, className: 'Helper', methodName: 'sum', arguments: [3, 5], expected: 8, isStatic: true }];
  const result = await judgeJava({ files, problem: { points: 10 }, tests });
  assert.equal(result.passed, true, JSON.stringify(result));
  const objectFiles = [{ id: 'c', path: 'Counter.java', content: 'public class Counter { public int plus(int x){return x+1;} public static int[] same(int[] a){return a;} public static void fail(){throw new IllegalArgumentException();} }' }];
  const objectTests = [
    { ...tests[0], id: 'instance', className: 'Counter', methodName: 'plus', arguments: [2], expected: 3, isStatic: false },
    { ...tests[0], id: 'array', className: 'Counter', methodName: 'same', arguments: [[1, 2]], expected: [1, 2] },
    { ...tests[0], id: 'exception', className: 'Counter', methodName: 'fail', arguments: [], expected: null, expectedException: 'java.lang.IllegalArgumentException' }
  ];
  const checked = await judgeJava({ files: objectFiles, problem: { points: 10 }, tests: objectTests }); assert.equal(checked.passed, true, JSON.stringify(checked));
});
test('내장 JUnit으로 생성자·객체 상태 검사 및 빈 테스트 실패 처리', { skip: !available }, async () => {
  const path = require('node:path');
  const jar = path.resolve('vendor/junit/junit-platform-console-standalone-1.14.4.jar');
  const toolchains = { junitJar: jar, ...(process.platform === 'win32' ? { sandboxRoot: path.resolve('.runtime-test'), sandboxHelper: require('../scripts/build-sandbox.cjs').buildSandbox() } : {}) };
  const tests = [{ id: 'j', type: 'junit', visibility: 'private', weight: 1, required: true, className: 'CounterTest',
    source: 'import org.junit.jupiter.api.Test; import static org.junit.jupiter.api.Assertions.*; public class CounterTest { @Test void state(){Counter c=new Counter(3);c.add();assertEquals(4,c.get());} }' }];
  const counter = [{ id: 'c', path: 'Counter.java', content: 'public class Counter { private int value; public Counter(int n){value=n;} public void add(){value++;} public int get(){return value;} }' }];
  const result = await judgeJava({ files: counter, problem: { points: 10 }, tests, toolchains }); assert.equal(result.passed, true, JSON.stringify(result));
  const empty = await judgeJava({ files: counter, problem: { points: 10 }, tests: [{ ...tests[0], source: 'public class CounterTest {}' }], toolchains }); assert.equal(empty.passed, false);
});
test('학생 컴파일 오류는 유효한 실패, JDK 실행 실패는 시스템 장애', { skip: !available }, async () => {
  const broken = await judgeJava({ files: [{ ...files[0], content: 'public class Main { broken }' }], problem: { points: 10 }, tests: [consoleTest] });
  assert.equal(broken.infrastructure, false); assert.equal(broken.passed, false); assert.equal(broken.details[0].stage, 'compile');
  const missing = await judgeJava({ files, toolchains: { jdk: '/missing-classtime-jdk' }, problem: { points: 10 }, tests: [consoleTest] });
  assert.equal(missing.infrastructure, true);
});
test('시간 초과와 명시적 실행 취소', { skip: !available }, async () => {
  const infinite = [{ id: 'm', path: 'Main.java', content: 'public class Main { public static void main(String[] a) { while(true) {} } }' }];
  const timed = await runJava({ files: infinite, settings: { timeLimitMs: 200 } }); assert.equal(timed.timedOut, true);
  const controller = new AbortController();
  const promise = runJava({ files: infinite, signal: controller.signal }); setTimeout(() => controller.abort(), 1000);
  assert.equal((await promise).canceled, true);
});
test('출력 비교 정책 및 파일 순서와 무관한 소스 해시', () => {
  assert.equal(compare('x\r\n', 'x\n', 'strict'), true); assert.equal(compare('x \n', 'x\n', 'strict'), false);
  assert.equal(compare('x \n', 'x', 'trim-lines'), true); assert.equal(compare('x \n y', 'x y', 'whitespace'), true);
  assert.equal(sourceHash(files), sourceHash([...files].reverse()));
});

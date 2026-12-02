'use strict';
// R4 with real toolchains inside the Windows AppContainer helper (tests/runtime-judge.test.cjs uses a
// fake runner). Python, .NET SDK and a JDK are copied from this PC into a temporary ClassTime store,
// like tests/run-session.test.cjs; nothing on the PC is modified.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { judge, runProblem } = require('../core/runtime/judge.cjs');

const win = process.platform === 'win32';
let ctx = null, skipReason = win ? null : 'Windows 전용';
before(async () => {
  if (!win) return;
  const { ToolchainManager } = require('../core/toolchain/manager.cjs');
  const helper = require('../scripts/build-sandbox.cjs').buildSandbox();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-r4-store-'));
  const manager = await new ToolchainManager({ root }).init();
  const overview = await manager.overview({ refresh: true });
  const pick = language => overview.languages.find(l => l.language === language).detected.find(item => item.complete);
  const python = pick('python'), jdk = pick('java'), dotnet = pick('csharp');
  if (!python || !jdk || !dotnet) { skipReason = '이 PC에 Python·JDK·.NET SDK가 모두 있어야 합니다.'; return; }
  await manager.importDetected('python', python.root, python.version);
  await manager.importDetected('java', jdk.root, jdk.version);
  const programFiles = path.resolve(process.env.ProgramW6432 || process.env.ProgramFiles || 'C:\\Program Files').toLowerCase();
  const dotnetRoot = dotnet.root.toLowerCase().startsWith(programFiles + path.sep) ? dotnet.root : (await manager.importDetected('csharp', dotnet.root, dotnet.version)).root;
  ctx = { manager, root, sandboxRoot: fs.mkdtempSync(path.join(os.tmpdir(), 'ct-r4-jdk-')),
    toolchains: { sandboxHelper: helper, requireIsolation: true, storeRoot: root, python: manager.resolve('python').root, csharp: dotnetRoot, jdk: manager.resolve('java').root } };
  ctx.toolchains.sandboxRoot = ctx.sandboxRoot;
});
after(async () => {
  if (!ctx) return;
  for (const item of await ctx.manager.store.list()) await ctx.manager.remove(item.id);
  fs.rmSync(ctx.root, { recursive: true, force: true }); fs.rmSync(ctx.sandboxRoot, { recursive: true, force: true });
});
const skipped = t => { const reason = skipReason || (!ctx && '준비 실패'); if (reason) t.skip(reason); return !!reason; };

const base = { id: 'x', visibility: 'public', weight: 1, required: true };
const consoleTest = (id, input, expectedOutput, extra = {}) => ({ ...base, id, type: 'console', input, expectedOutput, ...extra });
const methodTest = (id, className, methodName, args, expected, extra = {}) => ({ ...base, id, type: 'method', className, methodName, arguments: args, expected, isStatic: true, expectedException: '', ...extra });
const grade = (language, files, tests, settings = {}) => judge({ problem: { points: 10 }, tests, files: files.map((f, i) => ({ id: `f${i}`, readOnly: false, ...f })),
  settings: { language, comparison: 'trim-lines', partialCredit: true, timeLimitMs: 5000, memoryMb: 128, ...settings }, toolchains: ctx.toolchains });
const verdicts = result => result.details.map(d => [d.id, d.passed]);

test('실제 Python: 여러 파일 콘솔·한글 입출력, 함수 반환값·예외, 공개·비공개 unittest, 오답·무한 반복', { timeout: 240_000 }, async t => {
  if (skipped(t)) return;
  const files = [
    { path: 'main.py', content: 'from util import greet\nname = input()\nprint(greet(name))\n' },
    { path: 'util.py', content: 'def greet(name):\n    return f"안녕하세요, {name}님"\n\ndef stats(values):\n    return [min(values), max(values), sum(values)]\n\ndef div(a, b):\n    return a // b\n' }
  ];
  const result = await grade('python', files, [
    consoleTest('console', '홍길동\n', '안녕하세요, 홍길동님'),
    consoleTest('wrong', '김철수\n', '안녕, 김철수'),
    methodTest('list', 'util', 'stats', [[3, 1, 2]], [1, 3, 6]),
    methodTest('raise', 'util', 'div', [1, 0], null, { expectedException: 'ZeroDivisionError' }),
    { ...base, id: 'unit-pass', type: 'unittest', source: 'import unittest\nfrom util import stats\nclass T(unittest.TestCase):\n    def test_stats(self):\n        self.assertEqual(stats([5]), [5, 5, 5])\n' },
    { ...base, id: 'unit-fail', type: 'unittest', visibility: 'private', source: 'import unittest\nfrom util import greet\nclass T(unittest.TestCase):\n    def test_greet(self):\n        self.assertEqual(greet("A"), "Hello, A")\n' }
  ]);
  assert.deepEqual(verdicts(result), [['console', true], ['wrong', false], ['list', true], ['raise', true], ['unit-pass', true], ['unit-fail', false]], JSON.stringify(result.details.map(d => ({ id: d.id, stdout: d.stdout, stderr: d.stderr, error: d.error })), null, 1));
  assert.equal(result.infrastructure, false);
  assert.equal(result.runtime.isolated, true);
  assert.equal(result.score, Math.round(10 * 4 / 6 * 100) / 100, '부분 점수');

  const loop = await grade('python', [{ path: 'main.py', content: 'while True:\n    pass\n' }], [consoleTest('loop', '', 'x')], { timeLimitMs: 1500 });
  assert.deepEqual([loop.details[0].passed, loop.details[0].timedOut, loop.infrastructure], [false, true, false], '시간 초과는 학생 책임');

  const broken = await grade('python', [{ path: 'main.py', content: 'print("a"\n' }], [consoleTest('c', '', 'a')]);
  assert.equal(broken.details[0].stage, 'compile');
  assert.match(broken.details[0].stderr, /SyntaxError/);
  assert.equal(broken.infrastructure, false, '문법 오류는 확인 기회를 쓴다');
});

test('실제 C#: 콘솔·한글, 정적·인스턴스 메서드(배열 반환), 예외, Main 없는 메서드 문제, 컴파일 오류', { timeout: 240_000 }, async t => {
  if (skipped(t)) return;
  const program = 'var name = Console.ReadLine();\nConsole.WriteLine($"안녕하세요, {name}님");\n';
  const calc = 'public static class Calc {\n  public static int[] Stats(int[] v) => new[] { v.Min(), v.Max(), v.Sum() };\n  public static int Div(int a, int b) => a / b;\n}\npublic class Counter {\n  private int n;\n  public int Add(int k) { n += k; return n; }\n}\n';
  const result = await grade('csharp', [{ path: 'Program.cs', content: program }, { path: 'Calc.cs', content: calc }], [
    consoleTest('console', '홍길동\n', '안녕하세요, 홍길동님'),
    methodTest('array', 'Calc', 'Stats', [[3, 1, 2]], [1, 3, 6]),
    methodTest('instance', 'Counter', 'Add', [5], 5, { isStatic: false }),
    methodTest('raise', 'Calc', 'Div', [1, 0], null, { expectedException: 'DivideByZeroException' }),
    methodTest('wrong', 'Calc', 'Div', [7, 2], 4)
  ]);
  assert.deepEqual(verdicts(result), [['console', true], ['array', true], ['instance', true], ['raise', true], ['wrong', false]], JSON.stringify(result.details.map(d => ({ id: d.id, stdout: d.stdout, stderr: d.stderr, error: d.error })), null, 1));
  assert.equal(result.infrastructure, false);

  // Library-style problem: only methods, no top-level statements or Main.
  const library = await grade('csharp', [{ path: 'Calc.cs', content: calc }], [methodTest('array', 'Calc', 'Stats', [[2]], [2, 2, 2])]);
  assert.deepEqual(verdicts(library), [['array', true]], JSON.stringify(library.details));

  const broken = await grade('csharp', [{ path: 'Program.cs', content: 'Console.WriteLine(y);\n' }], [consoleTest('c', '', 'a')]);
  assert.deepEqual([broken.details[0].stage, broken.infrastructure], ['compile', false]);
  assert.match(broken.details[0].stderr, /CS0103/);
});

test('실제 runProblem·Java: 일괄 실행과 기존 Java 채점 경로', { timeout: 180_000 }, async t => {
  if (skipped(t)) return;
  const ran = await runProblem({ files: [{ id: 'f', path: 'main.py', content: 'print(int(input()) * 2)\n' }], settings: { language: 'python', timeLimitMs: 5000, memoryMb: 128 }, toolchains: ctx.toolchains, input: '21\n' });
  assert.deepEqual([ran.stage, ran.exitCode, ran.stdout.trim()], ['run', 0, '42']);
  const java = await grade('java', [{ path: 'Main.java', content: 'public class Main { public static void main(String[] a) { System.out.println(new java.util.Scanner(System.in).nextInt() + 1); } }' }],
    [consoleTest('java', '41\n', '42')], { mainClass: 'Main' });
  assert.deepEqual(verdicts(java), [['java', true]], JSON.stringify(java.details));
});

test('실제 Python·C#: 학생 정답 확인 → .classresult → 교사 재채점(비공개 테스트 포함)이 같은 코드로 채점됨', { timeout: 240_000 }, async t => {
  if (skipped(t)) return;
  const { normalizeWorkspace, KIND, SCHEMA_VERSION } = require('../core/workspace.cjs');
  const { newSession, beginAttempt, finishAttempt, sources } = require('../core/learning.cjs');
  const { createSubmission, readSubmission } = require('../core/submission.cjs');
  const { verifySubmission } = require('../core/gradebook.cjs');
  const cases = {
    python: { files: [{ id: 'f', path: 'main.py', readOnly: false, content: 'def twice(x):\n    return x * 2\n\nif __name__ == "__main__":\n    print(twice(int(input())))\n' }],
      tests: [consoleTest('pub', '21\n', '42'), { ...base, id: 'priv', visibility: 'private', type: 'unittest', source: 'import unittest\nfrom main import twice\nclass T(unittest.TestCase):\n    def test_neg(self):\n        self.assertEqual(twice(-3), -6)\n' }] },
    csharp: { files: [{ id: 'f', path: 'Program.cs', readOnly: false, content: 'Console.WriteLine(Calc.Twice(int.Parse(Console.ReadLine()!)));\npublic static class Calc { public static int Twice(int x) => x * 2; }\n' }],
      tests: [consoleTest('pub', '21\n', '42'), methodTest('priv', 'Calc', 'Twice', [-3], -6, { visibility: 'private' })] }
  };
  for (const [language, c] of Object.entries(cases)) {
    const workspace = normalizeWorkspace({ kind: KIND, schemaVersion: SCHEMA_VERSION, id: `w-r4-${language}`, title: 'R4', settings: { language, comparison: 'trim-lines' },
      lessons: [{ id: 'l1', title: 'L', settings: {}, problems: [{ id: 'p1', title: 'P', description: '', type: 'console', points: 10, files: c.files, tests: c.tests }] }] });
    const student = structuredClone(workspace); student.lessons[0].problems[0].tests = c.tests.filter(x => x.visibility === 'public');
    const distribution = { id: 'd1', contentHash: 'c'.repeat(64), metadata: { workspaceId: workspace.id, contentVersion: 1 } };
    const session = newSession({ id: 's1', name: '홍길동', className: '2', number: '7' }, student, distribution), problem = student.lessons[0].problems[0];
    const attempt = beginAttempt(session, problem.id);
    const local = await judge({ problem, tests: problem.tests, files: attempt.files, settings: { language, comparison: 'trim-lines', timeLimitMs: 5000, memoryMb: 128 }, toolchains: ctx.toolchains });
    assert.equal(local.passed, true, JSON.stringify(local.details));
    finishAttempt(session, problem.id, attempt.id, local);
    const imported = await readSubmission((await createSubmission(session)).buffer);
    const verdict = await verifySubmission({ id: 'sub', manifest: { metadata: { distributionId: distribution.id } }, session: imported.session }, workspace, { toolchains: ctx.toolchains });
    assert.equal(verdict.status, 'verified', JSON.stringify(verdict.problems, null, 1));
    assert.equal(verdict.score, 10, `${language}: 비공개 테스트까지 통과`);
    assert.equal(verdict.problems[0].private.details[0].passed, true);
    assert.equal(verdict.runtime.isolated, true);
    void sources;
  }
});

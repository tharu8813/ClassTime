'use strict';
// R3 (docs/RUNTIME_DESIGN.md §3): interactive run sessions — build cache, prompt-before-input,
// CPU limit, idle/output limits, stop, EOF, diagnostics. Real sessions use Java, Python and C#
// copied from this PC into a temporary ClassTime store (like tests/sandboxed-runner.test.cjs).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { PassThrough } = require('node:stream');
const { createRunSessionManager, runtimeDiagnostics } = require('../core/runtime/run-session.cjs');
const { createBuildCache, cleanWork, pickJavaMain } = require('../core/runtime/build-cache.cjs');
const { parseDiagnostics } = require('../core/runtime/diagnostics.cjs');

const win = process.platform === 'win32';
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Collects events per runId and lets a test wait for a condition. */
function recorder() {
  const events = [];
  const waiters = [];
  const emit = event => { events.push(event); for (const w of [...waiters]) if (w.check()) { waiters.splice(waiters.indexOf(w), 1); w.resolve(); } };
  const text = (runId, type) => events.filter(e => e.runId === runId && (!type || e.type === type) && e.data?.text).map(e => e.data.text).join('');
  const until = (check, ms = 30000) => check() ? Promise.resolve() : new Promise((resolve, reject) => {
    const w = { check, resolve: () => { clearTimeout(timer); resolve(); } };
    const timer = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); reject(new Error(`시간 초과: ${JSON.stringify(events.slice(-8))}`)); }, ms);
    waiters.push(w);
  });
  const exit = runId => events.find(e => e.runId === runId && e.type === 'exit');
  return { events, emit, text, until, exit, of: runId => events.filter(e => e.runId === runId) };
}

// ------------------------------------------------------------------------------------------ units
test('진단 파서: javac·csc·Python 메시지 → 파일·줄·열', () => {
  const files = [{ path: 'app/Main.java' }, { path: 'Program.cs' }, { path: 'main.py' }, { path: 'helper.py' }];
  assert.deepEqual(parseDiagnostics('java', 'app/Main.java:3: error: \';\' expected\n        int x = 1\n                 ^\n1 error', files),
    [{ file: 'app/Main.java', line: 3, column: 1, severity: 'error', message: "';' expected" }]);
  assert.deepEqual(parseDiagnostics('csharp', "Program.cs(5,13): error CS0103: The name 'y' does not exist in the current context\nProgram.cs(2,7): warning CS0168: unused", files).map(d => [d.line, d.column, d.severity, d.message.slice(0, 6)]),
    [[5, 13, 'error', 'CS0103'], [2, 7, 'warning', 'CS0168']]);
  assert.deepEqual(parseDiagnostics('python', '  File "main.py", line 2\n    print("x"\n         ^\nSyntaxError: \'(\' was never closed', files),
    [{ file: 'main.py', line: 2, column: 6, severity: 'error', message: "SyntaxError: '(' was never closed" }]);
  const trace = 'Traceback (most recent call last):\n  File "Z:\\main.py", line 3, in <module>\n    helper.go()\n  File "Z:\\helper.py", line 2, in go\n    1/0\nZeroDivisionError: division by zero';
  assert.deepEqual(parseDiagnostics('python', trace, files).map(d => [d.file, d.line, d.message]), [['helper.py', 2, 'ZeroDivisionError: division by zero']]);
  assert.deepEqual(runtimeDiagnostics('java', 'Exception in thread "main" java.lang.ArithmeticException: / by zero\n\tat app.Main.calc(Main.java:7)\n\tat app.Main.main(Main.java:3)', files),
    [{ file: 'app/Main.java', line: 7, column: 1, severity: 'error', message: 'java.lang.ArithmeticException: / by zero' }]);
  assert.equal(cleanWork(['Z:', 'app', 'Main.java:3: error: x'].join('\\') + '\n' + ['Y:', 'jdk', 'Other.java'].join('\\'), 'C:\\w', [{ path: 'app/Main.java' }]),
    'app/Main.java:3: error: x\n' + ['Y:', 'jdk', 'Other.java'].join('\\'));
  assert.equal(pickJavaMain([{ path: 'app/Main.java', content: 'package app;\nclass Main { public static void main(String[] a) {} }' }, { path: 'B.java', content: 'class B {}' }], 'Main'), 'app.Main');
});

/** A fake process: the test writes output and decides when it ends. */
function fakeRunner() {
  const spawned = [];
  return {
    spawned,
    batch: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    spawn: async options => {
      const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
      let finish;
      const result = new Promise(resolve => { finish = resolve; });
      const proc = { options, stdin, stdout, stderr, result, input: '', stopped: false,
        stop() { proc.stopped = true; stdout.end(); stderr.end(); finish({ exitCode: 124, canceled: true }); },
        exit(value) { stdout.end(); stderr.end(); finish(value); } };
      stdin.on('data', chunk => { proc.input += chunk; });
      spawned.push(proc);
      return proc;
    }
  };
}
const fakeCache = ({ ok = true, cached = false, diagnostics = [] } = {}) => ({
  prepare: async () => ({ ok, cached, output: ok ? '' : 'Main.java:1: error: x', diagnostics, work: os.tmpdir(), toolchain: { id: 'fake' }, launch: () => ({ binary: 'x', args: [], roots: [], language: 'java' }) })
});

test('세션 상태: 이벤트 순서·묶음 전송·입력·EOF·다시 시작하면 이전 세션 중지', async () => {
  const rec = recorder(), runner = fakeRunner();
  const manager = createRunSessionManager({ cache: fakeCache(), emit: rec.emit, runner });
  const { runId } = await manager.start({ owner: 'o', problemId: 'p', language: 'java', files: [] });
  await rec.until(() => runner.spawned.length === 1 && rec.of(runId).some(e => e.type === 'started'));
  const proc = runner.spawned[0];
  assert.equal(proc.options.cpuTimeMs, 10_000);
  proc.stdout.write('이름: '); proc.stdout.write(Buffer.from('을', 'utf8').subarray(0, 2)); proc.stdout.write(Buffer.from('을', 'utf8').subarray(2));
  await rec.until(() => rec.text(runId, 'stdout') === '이름: 을');
  assert.equal(rec.of(runId).filter(e => e.type === 'stdout').length, 1, '16ms 안의 출력은 한 번에');
  assert.equal(manager.input(runId, '홍길동\n'), true);
  assert.equal(manager.eof(runId), true);
  await sleep(10);
  assert.equal(proc.input, '홍길동\n');
  assert.equal(manager.input('other-run', 'x'), false, '다른 runId는 무시');
  const second = await manager.start({ owner: 'o', problemId: 'p', language: 'java', files: [], settings: { runCpuSeconds: 3 } });
  assert.equal(proc.stopped, true, '다시 실행하면 이전 세션 중지');
  assert.equal(rec.exit(runId).data.reason, 'stopped');
  await rec.until(() => runner.spawned.length === 2);
  assert.equal(runner.spawned[1].options.cpuTimeMs, 3000);
  runner.spawned[1].exit({ exitCode: 124, cpuLimited: true, cpuMs: 3000 });
  await rec.until(() => rec.exit(second.runId));
  assert.deepEqual(rec.of(second.runId).map(e => e.type), ['build-start', 'diagnostics', 'started', 'exit']);
  assert.deepEqual(rec.of(second.runId).map(e => e.seq), [1, 2, 3, 4]);
  assert.equal(rec.exit(second.runId).data.reason, 'cpu-limit');
  assert.equal(rec.exit(second.runId).data.cpuLimitMs, 3000);
});

test('세션 제한: 빌드 실패, 출력 폭주, 유휴 시간, 입력 파일', async () => {
  const rec = recorder(), runner = fakeRunner();
  const failed = createRunSessionManager({ cache: fakeCache({ ok: false, diagnostics: [{ file: 'Main.java', line: 1 }] }), emit: rec.emit, runner });
  const a = await failed.start({ owner: 'o', problemId: 'p', language: 'java', files: [] });
  await rec.until(() => rec.exit(a.runId));
  assert.equal(rec.exit(a.runId).data.reason, 'build-failed');
  assert.equal(runner.spawned.length, 0, '빌드가 실패하면 실행하지 않음');

  const flood = createRunSessionManager({ cache: fakeCache(), emit: rec.emit, runner, limits: { outputRate: 1000, idleMs: 200 } });
  const b = await flood.start({ owner: 'o', problemId: 'p', language: 'java', files: [] });
  await rec.until(() => runner.spawned.length === 1);
  runner.spawned[0].stdout.write('x'.repeat(2000));
  await rec.until(() => rec.exit(b.runId));
  assert.equal(rec.exit(b.runId).data.reason, 'output-limit');

  const c = await flood.start({ owner: 'o', problemId: 'p', language: 'java', files: [] });
  await rec.until(() => rec.exit(c.runId), 3000);
  assert.equal(rec.exit(c.runId).data.reason, 'idle-timeout');

  const d = await flood.start({ owner: 'o', problemId: 'p', language: 'java', files: [], config: { input: '1 2\n' } });
  await rec.until(() => runner.spawned.length === 3);
  await sleep(10);
  assert.equal(runner.spawned[2].input, '1 2\n');
  assert.equal(runner.spawned[2].stdin.writableEnded, true, '입력 파일은 보낸 뒤 닫음');
  runner.spawned[2].exit({ exitCode: 0 });
  await rec.until(() => rec.exit(d.runId));
});

test('빌드 캐시 크기 확인과 비우기는 실행과 겹치지 않고 다른 데이터에는 영향을 주지 않음', async t => {
  const { registerRunHandlers } = require('../electron/run-ipc.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-cache-settings-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const handlers = new Map();
  const { promise, resolve } = Promise.withResolvers();
  const { cache } = registerRunHandlers({ handle: (id, handler) => handlers.set(id, handler) }, { userData: root, resolve: () => promise });
  const work = cache.locate('student', 'problem').work;
  fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(path.join(work, 'program'), Buffer.alloc(2048));
  const data = path.join(root, 'learning.sqlite');
  fs.writeFileSync(data, 'saved work');

  assert.deepEqual(await handlers.get('run:cache-size')(), { bytes: 2048 });
  const start = handlers.get('run:start')({}, {});
  await assert.rejects(handlers.get('run:cache-clear')(), /실행을 멈춘 뒤/);
  resolve({ language: 'invalid' });
  await assert.rejects(start, /대화형 실행/);

  const clear = handlers.get('run:cache-clear')();
  await assert.rejects(handlers.get('run:start')({}, {}), /캐시를 비운 뒤/);
  assert.deepEqual(await clear, { bytes: 0 });
  assert.deepEqual(await handlers.get('run:cache-size')(), { bytes: 0 });
  assert.equal(fs.readFileSync(data, 'utf8'), 'saved work');
});

// --------------------------------------------------------------------------------- real toolchains
let ctx = null, skipReason = win ? null : 'Windows 전용';
before(async () => {
  if (!win) return;
  const { ToolchainManager } = require('../core/toolchain/manager.cjs');
  const helper = require('../scripts/build-sandbox.cjs').buildSandbox();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-r3-store-'));
  const manager = await new ToolchainManager({ root }).init();
  const overview = await manager.overview({ refresh: true });
  const pick = language => overview.languages.find(l => l.language === language).detected.find(item => item.complete);
  const python = pick('python'), jdk = pick('java'), dotnet = pick('csharp');
  if (!python || !jdk || !dotnet) { skipReason = '이 PC에 Python·JDK·.NET SDK가 모두 있어야 합니다.'; return; }
  await manager.importDetected('python', python.root, python.version);
  await manager.importDetected('java', jdk.root, jdk.version);
  const programFiles = path.resolve(process.env.ProgramW6432 || process.env.ProgramFiles || 'C:\\Program Files').toLowerCase();
  const dotnetRoot = dotnet.root.toLowerCase().startsWith(programFiles + path.sep) ? dotnet.root : (await manager.importDetected('csharp', dotnet.root, dotnet.version)).root;
  const cacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-r3-builds-'));
  ctx = { manager, root, cacheRoot, sandboxRoot: fs.mkdtempSync(path.join(os.tmpdir(), 'ct-r3-jdk-')),
    toolchains: { sandboxHelper: helper, requireIsolation: true, storeRoot: root, python: manager.resolve('python').root, csharp: dotnetRoot, jdk: manager.resolve('java').root } };
  ctx.toolchains.sandboxRoot = ctx.sandboxRoot;
});
after(async () => {
  if (!ctx) return;
  for (const item of await ctx.manager.store.list()) await ctx.manager.remove(item.id);
  for (const dir of [ctx.root, ctx.cacheRoot, ctx.sandboxRoot]) fs.rmSync(dir, { recursive: true, force: true });
});
const skip = () => skipReason || (!ctx && '준비 실패');
function session() {
  const rec = recorder();
  const manager = createRunSessionManager({ cache: createBuildCache({ root: ctx.cacheRoot }), emit: rec.emit, getToolchains: () => ctx.toolchains });
  return { rec, manager };
}

const PROGRAMS = {
  java: [{ path: 'app/Main.java', content: 'package app;\nimport java.util.Scanner;\npublic class Main {\n  public static void main(String[] args) {\n    Scanner in = new Scanner(System.in);\n    System.out.print("이름을 입력하세요: ");\n    String name = in.nextLine();\n    System.out.print("나이: ");\n    int age = in.nextInt();\n    System.out.println("안녕하세요, " + name + " (" + (age + 1) + ")");\n  }\n}\n' }],
  python: [{ path: 'main.py', content: 'import helper\nname = input("이름을 입력하세요: ")\nage = int(input("나이: "))\nprint(helper.greet(name, age))\n' }, { path: 'helper.py', content: 'def greet(name, age):\n    return f"안녕하세요, {name} ({age + 1})"\n' }],
  csharp: [{ path: 'Program.cs', content: 'Console.Write("이름을 입력하세요: ");\nvar name = Console.ReadLine();\nConsole.Write("나이: ");\nvar age = int.Parse(Console.ReadLine()!);\nConsole.WriteLine($"안녕하세요, {name} ({age + 1})");\n' }]
};
const LOOPS = { java: [{ path: 'Main.java', content: 'public class Main { public static void main(String[] a) { long x = 0; while (true) x++; } }' }],
  python: [{ path: 'main.py', content: 'while True:\n    pass\n' }], csharp: [{ path: 'Program.cs', content: 'long x = 0; while (true) x++;' }] };
const BROKEN = { java: [{ path: 'Main.java', content: 'public class Main {\n  public static void main(String[] a) {\n    int x = 1\n  }\n}' }],
  python: [{ path: 'main.py', content: 'print("a")\nprint("b"\n' }], csharp: [{ path: 'Program.cs', content: 'Console.WriteLine("a");\nConsole.WriteLine(y);\n' }] };

for (const language of ['java', 'python', 'csharp']) {
  test(`실제 ${language}: 프롬프트가 입력 전에 보이고 입력에 바로 응답, 다시 실행하면 빌드 생략`, { timeout: 180_000 }, async t => {
    if (skip()) { t.skip(skip()); return; }
    const { rec, manager } = session();
    const request = { owner: 'student-1', problemId: `prompt-${language}`, language, files: PROGRAMS[language], settings: { javaVersion: 17 } };
    const first = await manager.start(request);
    // The heart of R3: the prompt arrives while the program is blocked waiting for input.
    await rec.until(() => rec.text(first.runId, 'stdout').includes('이름을 입력하세요: '), 90_000);
    assert.equal(rec.exit(first.runId), undefined, '입력을 기다리는 중');
    manager.input(first.runId, '홍길동\n');
    await rec.until(() => rec.text(first.runId, 'stdout').includes('나이: '));
    manager.input(first.runId, '17\n');
    await rec.until(() => rec.exit(first.runId));
    assert.equal(rec.exit(first.runId).data.reason, 'normal', rec.text(first.runId, 'stderr'));
    assert.match(rec.text(first.runId, 'stdout'), /안녕하세요, 홍길동 \(18\)/);
    assert.equal(rec.of(first.runId).find(e => e.type === 'started').data.cached, false);

    const again = await manager.start(request);
    await rec.until(() => rec.of(again.runId).some(e => e.type === 'started'), 60_000);
    assert.equal(rec.of(again.runId).find(e => e.type === 'started').data.cached, true, '같은 코드는 컴파일을 건너뜀');
    await rec.until(() => rec.text(again.runId, 'stdout').includes('이름을 입력하세요: '));
    manager.eof(again.runId);
    await rec.until(() => rec.exit(again.runId));
    assert.notEqual(rec.exit(again.runId).data.exitCode, 0, 'EOF를 받으면 입력이 끝남(학생 코드에서 예외)');
  });

  test(`실제 ${language}: 무한 루프는 CPU 제한으로 종료, 입력 대기는 CPU를 쓰지 않음, 컴파일 오류는 진단으로`, { timeout: 180_000 }, async t => {
    if (skip()) { t.skip(skip()); return; }
    const { rec, manager } = session();
    // The limit comes from the problem's settings (teacher), not from the renderer.
    const loop = await manager.start({ owner: 'student-1', problemId: `loop-${language}`, language, files: LOOPS[language], settings: { runCpuSeconds: 2 }, config: {} });
    await rec.until(() => rec.exit(loop.runId), 90_000);
    assert.equal(rec.exit(loop.runId).data.reason, 'cpu-limit', JSON.stringify(rec.exit(loop.runId).data));
    assert.equal(rec.exit(loop.runId).data.cpuLimitMs, 2000);

    const waiting = await manager.start({ owner: 'student-1', problemId: `prompt-${language}`, language, files: PROGRAMS[language], config: { cpuTimeMs: 2000 } });
    await rec.until(() => rec.text(waiting.runId, 'stdout').includes('이름을 입력하세요: '), 90_000);
    await sleep(4000); // longer than the CPU limit, but waiting for input uses no CPU
    assert.equal(rec.exit(waiting.runId), undefined, '입력을 기다리는 동안은 종료되지 않음');
    assert.equal(manager.stop(waiting.runId), true);
    await rec.until(() => rec.exit(waiting.runId));
    assert.equal(rec.exit(waiting.runId).data.reason, 'stopped');

    const broken = await manager.start({ owner: 'student-1', problemId: `broken-${language}`, language, files: BROKEN[language] });
    await rec.until(() => rec.exit(broken.runId), 90_000);
    assert.equal(rec.exit(broken.runId).data.reason, 'build-failed');
    const items = rec.of(broken.runId).find(e => e.type === 'diagnostics').data.items;
    assert.ok(items.some(d => d.file === BROKEN[language][0].path && d.line === (language === 'csharp' ? 2 : 3) - (language === 'python' ? 1 : 0) && d.severity === 'error'), JSON.stringify(items) + rec.text(broken.runId, 'build-output'));
  });
}

test('실제 C#: 첨부 DLL이 컴파일 참조와 실행 시 어셈블리 로딩에 사용됨', { timeout: 120_000 }, async t => {
  if (skip()) { t.skip(skip()); return; }
  const toolchain = require('../core/sandboxed-runner.cjs').csharpToolchain(ctx.toolchains.csharp);
  const sourceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-csharp-library-'));
  t.after(() => fs.rmSync(sourceDir, { recursive: true, force: true }));
  const source = path.join(sourceDir, 'Helper.cs'), assembly = path.join(sourceDir, 'Helper.dll');
  const response = path.join(sourceDir, 'Helper.rsp');
  fs.writeFileSync(source, 'namespace ExternalThing { public static class Greeter { public static string Value => "library-ok"; } }');
  fs.writeFileSync(response, [
    ...toolchain.references.map(name => `-r:"${path.join(toolchain.refDir, name)}"`),
    `-target:library`, `-out:"${assembly}"`, `"${source}"`
  ].join('\n'));
  execFileSync(toolchain.dotnet, [toolchain.csc, '-noconfig', '-nostdlib+', '-nologo', `@${response}`],
    { cwd: sourceDir, windowsHide: true });
  const bytes = fs.readFileSync(assembly);
  const { rec, manager } = session();
  const run = await manager.start({ owner: 'student-1', problemId: 'external-csharp-dll', language: 'csharp',
    files: [{ path: 'Program.cs', content: 'using ExternalThing; Console.WriteLine(Greeter.Value);' }],
    libraries: [{ id: 'helper', name: 'Helper.dll', data: bytes.toString('base64'),
      sha256: createHash('sha256').update(bytes).digest('hex') }] });
  await rec.until(() => rec.exit(run.runId), 90_000);
  assert.equal(rec.exit(run.runId).data.reason, 'normal', rec.text(run.runId, 'stderr'));
  assert.match(rec.text(run.runId, 'stdout'), /library-ok/);
});

test('실제 java: 처리되지 않은 예외는 학생 파일의 줄로 표시되고 런처 프레임은 숨김', { timeout: 120_000 }, async t => {
    if (skip()) { t.skip(skip()); return; }
  const { rec, manager } = session();
  const files = [{ path: 'Main.java', content: 'public class Main {\n  static int div(int a, int b) { return a / b; }\n  public static void main(String[] args) {\n    System.out.println(div(1, 0));\n  }\n}\n' }];
  const run = await manager.start({ owner: 'student-1', problemId: 'exception', language: 'java', files });
  await rec.until(() => rec.exit(run.runId), 90_000);
  const stderr = rec.text(run.runId, 'stderr');
  assert.match(stderr, /Exception in thread "main" java.lang.ArithmeticException: \/ by zero/);
  assert.doesNotMatch(stderr, /classtime\.internal|reflect/);
  assert.deepEqual(rec.exit(run.runId).data.diagnostics.map(d => [d.file, d.line]), [['Main.java', 2]]);
});


test('external Framework build keeps stdin open until input and shares session limits', async () => {
  const rec = recorder(), runner = fakeRunner();
  let cleaned = false;
  const manager = createRunSessionManager({ cache: { prepare() { throw new Error('wrong compiler'); } }, emit: rec.emit, runner });
  const { runId } = await manager.start({ owner: 'o', problemId: 'p', language: 'csharp', files: [], settings: { runCpuSeconds: 3 },
    externalRun: async ({ launch }) => { try { await launch({ ok: true, work: os.tmpdir(), launch: () => ({ binary: 'program.exe', args: [], language: 'native', isolation: 'lowintegrity', consoleCodePage: 65001 }) }); } finally { cleaned = true; } } });
  await rec.until(() => rec.of(runId).some(e => e.type === 'started'));
  const proc = runner.spawned[0];
  await sleep(50);
  assert.equal(proc.stdin.writableEnded, false);
  assert.equal(cleaned, false);
  assert.equal(proc.options.consoleCodePage, 65001);
  assert.equal(proc.options.isolation, 'lowintegrity');
  assert.equal(proc.options.cpuTimeMs, 3000);
  assert.equal(manager.input(runId, '2\n'), true);
  assert.equal(proc.input, '2\n');
  proc.stdout.write('Even\n'); proc.exit({ exitCode: 0 });
  await rec.until(() => rec.exit(runId)); await manager.stopAll();
  assert.equal(rec.text(runId, 'stdout'), 'Even\n');
  assert.equal(cleaned, true);
});


test('runtime diagnostics do not jump to unrelated Java classes or ambiguous C# basenames', () => {
  const files = [{ path: 'other/Main.java' }, { path: 'app/Main.java' }, { path: 'Thread.java' }];
  const trace = 'Exception in thread "main" java.lang.IllegalStateException\n\tat java.base/java.lang.Thread.run(Thread.java:1)\n\tat app.Main.run(Main.java:7)';
  assert.deepEqual(runtimeDiagnostics('java', trace, files).map(d => [d.file, d.line]), [['app/Main.java', 7]]);
  const cs = 'Unhandled exception. System.Exception\n   at Program.Main() in Z:\\SUB\\PROGRAM.CS:line 10';
  assert.deepEqual(runtimeDiagnostics('csharp', cs, [{ path: 'Program.cs' }, { path: 'sub/Program.cs' }]).map(d => [d.file, d.line]), [['sub/Program.cs', 10]]);
  assert.equal(runtimeDiagnostics('csharp', '   at Helper.Run() in Helper.cs:line 1', [{ path: 'a/Helper.cs' }, { path: 'b/Helper.cs' }]).length, 0);
});

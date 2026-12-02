'use strict';
// R2: Python / C# / store-JDK execution inside the Windows AppContainer sandbox, plus the
// interactive (streaming) mode used by run sessions. Windows only; toolchains are copied
// from this PC into a temporary ClassTime store so real installations are never modified.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), http = require('node:http');

const win = process.platform === 'win32';
let ctx = null, skipReason = win ? null : 'Windows 전용';

before(async () => {
  if (!win) return;
  const { ToolchainManager } = require('../core/toolchain/manager.cjs');
  const helper = require('../scripts/build-sandbox.cjs').buildSandbox();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-r2-store-'));
  const manager = await new ToolchainManager({ root }).init();
  const overview = await manager.overview({ refresh: true });
  const pick = language => overview.languages.find(l => l.language === language).detected.find(item => item.complete);
  const python = pick('python'), jdk = pick('java'), dotnet = pick('csharp');
  if (!python || !jdk || !dotnet) { skipReason = '이 PC에 Python·JDK·.NET SDK가 모두 있어야 합니다.'; return; }
  await manager.importDetected('python', python.root, python.version);
  await manager.importDetected('java', jdk.root, jdk.version);
  // Program Files is already AppContainer-readable; anything else is copied into the store.
  const programFiles = path.resolve(process.env.ProgramW6432 || process.env.ProgramFiles || 'C:\\Program Files').toLowerCase();
  const dotnetRoot = dotnet.root.toLowerCase().startsWith(programFiles + path.sep) ? dotnet.root : (await manager.importDetected('csharp', dotnet.root, dotnet.version)).root;
  ctx = { manager, root, helper, cache: fs.mkdtempSync(path.join(os.tmpdir(), 'ct-r2-cache-')),
    toolchains: { sandboxHelper: helper, requireIsolation: true, storeRoot: root, python: manager.resolve('python').root, csharp: dotnetRoot, jdk: manager.resolve('java').root } };
  ctx.toolchains.sandboxRoot = ctx.cache;
});
after(async () => {
  if (!ctx) return;
  for (const item of await ctx.manager.store.list()) await ctx.manager.remove(item.id);
  fs.rmSync(ctx.root, { recursive: true, force: true }); fs.rmSync(ctx.cache, { recursive: true, force: true });
});
const skip = () => skipReason || (!ctx && '준비 실패');

async function probe(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-secret-')), secret = path.join(dir, 'outside.txt');
  fs.writeFileSync(secret, 'private');
  const server = http.createServer((_q, s) => s.end('net')); await new Promise(r => server.listen(0, '127.0.0.1', r));
  const prior = process.env.CLASSTIME_TEST_SECRET; process.env.CLASSTIME_TEST_SECRET = 'never pass this';
  t.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true });
    if (prior === undefined) delete process.env.CLASSTIME_TEST_SECRET; else process.env.CLASSTIME_TEST_SECRET = prior; });
  return { secret, port: server.address().port };
}
const EXPECTED = '안녕 세계\nread denied\nwrite denied\nnetwork denied\nsecret=\nworking file\n';

test('Python은 격리 실행되어 외부 파일·네트워크·환경 비밀에 접근하지 못한다', { skip: !win }, async t => {
  if (skip()) return t.skip(skip());
  const { executeCode } = require('../core/multi-runner.cjs');
  const { secret, port } = await probe(t);
  const code = `import os, socket
print("안녕", input())
try: open(${JSON.stringify(secret)}).read(); print("READ ALLOWED")
except Exception: print("read denied")
try: open(${JSON.stringify(secret)}, "w").write("x"); print("WRITE ALLOWED")
except Exception: print("write denied")
try: socket.create_connection(("127.0.0.1", ${port}), timeout=1.5); print("NETWORK ALLOWED")
except Exception: print("network denied")
print("secret=" + (os.environ.get("CLASSTIME_TEST_SECRET") or ""))
open("w.txt", "w", encoding="utf-8").write("working file"); print(open("w.txt", encoding="utf-8").read())`;
  const result = await executeCode({ language: 'python', code, input: '세계\n', toolchains: ctx.toolchains });
  assert.equal(result.isolated, true, JSON.stringify(result)); assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.replace(/\r/g, ''), EXPECTED);
  assert.equal(fs.readFileSync(secret, 'utf8'), 'private');
});

test('C#은 Roslyn으로 격리 컴파일·실행되고 기본 using과 한글 입출력이 동작한다', { skip: !win }, async t => {
  if (skip()) return t.skip(skip());
  const { executeCode } = require('../core/multi-runner.cjs');
  const { secret, port } = await probe(t);
  const code = `using System.Net.Sockets;
Console.WriteLine("안녕 " + Console.ReadLine());
try { File.ReadAllText(${JSON.stringify(secret)}); Console.WriteLine("READ ALLOWED"); } catch { Console.WriteLine("read denied"); }
try { File.WriteAllText(${JSON.stringify(secret)}, "x"); Console.WriteLine("WRITE ALLOWED"); } catch { Console.WriteLine("write denied"); }
try { using var c = new TcpClient(); if (!c.ConnectAsync("127.0.0.1", ${port}).Wait(1500)) throw new Exception(); Console.WriteLine("NETWORK ALLOWED"); } catch { Console.WriteLine("network denied"); }
Console.WriteLine("secret=" + Environment.GetEnvironmentVariable("CLASSTIME_TEST_SECRET"));
File.WriteAllText("w.txt", "working file"); Console.WriteLine(new List<string> { File.ReadAllText("w.txt") }.First());`;
  const result = await executeCode({ language: 'csharp', code, input: '세계\n', toolchains: ctx.toolchains });
  assert.equal(result.isolated, true, JSON.stringify(result)); assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assert.equal(result.stdout.replace(/\r/g, ''), EXPECTED);
  const broken = await executeCode({ language: 'csharp', code: 'Console.WriteLine("x")', toolchains: ctx.toolchains });
  assert.equal(broken.stage, 'compile');
  assert.match(broken.stdout, /^Program\.cs\(1,23\): error CS1002/m, '임시 드라이브 경로를 숨기고 파일명만 보여 준다');
});

test('Python·C# 채점과 시간 초과는 기존 채점 형식을 유지한다', { skip: !win }, async t => {
  if (skip()) return t.skip(skip());
  const { gradeCode, executeCode } = require('../core/multi-runner.cjs');
  const tests = [{ input: '1 2', expectedOutput: '3' }, { input: '5 5', expectedOutput: '11' }];
  const py = await gradeCode({ language: 'python', code: 'a, b = map(int, input().split())\nprint(a + b)', tests, toolchains: ctx.toolchains });
  assert.deepEqual(py.details.map(d => d.passed), [true, false]);
  const cs = await gradeCode({ language: 'csharp', code: 'var p = Console.ReadLine()!.Split(); Console.WriteLine(int.Parse(p[0]) + int.Parse(p[1]));', tests, toolchains: ctx.toolchains });
  assert.deepEqual(cs.details.map(d => d.passed), [true, false]);
  const loop = await executeCode({ language: 'python', code: 'while True: pass', toolchains: ctx.toolchains });
  assert.equal(loop.timedOut, true);
});

test('저장소의 JDK는 복사하지 않고 그대로 격리 실행한다', { skip: !win }, async t => {
  if (skip()) return t.skip(skip());
  const { runJava } = require('../core/java-engine.cjs');
  const result = await runJava({ files: [{ id: 'm', path: 'Main.java', content: 'public class Main { public static void main(String[] a) { System.out.println("store jdk"); } }' }], toolchains: ctx.toolchains });
  assert.equal(result.exitCode, 0, JSON.stringify(result)); assert.equal(result.stdout.trim(), 'store jdk'); assert.equal(result.runtime.isolated, true);
  assert.deepEqual(fs.readdirSync(ctx.cache), [], 'JDK 캐시 복사본을 만들지 않는다');
});

async function interactive(t, code, options = {}) {
  const { spawnInSandbox } = require('../core/windows-sandbox.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-interactive-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'main.py'), code);
  const session = await spawnInSandbox({ binary: path.join(ctx.toolchains.python, 'python.exe'), args: ['-E', '-s', '-B', '-u', '-X', 'utf8', path.join(dir, 'main.py')],
    cwd: dir, roots: [ctx.toolchains.python], language: 'python', helper: ctx.helper, ...options });
  let output = '', errors = '';
  session.stdout.setEncoding('utf8'); session.stdout.on('data', chunk => { output += chunk; });
  session.stderr.setEncoding('utf8'); session.stderr.on('data', chunk => { errors += chunk; });
  const waitFor = async (text, ms = 10_000) => {
    const end = Date.now() + ms;
    while (!output.includes(text)) { if (Date.now() > end) throw new Error(`출력 대기 시간 초과: ${JSON.stringify({ stdout: output, stderr: errors })}`); await new Promise(r => setTimeout(r, 20)); }
  };
  return { session, waitFor, output: () => output, errors: () => errors };
}

test('대화형 격리 실행: 입력 전에 프롬프트가 보이고, 입력 대기는 CPU 시간을 쓰지 않는다', { skip: !win }, async t => {
  if (skip()) return t.skip(skip());
  const { session, waitFor, output, errors } = await interactive(t, 'import sys\nname = input("이름: ")\nprint("안녕", name)\nage = input("나이: ")\nprint("내년", int(age) + 1)\nprint("stderr marker", file=sys.stderr)\n', { cpuTimeMs: 1000 });
  await waitFor('이름: ');
  assert.equal(output().includes('안녕'), false, '입력하기 전에는 다음 줄이 나오지 않는다');
  await new Promise(r => setTimeout(r, 1500)); // waiting longer than the CPU budget must be fine
  session.stdin.write('민수\n');
  await waitFor('나이: ');
  session.stdin.write('16\n');
  const result = await session.result;
  assert.equal(result.exitCode, 0, JSON.stringify(result)); assert.equal(result.cpuLimited, false); assert.equal(result.isolated, true);
  assert.equal(output().replace(/\r/g, ''), '이름: 안녕 민수\n나이: 내년 17\n');
  // Some CPython versions cannot resolve a sandbox DOS-device alias at startup.
  // Keep that warning visible on stderr; do not mix it with stdout or hide other errors.
  assert.match(errors().replace(/\r/g, ''), /^(?:Failed to find real location of [D-Z]:\\python\.exe\n)?stderr marker\n$/i);
});

test('대화형 격리 실행: CPU 한도와 중지를 구분해 보고한다', { skip: !win }, async t => {
  if (skip()) return t.skip(skip());
  const busy = await interactive(t, 'while True: pass\n', { cpuTimeMs: 800 });
  const limited = await busy.session.result;
  assert.equal(limited.cpuLimited, true, JSON.stringify(limited)); assert.ok(limited.cpuMs >= 800);
  const waiting = await interactive(t, 'print("ready")\ninput()\n', { cpuTimeMs: 10_000 });
  await waiting.waitFor('ready');
  waiting.session.stop();
  const stopped = await waiting.session.result;
  assert.equal(stopped.canceled, true, JSON.stringify(stopped)); assert.equal(stopped.cpuLimited, false);
});

test('도우미는 툴체인·작업 폴더 밖의 실행 파일과 알 수 없는 언어를 거부한다', { skip: !win }, async t => {
  if (skip()) return t.skip(skip());
  const { runInSandbox } = require('../core/windows-sandbox.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-reject-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cmd = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
  const result = await runInSandbox({ binary: cmd, args: ['/c', 'echo hi'], cwd: dir, roots: [ctx.toolchains.python], language: 'python', helper: ctx.helper, limit: 3000 });
  assert.match(result.error, /Invalid sandbox paths/);
  await assert.rejects(runInSandbox({ binary: cmd, args: [], cwd: dir, roots: [], language: 'ruby', helper: ctx.helper, limit: 3000 }), /언어/);
});

test('격리가 필요한데 Python·.NET 실행 환경이 없으면 설치 위치를 안내한다', async () => {
  const { executeCode } = require('../core/multi-runner.cjs');
  await assert.rejects(executeCode({ language: 'python', code: 'print(1)', toolchains: { requireIsolation: true, sandboxHelper: 'x' } }), /앱 설정 › 실행 환경/);
  await assert.rejects(executeCode({ language: 'csharp', code: '', toolchains: { requireIsolation: true, sandboxHelper: 'x', csharp: path.join(os.tmpdir(), 'missing-dotnet') } }), /앱 설정 › 실행 환경/);
});


test('컴파일 진단은 원래 C: 경로와 임시 드라이브 경로를 숨기고 오류 내용은 유지한다', () => {
  const { cleanPaths } = require('../core/sandboxed-runner.cjs');
  const paths = [
    'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\ct-csharp-test\\Program.cs',
    'Z:\\Program.cs',
    'c:/Users/한글 경로/Program.cs'
  ];
  for (const source of paths) {
    const message = ' error CS1002: ; expected';
    assert.equal(cleanPaths(source + '(1,23):' + message), 'Program.cs(1,23):' + message);
  }
  const other = 'error: C:\\data\\Program.cs is missing';
  assert.equal(cleanPaths(other), other);
  assert.equal(cleanPaths('Program.cs(1,23): error CS1002: ; expected'), 'Program.cs(1,23): error CS1002: ; expected');
});

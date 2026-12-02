'use strict';
// R5 (docs/RUNTIME_DESIGN.md §1, §6): C/C++ with GCC (MinGW-w64) — toolchain inspection, isolated build
// and run, interactive sessions (prompt before input), grading and the legacy v0.2 path.
// Real tests need a GCC root: one found on this PC, or CLASSTIME_TEST_GCC (e.g. a toolchain installed
// by ClassTime's own installer into a test store). Without one they are skipped.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { inspect, requiredFiles, toolchainEnv } = require('../core/toolchain/layout.cjs');
const { createCatalog } = require('../core/toolchain/catalog.cjs');
const { importFilter } = require('../core/toolchain/installer.cjs');
const { gccDiagnostics } = require('../core/runtime/diagnostics.cjs');

const win = process.platform === 'win32';
const temp = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const touch = (root, rel, text = '') => { const file = path.join(root, ...rel.split('/')); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

// ------------------------------------------------------------------------------------------ units
test('GCC 폴더 검사: 실행하지 않고 도구·버전 확인, 카탈로그 항목, 가져오기 제외 목록', () => {
  const root = temp('ct-gcc-fake-');
  try {
    for (const tool of ['gcc', 'g++', 'as', 'ld']) touch(root, `bin/${tool}.exe`);
    touch(root, 'lib/gcc/x86_64-w64-mingw32/16.2.0/include/stddef.h');
    touch(root, 'lib/gcc/x86_64-w64-mingw32/9.1.0/README');
    const [item] = inspect('c', root, 'win32');
    assert.deepEqual([item.complete, item.version, item.features.is64, item.features.cxx], [true, '16.2.0', true, true]);
    fs.rmSync(path.join(root, 'bin', 'g++.exe'));
    assert.deepEqual(inspect('c', root, 'win32')[0].missing, ['bin/g++']);
    assert.deepEqual(requiredFiles('c', item, 'win32'), [path.join('bin', 'gcc.exe'), path.join('bin', 'g++.exe')]);
    assert.equal(toolchainEnv('c', root, root, 'win32').PATH.split(';')[0], path.join(root, 'bin'), 'GCC는 bin이 PATH에 있어야 cc1·as·ld를 찾음');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
  const catalog = createCatalog();
  const entry = catalog.forLanguage('c')[0];
  assert.equal(entry.url.startsWith('https://github.com/brechtsanders/winlibs_mingw/'), true);
  assert.equal(entry.hash.value.length, 64);
  assert.equal(catalog.recommend('c', { detected: [] }).entry?.id ?? catalog.recommend('c', { detected: [] }).id, entry.id);
  const include = importFilter('c', {});
  assert.deepEqual(['bin/gcc.exe', 'share/doc/gcc/x.html', 'share/man/man1/gcc.1', 'lib/libstdc++.a', 'share/gcc-16/python'].map(rel => include(rel.split('/').join(path.sep))), [true, false, false, true, true]);
  assert.deepEqual(gccDiagnostics("src/util.c: In function 'f':\nsrc/util.c:4:12: error: 'y' undeclared (first use in this function)\nmain.cpp:7: fatal error: nope.h: No such file or directory", [{ path: 'src/util.c' }, { path: 'main.cpp' }]),
    [{ file: 'src/util.c', line: 4, column: 12, severity: 'error', message: "'y' undeclared (first use in this function)" }, { file: 'main.cpp', line: 7, column: 1, severity: 'error', message: 'nope.h: No such file or directory' }]);
});

// --------------------------------------------------------------------------------- real GCC
let ctx = null, skipReason = win ? null : 'Windows 전용';
before(() => {
  if (!win) return;
  let gcc = process.env.CLASSTIME_TEST_GCC;
  if (!gcc) gcc = require('../core/toolchain/detector.cjs').createDetector().detect('c').find(item => item.complete)?.root;
  if (!gcc || !inspect('c', gcc)[0].complete) { skipReason = '이 PC에 GCC가 없습니다(CLASSTIME_TEST_GCC로 지정 가능).'; return; }
  const helper = require('../scripts/build-sandbox.cjs').buildSandbox();
  // ClassTime's store grants AppContainer read access once at install; a GCC elsewhere is granted per run.
  const storeRoot = path.resolve(gcc, '..', '..');
  ctx = { gcc, cacheRoot: temp('ct-r5-builds-'), toolchains: { sandboxHelper: helper, requireIsolation: true, storeRoot, c: gcc } };
});
after(() => { if (ctx) fs.rmSync(ctx.cacheRoot, { recursive: true, force: true }); });
const skipped = t => { const reason = skipReason || (!ctx && '준비 실패'); if (reason) t.skip(reason); return !!reason; };

function recorder() {
  const events = [], waiters = [];
  const emit = event => { events.push(event); for (const w of [...waiters]) if (w.check()) { waiters.splice(waiters.indexOf(w), 1); w.resolve(); } };
  const text = (runId, type) => events.filter(e => e.runId === runId && (!type || e.type === type) && e.data?.text).map(e => e.data.text).join('');
  const until = (check, ms = 60000) => check() ? Promise.resolve() : new Promise((resolve, reject) => {
    const w = { check, resolve: () => { clearTimeout(timer); resolve(); } };
    const timer = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); reject(new Error(`시간 초과: ${JSON.stringify(events.slice(-6))}`)); }, ms);
    waiters.push(w);
  });
  return { events, emit, text, until, exit: runId => events.find(e => e.runId === runId && e.type === 'exit'), of: runId => events.filter(e => e.runId === runId) };
}
function session() {
  const { createRunSessionManager } = require('../core/runtime/run-session.cjs');
  const { createBuildCache } = require('../core/runtime/build-cache.cjs');
  const rec = recorder();
  return { rec, manager: createRunSessionManager({ cache: createBuildCache({ root: ctx.cacheRoot }), emit: rec.emit, getToolchains: () => ctx.toolchains }) };
}

const PROMPT = {
  c: [{ path: 'main.c', content: '#include <stdio.h>\n#include "greet.h"\n\nint main(void) {\n    char name[64];\n    int age;\n    printf("이름을 입력하세요: ");\n    scanf("%63s", name);\n    printf("나이: ");\n    scanf("%d", &age);\n    greet(name, age);\n    return 0;\n}\n' },
    { path: 'greet.h', content: 'void greet(const char *name, int age);\n' },
    { path: 'greet.c', content: '#include <stdio.h>\n#include "greet.h"\nvoid greet(const char *name, int age) { printf("안녕하세요, %s님 (%d)\\n", name, age + 1); }\n' }],
  cpp: [{ path: 'main.cpp', content: '#include <iostream>\n#include <string>\n#include <vector>\nint main() {\n    std::string name; int age;\n    std::cout << "이름을 입력하세요: ";\n    std::cin >> name;\n    std::cout << "나이: ";\n    std::cin >> age;\n    std::vector<int> v{age, 1};\n    std::cout << "안녕하세요, " << name << "님 (" << v[0] + v[1] << ")" << std::endl;\n}\n' }]
};

for (const language of ['c', 'cpp']) {
  test(`실제 ${language}: 프롬프트가 입력 전에 보이고 바로 응답, 다시 실행하면 빌드 생략, 무한 반복은 CPU 제한, 컴파일 오류 진단`, { timeout: 240_000 }, async t => {
    if (skipped(t)) return;
    const { rec, manager } = session();
    const request = { owner: 's', problemId: `prompt-${language}`, language, files: PROMPT[language] };
    const run = await manager.start(request);
    await rec.until(() => rec.text(run.runId, 'stdout').includes('이름을 입력하세요: '), 120_000);
    assert.equal(rec.exit(run.runId), undefined, '입력을 기다리는 중');
    manager.input(run.runId, '홍길동\n');
    await rec.until(() => rec.text(run.runId, 'stdout').includes('나이: '));
    manager.input(run.runId, '17\n');
    await rec.until(() => rec.exit(run.runId));
    assert.equal(rec.exit(run.runId).data.reason, 'normal', rec.text(run.runId, 'stderr') + rec.text(run.runId, 'build-output'));
    assert.match(rec.text(run.runId, 'stdout'), /안녕하세요, 홍길동님 \(18\)/);

    const again = await manager.start(request);
    await rec.until(() => rec.of(again.runId).some(e => e.type === 'started'));
    assert.equal(rec.of(again.runId).find(e => e.type === 'started').data.cached, true);
    manager.stop(again.runId);
    await rec.until(() => rec.exit(again.runId));

    const loop = await manager.start({ owner: 's', problemId: `loop-${language}`, language, files: [{ path: language === 'c' ? 'main.c' : 'main.cpp', content: 'int main(void) { volatile long x = 0; for (;;) x++; }\n' }], config: { cpuTimeMs: 2000 } });
    await rec.until(() => rec.exit(loop.runId), 120_000);
    assert.equal(rec.exit(loop.runId).data.reason, 'cpu-limit');

    const broken = await manager.start({ owner: 's', problemId: `broken-${language}`, language, files: [{ path: language === 'c' ? 'main.c' : 'main.cpp', content: 'int main(void) {\n    int x = 1\n    return y;\n}\n' }] });
    await rec.until(() => rec.exit(broken.runId), 120_000);
    assert.equal(rec.exit(broken.runId).data.reason, 'build-failed');
    const items = rec.of(broken.runId).find(e => e.type === 'diagnostics').data.items;
    // GCC reports the missing ';' where it noticed it: line 3, "before 'return'".
    assert.ok(items.some(d => d.line === 3 && d.severity === 'error' && /before 'return'/.test(d.message)), JSON.stringify(items));
    assert.ok(items.some(d => d.line === 2 && d.severity === 'warning'), '경고도 진단에 포함');
  });
}

test('실제 C 채점: 통과·오답·잘못된 메모리 접근·시간 초과·컴파일 오류, 격리(사용자 폴더 쓰기·외부 파일 읽기 차단)', { timeout: 240_000 }, async t => {
  if (skipped(t)) return;
  const { judge } = require('../core/runtime/judge.cjs');
  const base = { visibility: 'public', weight: 1, required: true, type: 'console' };
  const grade = (content, tests, extra = {}) => judge({ problem: { points: 10 }, tests, files: [{ id: 'f', path: 'main.c', readOnly: false, content }],
    settings: { language: 'c', comparison: 'trim-lines', partialCredit: true, timeLimitMs: 3000, memoryMb: 128, ...extra }, toolchains: ctx.toolchains });
  const sum = '#include <stdio.h>\nint main(void){ int a,b; scanf("%d %d",&a,&b); printf("%d\\n", a+b); return 0; }\n';
  const ok = await grade(sum, [{ ...base, id: 'a', input: '20 22\n', expectedOutput: '42' }, { ...base, id: 'b', input: '1 1\n', expectedOutput: '3' }]);
  assert.deepEqual(ok.details.map(d => [d.id, d.passed]), [['a', true], ['b', false]]);
  assert.equal(ok.score, 5);
  assert.equal(ok.runtime.isolated, true);

  const crash = await grade('int main(void){ int *p = 0; *p = 1; return 0; }\n', [{ ...base, id: 'c', input: '', expectedOutput: '' }]);
  assert.equal(crash.details[0].passed, false);
  assert.equal(crash.details[0].exitCode >>> 0, 0xC0000005, `잘못된 메모리 접근: ${crash.details[0].exitCode}`);
  assert.equal(crash.infrastructure, false);

  const slow = await grade('int main(void){ for(;;); }\n', [{ ...base, id: 'd', input: '', expectedOutput: '' }], { timeLimitMs: 1500 });
  assert.deepEqual([slow.details[0].timedOut, slow.infrastructure], [true, false]);

  const broken = await grade('int main(void){ return y; }\n', [{ ...base, id: 'e', input: '', expectedOutput: '' }]);
  assert.deepEqual([broken.details[0].stage, broken.infrastructure], ['compile', false]);
  assert.match(broken.details[0].stderr, /main\.c:1:\d+: error: 'y' undeclared/);

  // Isolation: the same AppContainer rules as the other languages.
  const outside = temp('ct-r5-outside-'), secret = path.join(outside, 'secret.txt'), target = path.join(outside, 'written.txt');
  fs.writeFileSync(secret, 'private');
  try {
    const probe = `#include <stdio.h>\nint main(void){ FILE *r = fopen(${JSON.stringify(secret)}, "r"); FILE *w = fopen(${JSON.stringify(target)}, "w"); FILE *l = fopen("local.txt", "w");\n printf("%s %s %s\\n", r ? "read" : "noread", w ? "write" : "nowrite", l ? "local" : "nolocal"); return 0; }\n`;
    const result = await grade(probe, [{ ...base, id: 'p', input: '', expectedOutput: 'noread nowrite local' }]);
    assert.equal(result.details[0].passed, true, `${result.details[0].stdout} ${result.details[0].stderr}`);
    assert.equal(fs.existsSync(target), false);
  } finally { fs.rmSync(outside, { recursive: true, force: true }); }
});

test('실제 C++ 이전(v0.2) 실행·채점 경로도 격리 실행', { timeout: 180_000 }, async t => {
  if (skipped(t)) return;
  const { executeCode, gradeCode } = require('../core/multi-runner.cjs');
  const code = '#include <iostream>\nint main(){ int n; std::cin >> n; std::cout << n * 2 << "\\n"; }\n';
  const ran = await executeCode({ language: 'cpp', code, input: '21\n', toolchains: ctx.toolchains });
  assert.deepEqual([ran.stage, ran.exitCode, ran.stdout.trim()], ['run', 0, '42']);
  const graded = await gradeCode({ language: 'cpp', code, tests: [{ input: '5\n', expectedOutput: '10' }, { input: '1\n', expectedOutput: '3' }], toolchains: ctx.toolchains });
  assert.deepEqual(graded.details.map(d => d.passed), [true, false]);
});

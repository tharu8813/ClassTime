'use strict';
// docs/RUNTIME_DESIGN.md §3.5: one persistent build folder per (owner, problem). The learning DB stays
// the source of truth; this folder is a cache that may be deleted at any time.
//
//   <root>/<owner>/<problem>/build.json   { key, ok, output, diagnostics, sources[] }  (outside the sandbox)
//   <root>/<owner>/<problem>/work/        the program's working folder (sandbox-writable)
//       <problem files>                   written before every run (like an IDE project folder)
//       .classtime/out/                   compiled classes / app.dll
//       .classtime/lib/                   the problem's JARs
//       .classtime/Launcher.java          Java prompt-flushing launcher (§3.4)
//       .classtime/out/program.exe        C/C++ (R5): GCC, statically linked
//       .classtime/classtime_console.h    C/C++ interactive runs: unbuffered stdout/stderr (§3.4)
// Same sources + toolchain + settings → no compile ("다시 실행하면 컴파일을 건너뜀").
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { validSourcePath } = require('../workspace.cjs');
const { toolFor } = require('../multi-runner.cjs');
const { writeAtomic } = require('../atomic-file.cjs');
const { parseDiagnostics } = require('./diagnostics.cjs');
const { succeeded } = require('./process-outcome.cjs');
const { JAVA_LAUNCHER, LAUNCHER_VERSION } = require('./java-launcher.cjs');

const CACHE_VERSION = 4, BUILD_LIMIT = 60_000;
const MEMORY = { javac: 768, python: 512, csharpCompile: 1024, gcc: 1024 };
const LANGUAGES = new Set(['java', 'python', 'csharp', 'c', 'cpp']);
const NATIVE = new Set(['c', 'cpp']);
const SOURCE = { c: /\.c$/i, cpp: /\.(cpp|cc|cxx|c\+\+)$/i };
// Injected with -include into interactive runs only: Windows' CRT has no line buffering, so without it
// printf("이름: ") stays in the buffer while scanf waits. Grading builds never include it.
const CONSOLE_SHIM = `/* ClassTime: interactive console (docs/RUNTIME_DESIGN.md §3.4) */
#include <stdio.h>
#ifdef __cplusplus
extern "C" {
#endif
static void __attribute__((constructor)) classtime_console_unbuffered(void) {
  setvbuf(stdout, NULL, _IONBF, 0);
  setvbuf(stderr, NULL, _IONBF, 0);
}
#ifdef __cplusplus
}
#endif
`;
// Folder names stay short (Windows MAX_PATH): long ids such as "teacher-<uuid>" become a 16-character hash.
const safe = value => { const text = String(value).replace(/[^\w.-]+/g, '_'); return text.length <= 24 ? (text || '_') : createHash('sha256').update(String(value)).digest('hex').slice(0, 16); };
const sha = value => createHash('sha256').update(value).digest('hex');

/** Which toolchain builds and runs this language, and how it identifies itself (part of the cache key). */
async function resolveToolchain(language, toolchains) {
  if (language === 'java') {
    const javac = toolFor('java', 'javac', toolchains), java = toolFor('java', 'java', toolchains);
    let home = toolchains.jdk ? path.resolve(toolchains.jdk) : path.dirname(path.dirname(await fs.realpath(java).catch(() => java)));
    let version = 'unknown';
    try { version = /^JAVA_VERSION="(.*)"/m.exec(await fs.readFile(path.join(home, 'release'), 'utf8'))?.[1] || 'unknown'; } catch {}
    let bin = { java, javac };
    if (toolchains.sandboxRoot && toolchains.sandboxHelper) {
      const { sandboxJdk, inStore } = require('../windows-sandbox.cjs');
      // A JDK from ClassTime's store is AppContainer-readable; any other is copied once into a cache.
      home = inStore(home, toolchains.storeRoot) ? home : await sandboxJdk(home, toolchains.sandboxRoot);
      bin = { java: path.join(home, 'bin', 'java.exe'), javac: path.join(home, 'bin', 'javac.exe') };
    }
    return { id: `java:${version}:${home}`, root: home, ...bin, version };
  }
  if (NATIVE.has(language)) {
    const gccRoot = toolchains.c;
    if (!gccRoot || !fsSync.existsSync(gccRoot)) throw new Error('C/C++ 컴파일러(GCC) 실행 환경이 없습니다. 앱 설정 › 실행 환경에서 설치하거나 이 PC의 MinGW GCC를 가져오세요.');
    const inspected = require('../toolchain/layout.cjs').inspect('c', gccRoot)[0];
    if (!inspected.complete) throw new Error(`GCC 구성이 완전하지 않습니다: ${inspected.missing.join(', ')}`);
    const bin = name => path.join(path.resolve(gccRoot), 'bin', process.platform === 'win32' ? `${name}.exe` : name);
    return { id: `gcc:${inspected.version}:${path.resolve(gccRoot)}`, root: path.resolve(gccRoot), version: inspected.version, compiler: { c: bin('gcc'), cpp: bin('g++') }[language] };
  }
  const root = toolchains[language];
  if (!root || !fsSync.existsSync(root)) {
    const label = language === 'python' ? 'Python' : '.NET SDK';
    throw new Error(`${label} 실행 환경이 없습니다. 앱 설정 › 실행 환경에서 설치하거나 이 PC의 ${label}을(를) 가져오세요.`);
  }
  if (language === 'python') {
    const version = require('../toolchain/layout.cjs').inspect(language, root)[0].version;
    return { id: `python:${version}:${path.resolve(root)}`, root: path.resolve(root), version, python: path.join(root, process.platform === 'win32' ? 'python.exe' : 'bin/python3') };
  }
  const tc = require('../sandboxed-runner.cjs').csharpToolchain(path.resolve(root));
  return { id: `csharp:${tc.sdkVersion}:${path.resolve(root)}`, root: path.resolve(root), ...tc };
}

function javaMainClasses(files) {
  const found = [];
  for (const file of files) {
    if (!file.path.endsWith('.java') || !/\bstatic\s+void\s+main\s*\(/.test(file.content)) continue;
    const pkg = /^\s*package\s+([\w.]+)\s*;/m.exec(file.content.replace(/\/\*[\s\S]*?\*\//g, ''))?.[1];
    const simple = path.posix.basename(file.path, '.java');
    found.push(pkg ? `${pkg}.${simple}` : simple);
  }
  return found;
}
function pickJavaMain(files, preferred) {
  const found = javaMainClasses(files);
  const hit = found.find(c => c === preferred) || found.find(c => c.split('.').pop() === preferred);
  if (hit) return hit;
  if (found.length === 1) return found[0];
  throw new Error(found.length ? `main 메서드가 있는 클래스가 여러 개입니다(${found.join(', ')}). 실행 구성에서 메인 클래스를 고르세요.` : 'public static void main(String[] args)가 있는 클래스가 없습니다.');
}
function pythonEntry(files, preferred) {
  const py = files.filter(f => f.path.endsWith('.py'));
  return (preferred && py.find(f => f.path === preferred)) || py.find(f => f.path === 'main.py') || py.find(f => /^[^/]+\.py$/.test(f.path)) || py[0] || null;
}

async function compileCsharp({ toolchain, sources, libraries = [], work, assembly, target = 'exe', run }) {
  const responseFile = assembly.replace(/\.dll$/, '.rsp');
  await fs.writeFile(responseFile, [
    ...toolchain.references.map(name => `-r:"${name}"`),
    ...libraries.map(name => `-r:"${path.relative(work, name)}"`),
    ...sources.map(file => `"${path.relative(work, file)}"`)
  ].join('\n'), 'utf8');
  let result;
  try {
    result = await run(toolchain.dotnet, [toolchain.csc, '-noconfig', '-nostdlib+', '-nologo', '-utf8output', `-target:${target}`,
      '-langversion:latest', '-nullable:disable', '-debug:portable', `-out:${assembly}`, `-lib:${toolchain.refDir}`, `@${responseFile}`], MEMORY.csharpCompile);
  } finally { await fs.rm(responseFile, { force: true }); }
  if (succeeded(result)) {
    const config = { runtimeOptions: { tfm: toolchain.tfm, framework: { name: 'Microsoft.NETCore.App', version: toolchain.runtimeVersion } } };
    await fs.writeFile(assembly.replace(/\.dll$/, '.runtimeconfig.json'), JSON.stringify(config));
  }
  return result;
}

function createBuildCache({ root }) {
  root = path.resolve(root);
  // Protect cache mutations in this manager. Callers still own the lifetime of launched work folders.
  let mutation = Promise.resolve();
  function serialize(operation) {
    const next = mutation.then(operation);
    mutation = next.catch(() => {});
    return next;
  }
  function locate(owner, problemId) {
    const base = path.join(root, safe(owner), safe(problemId));
    return { base, work: path.join(base, 'work'), meta: path.join(base, 'build.json') };
  }
  async function readMeta(file) { try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return null; } }

  /**
   * Write the sources and build if anything changed.
   * @param batch  (options) → result of one sandboxed batch run (compile steps); options as runInSandbox
   * @returns { ok, cached, output, diagnostics, work, toolchain, launch: (config) → { binary, args, roots, language } }
   */
  function prepare(options) { return serialize(() => prepareBuild(options)); }
  async function prepareBuild({ owner, problemId, language, files, libraries = [], settings = {}, toolchains = {}, rebuild = false, batch, signal, csharpMethodsOnly = false, consoleShim = false, diagnosticsOnly = false }) {
    if (!LANGUAGES.has(language)) throw new Error('실행 세션은 Java·Python·C#·C·C++를 지원합니다.');
    if (!Array.isArray(files) || !files.length || files.length > 100) throw new Error('소스 파일은 1~100개여야 합니다.');
    for (const file of files) {
      if (!validSourcePath(file.path) || file.path.split('/')[0].toLowerCase() === '.classtime') throw new Error(`잘못된 파일 경로: ${file.path}`);
      if (typeof file.content !== 'string' || file.content.length > 150000) throw new Error('소스 파일 크기 오류');
      if (language === 'java' && /^\s*package\s+classtime\.internal\b/m.test(file.content)) throw new Error('ClassTime 내부 패키지는 사용할 수 없습니다.');
    }
    const toolchain = await resolveToolchain(language, toolchains);
    const place = locate(owner, problemId);
    const internal = path.join(place.work, '.classtime'), out = path.join(internal, 'out');
    const key = sha(JSON.stringify([CACHE_VERSION, LAUNCHER_VERSION, language, toolchain.id, settings.javaVersion ?? null, csharpMethodsOnly, NATIVE.has(language) && consoleShim, diagnosticsOnly,
      files.map(f => [f.path, f.content]).sort((a, b) => a[0] < b[0] ? -1 : 1), libraries.map(l => [l.id, l.name, l.sha256])]));
    const previous = await readMeta(place.meta);
    await fs.mkdir(place.work, { recursive: true });
    if ((await fs.lstat(place.work)).isSymbolicLink()) throw new Error('빌드 폴더에 링크를 사용할 수 없습니다.');
    // Sources are rewritten every run (the student may have changed files in the work folder); files
    // of the previous build that are no longer part of the problem are removed, other files stay.
    for (const old of previous?.sources || []) if (!files.some(f => f.path === old) && validSourcePath(old)) await fs.rm(path.join(place.work, ...old.split('/')), { force: true });
    for (const file of files) {
      const target = path.join(place.work, ...file.path.split('/'));
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, file.content, 'utf8');
    }
    const libDir = path.join(internal, 'lib'), libPaths = [];
    for (const lib of libraries) {
      const bytes = Buffer.from(lib.data, 'base64');
      const extension = language === 'java' ? '.jar' : language === 'csharp' ? '.dll' : null;
      if (!extension || path.extname(lib.name).toLowerCase() !== extension
        || sha(bytes) !== lib.sha256 || !/^[\w-]+$/.test(lib.id)) throw new Error('라이브러리 무결성 오류');
      const target = path.join(libDir, `${lib.id}${extension}`); await fs.mkdir(libDir, { recursive: true }); await fs.writeFile(target, bytes); libPaths.push(target);
    }
    const cached = !signal?.aborted && !rebuild && previous?.key === key && previous.ok && fsSync.existsSync(out);
    let result;
    if (cached) result = { ok: true, output: previous.output || '', diagnostics: previous.diagnostics || [] };
    else {
      // Invalidate the old successful metadata before deleting its compiled artifacts.
      // If the compiler throws or the process dies, the next request must rebuild.
      const sources = files.map(f => f.path);
      await writeAtomic(place.meta, JSON.stringify({ key, ok: false, sources }));
      await fs.rm(out, { recursive: true, force: true }); await fs.mkdir(out, { recursive: true });
      result = await build({ language, files, toolchain, work: place.work, internal, out, libPaths, settings, batch, signal, csharpMethodsOnly, consoleShim, diagnosticsOnly });
      if (signal?.aborted) result = { ...result, ok: false };
      await writeAtomic(place.meta, JSON.stringify({ key, ok: result.ok, output: result.output, diagnostics: result.diagnostics, sources, builtAt: new Date().toISOString() }));
    }
    const launch = (config = {}, work = place.work) => {
      const args = Array.isArray(config.args) ? config.args.map(String) : [];
      if (language === 'java') {
        const main = pickJavaMain(files, config.mainClass || settings.mainClass || 'Main');
        return { binary: toolchain.java, roots: [toolchain.root], language, args: [`-Xmx${settings.memoryMb || 128}m`, '-Dfile.encoding=UTF-8', '-Dsun.stdout.encoding=UTF-8', '-Dsun.stderr.encoding=UTF-8',
          '-Dstdout.encoding=UTF-8', '-Dstderr.encoding=UTF-8', '-cp', [out, ...libPaths].join(path.delimiter), 'classtime.internal.Launcher', main, ...args] };
      }
      if (language === 'python') {
        const entry = pythonEntry(files, config.entry);
        if (!entry) throw new Error('실행할 .py 파일이 없습니다.');
        // -u: unbuffered, so prompts appear before input(); -E -s instead of -I keeps the script folder on sys.path (R2).
        return { binary: toolchain.python, roots: [toolchain.root], language, args: ['-E', '-s', '-B', ...(config.batch ? [] : ['-u']), '-X', 'utf8', path.join(work, ...entry.path.split('/')), ...args] };
      }
      if (NATIVE.has(language)) return { binary: path.join(work, '.classtime', 'out', 'program.exe'), roots: [], language: 'native', args };
      return { binary: toolchain.dotnet, roots: [toolchain.root], language, args: [path.join(work, '.classtime', 'out', 'app.dll'), ...args] };
    };
    return { ...result, cached, work: place.work, toolchain: { id: toolchain.id, version: toolchain.version || toolchain.sdkVersion || null }, launch };
  }

  async function build({ language, files, toolchain, work, internal, out, libPaths, settings, batch, signal, csharpMethodsOnly, consoleShim, diagnosticsOnly }) {
    const run = (binary, args, memoryMb) => batch({ binary, args, cwd: work, input: '', limit: BUILD_LIMIT, signal, roots: [toolchain.root], language: NATIVE.has(language) ? 'c' : language, memoryMb });
    let ran;
    if (NATIVE.has(language)) {
      // Relative paths, so messages read "main.c:3:5: error: …". Headers are found next to the sources.
      const sources = files.filter(f => SOURCE[language].test(f.path)).map(f => f.path);
      if (!sources.length) return { ok: false, output: `컴파일할 ${language === 'c' ? '.c' : '.cpp'} 파일이 없습니다.`, diagnostics: [] };
      const shim = [];
      if (consoleShim) { await fs.writeFile(path.join(internal, 'classtime_console.h'), CONSOLE_SHIM, 'utf8'); shim.push('-include', path.join(internal, 'classtime_console.h')); }
      ran = await run(toolchain.compiler, [language === 'c' ? '-std=c17' : '-std=c++17', '-O0', '-g', '-Wall', '-fdiagnostics-color=never', '-finput-charset=UTF-8', '-fexec-charset=UTF-8',
        ...shim, ...(diagnosticsOnly ? ['-fsyntax-only', ...sources] : ['-static', '-o', path.join(out, 'program.exe'), ...sources, '-lm'])], MEMORY.gcc);
    } else if (language === 'java') {
      const launcher = path.join(internal, 'Launcher.java'); await fs.writeFile(launcher, JAVA_LAUNCHER, 'utf8');
      const sources = files.filter(f => f.path.endsWith('.java')).map(f => path.join(work, ...f.path.split('/')));
      const release = settings.javaVersion ? ['--release', String(Math.max(8, settings.javaVersion))] : [];
      ran = await run(toolchain.javac, ['-J-Xmx256m', '-encoding', 'UTF-8', '-proc:none', '-g', ...release, '-cp', [out, ...libPaths].join(path.delimiter), '-d', out, ...sources, launcher], MEMORY.javac);
    } else if (language === 'python') {
      // Syntax check only (nothing is written): markers before the program runs.
      const sources = files.filter(f => f.path.endsWith('.py')).map(f => f.path);
      if (!sources.length) return { ok: false, output: '실행할 .py 파일이 없습니다.', diagnostics: [] };
      // Report only the SyntaxError (file, line, caret), not this checker's own traceback frames.
      const check = ['import sys, traceback', 'bad = 0', 'for f in sys.argv[1:]:', '    try:', "        compile(open(f, encoding='utf-8').read(), f, 'exec')",
        '    except SyntaxError as e:', '        bad = 1', "        sys.stderr.write(''.join(traceback.format_exception_only(type(e), e)))", 'sys.exit(bad)'].join('\n');
      ran = await run(toolchain.python, ['-I', '-B', '-X', 'utf8', '-c', check, ...sources], MEMORY.python);
    } else {
      const { csharpBootstrap, IMPLICIT_USINGS, cleanPaths } = require('../sandboxed-runner.cjs');
      const extra = { 'ClassTimeConsole.cs': csharpBootstrap(), 'GlobalUsings.cs': IMPLICIT_USINGS.map(ns => `global using global::${ns};`).join('\n') };
      for (const [name, text] of Object.entries(extra)) await fs.writeFile(path.join(internal, name), text, 'utf8');
      const sources = files.filter(f => f.path.endsWith('.cs')).map(f => path.join(work, ...f.path.split('/')));
      const options = { toolchain, sources: [...sources, ...Object.keys(extra).map(name => path.join(internal, name))],
        libraries: libPaths, work, assembly: path.join(out, 'app.dll'), run };
      ran = await compileCsharp({ ...options, target: csharpMethodsOnly ? 'library' : 'exe' });
      if (csharpMethodsOnly && !ran.error && !ran.canceled && /\berror CS8805:/.test(`${ran.stdout}\n${ran.stderr}`)) ran = await compileCsharp(options);
      if (succeeded(ran)) {
        for (const library of libPaths) await fs.copyFile(library, path.join(out, path.basename(library)));
      }
      ran = { ...ran, stdout: cleanPaths(ran.stdout), stderr: cleanPaths(ran.stderr) };
    }
    const output = cleanWork([ran.stdout, ran.stderr].filter(Boolean).join('\n').trim(), work, files);
    if (ran.error && !ran.canceled) return { ok: false, output: ran.error, diagnostics: [], infrastructure: true };
    if (ran.timedOut) return { ok: false, output: `${output}\n빌드가 ${BUILD_LIMIT / 1000}초 안에 끝나지 않았습니다.`.trim(), diagnostics: [] };
    return { ok: succeeded(ran), output, diagnostics: parseDiagnostics(language, output, files) };
  }

  function remove(owner, problemId) { return serialize(() => removeBuild(owner, problemId)); }
  async function removeBuild(owner, problemId) {
    const target = problemId ? locate(owner, problemId).base : path.join(root, safe(owner));
    if (!path.resolve(target).startsWith(root + path.sep)) throw new Error('빌드 폴더 경로 오류');
    await fs.rm(target, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
  function clear() {
    return serialize(() => fs.rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }));
  }
  async function size() {
    async function walk(target) {
      try {
        const info = await fs.lstat(target);
        if (info.isFile()) return info.size;
        if (!info.isDirectory()) return 0;
        let total = 0;
        for (const name of await fs.readdir(target)) total += await walk(path.join(target, name));
        return total;
      } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return 0;
        throw error;
      }
    }
    return walk(root);
  }
  return { prepare, locate, remove, clear, size, root };
}

// Messages from the sandbox mention the temporary drive letter of the work folder; show relative paths.
function cleanWork(text, work, files = []) {
  const known = new Set(files.map(f => f.path.toLowerCase()));
  return String(text).split(work + path.sep).join('')
    .replace(/\b[A-Z]:\\((?:[^\\\r\n:"*?<>|]+\\)*[^\\\r\n:"*?<>|]+\.(?:java|cs|py|c|cpp|cc|cxx|h|hpp))\b/g, (all, rest) => known.has(rest.replace(/\\/g, '/').toLowerCase()) ? rest.replace(/\\/g, '/') : all);
}

module.exports = { createBuildCache, resolveToolchain, compileCsharp, pickJavaMain, javaMainClasses, pythonEntry, cleanWork };

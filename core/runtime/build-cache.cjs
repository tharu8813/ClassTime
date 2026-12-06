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
const os = require('node:os');
const { createHash } = require('node:crypto');
const { validSourcePath } = require('../workspace.cjs');
const { writeAtomic } = require('../atomic-file.cjs');
const { parseDiagnostics } = require('./diagnostics.cjs');
const { succeeded } = require('./process-outcome.cjs');
const { LAUNCHER_VERSION } = require('./java-launcher.cjs');
const { withCacheLock } = require('./cache-lock.cjs');

const CACHE_VERSION = 4, BUILD_LIMIT = 60_000;
const { supportsLanguage } = require('./language-contract.cjs');
const NATIVE = new Set(['c', 'cpp']);
// Folder names stay short (Windows MAX_PATH): long ids such as "teacher-<uuid>" become a 16-character hash.
const safe = value => { const text = String(value).replace(/[^\w.-]+/g, '_'); return text.length <= 24 ? (text || '_') : createHash('sha256').update(String(value)).digest('hex').slice(0, 16); };
const sha = value => createHash('sha256').update(value).digest('hex');

// Language adapters own toolchain resolution, compiler arguments and launch targets.
const java = require('./adapters/java.cjs');
const python = require('./adapters/python.cjs');
const csharp = require('./adapters/csharp.cjs');
const native = require('./adapters/native.cjs');
const adapters = Object.freeze({ java, python, csharp, c: native, cpp: native });
function adapterFor(language) {
  if (!supportsLanguage(language)) throw new Error('지원하지 않는 실행 언어입니다.');
  return adapters[language];
}
const { javaMainClasses, pickJavaMain } = java;
const { pythonEntry } = python;
const { compileCsharp } = csharp;
async function resolveToolchain(language, toolchains) {
  return adapterFor(language).resolve(language, toolchains);
}

function createBuildCache({ root }) {
  root = path.resolve(root);
  // Queue local requests; an exclusive filesystem lease coordinates other cooperating processes.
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
  function prepare(options) { return withPrepared(options, built => built); }
  // Keep the same work folder stable until the consumer has stopped using it.
  function withPrepared(options, use, { fallbackOnBusy = false, waitMs } = {}) {
    return serialize(async () => {
      let acquired = false;
      try {
        return await withCacheLock(root, async () => {
          acquired = true;
          return use(await prepareBuild(options));
        }, { signal: options.signal, waitMs });
      } catch (error) {
        // Only a failed acquisition can trigger fallback, never a failed compile or consumer.
        if (acquired || !fallbackOnBusy || error.code !== 'CACHE_BUSY') throw error;
        options.signal?.throwIfAborted();
        // The original lease and artifacts may still be used by a surviving native helper.
        // Do not remove them. Build in a unique disposable root instead.
        const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-cache-fallback-'));
        try {
          const temporary = createBuildCache({ root: path.join(folder, 'builds') });
          return await temporary.withPrepared(options, built => use({
            ...built, cached: false,
            cacheWarning: '기존 빌드 캐시를 사용할 수 없어 임시 폴더에서 다시 빌드했습니다. 기존 실행 파일은 변경하지 않습니다.'
          }));
        } finally {
          await fs.rm(folder, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
        }
      }
    });
  }
  async function prepareBuild({ owner, problemId, language, files, libraries = [], settings = {}, toolchains = {}, rebuild = false, batch, signal, csharpMethodsOnly = false, consoleShim = false, diagnosticsOnly = false }) {
    if (!supportsLanguage(language)) throw new Error('실행 세션은 Java·Python·C#·C·C++를 지원합니다.');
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
      return adapterFor(language).launch({ language, files, settings, toolchain, out, libPaths, config, args, work });
    };
    return { ...result, cached, work: place.work, toolchain: { id: toolchain.id, version: toolchain.version || toolchain.sdkVersion || null }, launch };
  }

  async function build({ language, files, toolchain, work, internal, out, libPaths, settings, batch, signal, csharpMethodsOnly, consoleShim, diagnosticsOnly }) {
    const run = (binary, args, memoryMb) => batch({ binary, args, cwd: work, input: '', limit: BUILD_LIMIT, signal, roots: [toolchain.root], language: NATIVE.has(language) ? 'c' : language, memoryMb });
    const { ran, failure } = await adapterFor(language).compile({
      language, files, toolchain, work, internal, out, libPaths, settings, run,
      csharpMethodsOnly, consoleShim, diagnosticsOnly
    });
    if (failure) return failure;
    const output = cleanWork([ran.stdout, ran.stderr].filter(Boolean).join('\n').trim(), work, files);
    if (ran.error && !ran.canceled) return { ok: false, output: ran.error, diagnostics: [], infrastructure: true };
    if (ran.timedOut) return { ok: false, output: `${output}\n빌드가 ${BUILD_LIMIT / 1000}초 안에 끝나지 않았습니다.`.trim(), diagnostics: [] };
    return { ok: succeeded(ran), output, diagnostics: parseDiagnostics(language, output, files) };
  }

  function remove(owner, problemId) { return serialize(() => withCacheLock(root, () => removeBuild(owner, problemId))); }
  async function removeBuild(owner, problemId) {
    const target = problemId ? locate(owner, problemId).base : path.join(root, safe(owner));
    if (!path.resolve(target).startsWith(root + path.sep)) throw new Error('빌드 폴더 경로 오류');
    await fs.rm(target, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
  function clear() {
    return serialize(() => withCacheLock(root, () => fs.rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 })));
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
  return { prepare, withPrepared, locate, remove, clear, size, root };
}

// Messages from the sandbox mention the temporary drive letter of the work folder; show relative paths.
function cleanWork(text, work, files = []) {
  const known = new Set(files.map(f => f.path.toLowerCase()));
  return String(text).split(work + path.sep).join('')
    .replace(/\b[A-Z]:\\((?:[^\\\r\n:"*?<>|]+\\)*[^\\\r\n:"*?<>|]+\.(?:java|cs|py|c|cpp|cc|cxx|h|hpp))\b/g, (all, rest) => known.has(rest.replace(/\\/g, '/').toLowerCase()) ? rest.replace(/\\/g, '/') : all);
}

module.exports = { createBuildCache, resolveToolchain, compileCsharp, pickJavaMain, javaMainClasses, pythonEntry, cleanWork };

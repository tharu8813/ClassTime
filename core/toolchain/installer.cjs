'use strict';
// Toolchain installation: pinned download or copy from this PC → verify → smoke test → store.
// docs/RUNTIME_DESIGN.md §4.3. Network access happens only in `download`, only to the
// catalog's host allowlist, and only when the user explicitly asks for an install.
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { inspect, toolchainEnv, launcher, exe } = require('./layout.cjs');
const { compareVersions } = require('./catalog.cjs');

const MAX_REDIRECTS = 5;

function canceled(signal) { if (signal?.aborted) { const error = new Error('설치를 취소했습니다.'); error.code = 'CANCELED'; throw error; } }
function throttle(fn, ms = 200) {
  let last = 0;
  return (data, force = false) => { const now = Date.now(); if (force || now - last >= ms) { last = now; fn?.(data); } };
}

/** Reject anything that could escape the extraction folder. */
function validateArchivePaths(names) {
  for (const raw of names) {
    const name = raw.replace(/\/$/, '');
    if (!name) continue;
    if (name.startsWith('/') || name.includes('\\') || name.includes(':') || name.includes('\0') || name.split('/').some(part => part === '..')) {
      throw new Error(`압축 파일에 허용되지 않는 경로가 있습니다: ${raw}`);
    }
  }
  return names;
}

/**
 * Download a catalog entry with resume support, following redirects only to allowlisted
 * HTTPS hosts. The file is accepted only if size and hash match the pinned catalog values.
 */
async function download(entry, { directory, hosts, fetchImpl = globalThis.fetch, signal, onProgress } = {}) {
  await fs.mkdir(directory, { recursive: true });
  const final = path.join(directory, `${entry.hash.value.slice(0, 24)}.zip`);
  const partial = `${final}.part`;
  const verify = async file => {
    const hash = createHash(entry.hash.algorithm);
    for await (const chunk of fsSync.createReadStream(file)) hash.update(chunk);
    return hash.digest('hex') === entry.hash.value;
  };
  if (fsSync.existsSync(final)) {
    if ((await fs.stat(final)).size === entry.size && await verify(final)) return final;
    await fs.rm(final, { force: true });
  }
  let offset = 0;
  try { offset = (await fs.stat(partial)).size; } catch {}
  if (offset >= entry.size) { await fs.rm(partial, { force: true }); offset = 0; }

  let url = new URL(entry.url), response = null;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (url.protocol !== 'https:' || !hosts.includes(url.hostname)) throw new Error(`허용되지 않은 다운로드 주소입니다: ${url.hostname}`);
    canceled(signal);
    response = await fetchImpl(url.href, { redirect: 'manual', signal, headers: offset ? { Range: `bytes=${offset}-` } : {} });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) throw new Error('다운로드 경로를 찾지 못했습니다.');
      url = new URL(location, url); continue;
    }
    break;
  }
  if (response.status >= 300 && response.status < 400) throw new Error('다운로드 경로 이동이 너무 많습니다.');
  if (response.status === 416) { await fs.rm(partial, { force: true }); return download(entry, { directory, hosts, fetchImpl, signal, onProgress }); }
  if (response.status !== 200 && response.status !== 206) throw new Error(`다운로드 실패 (HTTP ${response.status})`);
  if (response.status === 200) offset = 0; // server ignored Range → start over

  const file = await fs.open(partial, offset ? 'a' : 'w');
  const report = throttle(onProgress);
  let received = offset;
  try {
    for await (const chunk of response.body) {
      canceled(signal);
      received += chunk.length;
      if (received > entry.size) throw new Error('다운로드 크기가 고정된 값보다 큽니다.');
      await file.write(chunk);
      report({ phase: 'download', done: received, total: entry.size });
    }
  } finally { await file.close(); }
  report({ phase: 'download', done: received, total: entry.size }, true);
  if (received !== entry.size) throw new Error('다운로드가 끝까지 완료되지 않았습니다. 다시 시도하면 이어서 받습니다.');
  onProgress?.({ phase: 'verify-download', done: 0, total: 1 });
  if (!await verify(partial)) {
    await fs.rm(partial, { force: true });
    throw new Error('다운로드한 파일의 해시가 고정 값과 다릅니다. 파일을 폐기했습니다.');
  }
  await fs.rename(partial, final);
  return final;
}

async function hashFile(file, algorithm = 'sha256') {
  const hash = createHash(algorithm);
  for await (const chunk of fsSync.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function tarBinary(platform = process.platform) {
  if (platform !== 'win32') throw new Error('실행 환경 자동 설치는 현재 Windows만 지원합니다.');
  return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
}
function runTar(args, { platform } = {}) {
  return new Promise((resolve, reject) => execFile(tarBinary(platform), args, { windowsHide: true, maxBuffer: 64_000_000, encoding: 'utf8' },
    (error, stdout, stderr) => error ? reject(new Error(`압축 해제 실패: ${String(stderr || error.message).trim()}`)) : resolve(stdout)));
}

/** Extract a zip (Windows' built-in bsdtar) and return the folder that holds the toolchain. */
async function extractZip(archive, destination, root, { platform, signal, onProgress } = {}) {
  onProgress?.({ phase: 'extract', done: 0, total: 1 });
  const names = validateArchivePaths((await runTar(['-tf', archive], { platform })).split(/\r?\n/).filter(Boolean));
  let top = root;
  if (root === '*') {
    const prefixes = new Set(names.map(name => name.split('/')[0]));
    if (prefixes.size !== 1) throw new Error('압축 파일의 최상위 폴더가 하나가 아닙니다.');
    top = [...prefixes][0];
  } else if (root && !names.some(name => name.startsWith(`${root}/`))) throw new Error(`압축 파일에 ${root} 폴더가 없습니다.`);
  canceled(signal);
  await fs.mkdir(destination, { recursive: true });
  await runTar(['-xf', archive, '-C', destination, ...(top ? [top] : [])], { platform });
  onProgress?.({ phase: 'extract', done: 1, total: 1 });
  return top ? path.join(destination, ...top.split('/')) : destination;
}

async function walk(dir, visit, rel = '') {
  for (const entry of await fs.readdir(path.join(dir, rel), { withFileTypes: true })) {
    const child = rel ? path.join(rel, entry.name) : entry.name;
    if (entry.isSymbolicLink()) continue; // links and junctions are never followed or copied
    if (entry.isDirectory()) { if (await visit(child, entry) !== false) await walk(dir, visit, child); }
    else if (entry.isFile()) await visit(child, entry);
  }
}
async function measure(dir, include = () => true) {
  let files = 0, bytes = 0;
  await walk(dir, async (rel, entry) => {
    if (!include(rel, entry)) return false;
    if (entry.isFile()) { files++; bytes += (await fs.stat(path.join(dir, rel))).size; }
  });
  return { files, bytes };
}
async function copyTree(source, destination, { include = () => true, signal, onProgress, total } = {}) {
  const report = throttle(onProgress);
  let files = 0, bytes = 0;
  await fs.mkdir(destination, { recursive: true });
  await walk(source, async (rel, entry) => {
    canceled(signal);
    if (!include(rel, entry)) return false;
    const target = path.join(destination, rel);
    if (entry.isDirectory()) { await fs.mkdir(target, { recursive: true }); return true; }
    await fs.copyFile(path.join(source, rel), target, fsSync.constants.COPYFILE_EXCL);
    files++; bytes += (await fs.stat(target)).size;
    report({ phase: 'copy', done: bytes, total: total?.bytes || 0, files });
  });
  report({ phase: 'copy', done: bytes, total: total?.bytes || bytes, files }, true);
  return { files, bytes };
}

/** What to copy when importing a runtime from this PC (only what ClassTime needs, never user packages). */
function importFilter(language, inspected) {
  const norm = rel => rel.split(path.sep).join('/');
  if (language === 'java') {
    return rel => { const r = norm(rel); return r !== 'lib/src.zip' && r !== 'jmods' && !r.startsWith('jmods/'); };
  }
  if (language === 'python') {
    return rel => {
      const r = norm(rel), parts = r.split('/');
      if (parts.includes('__pycache__')) return false;
      if (/^(Scripts|Doc)(\/|$)/i.test(r)) return false;
      if (/^Lib\/site-packages\/./i.test(r)) return false; // the user's pip packages stay out
      return true;
    };
  }
  if (language === 'csharp') {
    const { version, features } = inspected, majorMinor = version.split('.').slice(0, 2).join('.');
    const hostPacks = (() => {
      try {
        const base = path.join(inspected.root, 'packs');
        return fsSync.readdirSync(base).filter(name => /^Microsoft\.NETCore\.App\.Host\./.test(name)).flatMap(pack =>
          fsSync.readdirSync(path.join(base, pack)).filter(v => v.startsWith(majorMinor + '.')).map(v => `packs/${pack}/${v}`));
      } catch { return []; }
    })();
    const allowed = ['dotnet.exe', 'dotnet', 'LICENSE.txt', 'ThirdPartyNotices.txt', 'host', 'sdk-manifests', `sdk/${version}`,
      `shared/Microsoft.NETCore.App/${features.runtimeVersion}`, `packs/Microsoft.NETCore.App.Ref/${features.refPack}`, ...hostPacks];
    return rel => {
      const r = norm(rel);
      return allowed.some(a => r === a || r.startsWith(a + '/') || a.startsWith(r + '/'));
    };
  }
  if (language === 'c') {
    // The compiler, headers and libraries; documentation and debug info for the toolchain itself stay out.
    return rel => { const r = norm(rel); return !/^share\/(doc|info|man|locale)(\/|$)/i.test(r) && !/\.debug$/i.test(r); };
  }
  throw new Error(`지원하지 않는 언어: ${language}`);
}

function execTool(file, args, { env, cwd, timeout = 120_000 }) {
  return new Promise(resolve => execFile(file, args, { env, cwd, timeout, windowsHide: true, maxBuffer: 4_000_000, encoding: 'utf8' },
    (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === 'number' ? error.code : -1) : 0, stdout: String(stdout || ''), stderr: String(stderr || ''), error: error?.message })));
}

/**
 * Prove the toolchain works from its own folder with ClassTime's isolated environment only.
 * Java: compile + run; Python: import the standard library; C#: the SDK and its Roslyn compiler start.
 */
async function smokeTest(language, root, inspected, { home, exec = execTool } = {}) {
  await fs.mkdir(home, { recursive: true });
  const env = toolchainEnv(language, root, home), opts = { env, cwd: home };
  const fail = (step, result) => { throw new Error(`실행 확인 실패 (${step}): ${(result.stderr || result.stdout || result.error || '').trim().slice(0, 400)}`); };
  if (language === 'java') {
    await fs.writeFile(path.join(home, 'Main.java'), 'public class Main { public static void main(String[] a) { System.out.println("ClassTime OK " + Runtime.version().feature()); } }');
    const compiled = await exec(path.join(root, 'bin', exe('javac')),['-encoding', 'UTF-8', '-d', home, path.join(home, 'Main.java')], opts);
    if (compiled.code !== 0) fail('javac', compiled);
    const ran = await exec(launcher('java', root), ['-cp', home, 'Main'], opts);
    if (ran.code !== 0 || !ran.stdout.includes('ClassTime OK')) fail('java', ran);
    return { output: ran.stdout.trim() };
  }
  if (language === 'python') {
    const ran = await exec(launcher('python', root), ['-I', '-X', 'utf8', '-B', '-c', 'import sys, encodings, json, re, math, random; print("ClassTime OK %d.%d.%d" % sys.version_info[:3])'], opts);
    if (ran.code !== 0 || !ran.stdout.includes('ClassTime OK')) fail('python', ran);
    const version = /ClassTime OK ([\d.]+)/.exec(ran.stdout)[1];
    if (inspected.version && compareVersions(version, inspected.version) !== 0) throw new Error(`Python 버전 불일치: ${version} ≠ ${inspected.version}`);
    return { output: ran.stdout.trim() };
  }
  if (language === 'csharp') {
    const sdks = await exec(launcher('csharp', root), ['--list-sdks'], opts);
    if (sdks.code !== 0 || !sdks.stdout.includes(inspected.version)) fail('dotnet --list-sdks', sdks);
    const csc = path.join(root, 'sdk', inspected.version, 'Roslyn', 'bincore', 'csc.dll');
    const compiler = await exec(launcher('csharp', root), [csc, '-version'], opts);
    if (compiler.code !== 0) fail('csc', compiler);
    return { output: `SDK ${inspected.version} · Roslyn ${compiler.stdout.trim().split(' ')[0]}` };
  }
  if (language === 'c') {
    // C and C++ hello programs, linked statically like ClassTime builds student programs.
    const results = [];
    for (const [compiler, file, source] of [['gcc', 'hello.c', '#include <stdio.h>\nint main(void){printf("ClassTime OK C %d\\n", __GNUC__);return 0;}\n'],
      ['g++', 'hello.cpp', '#include <iostream>\nint main(){std::cout<<"ClassTime OK C++ "<<__GNUC__<<"\\n";}\n']]) {
      await fs.writeFile(path.join(home, file), source);
      const target = path.join(home, file.replace(/\.\w+$/, '.exe'));
      const compiled = await exec(path.join(root, 'bin', exe(compiler)), ['-static', '-O0', path.join(home, file), '-o', target], opts);
      if (compiled.code !== 0) fail(compiler, compiled);
      const ran = await exec(target, [], opts);
      if (ran.code !== 0 || !ran.stdout.includes('ClassTime OK')) fail(`${compiler} 실행`, ran);
      results.push(ran.stdout.trim());
    }
    return { output: results.join(' · ') };
  }
  throw new Error(`지원하지 않는 언어: ${language}`);
}

async function checkFreeSpace(directory, needed) {
  if (!fs.statfs) return;
  try {
    const stat = await fs.statfs(directory);
    const free = Number(stat.bavail) * Number(stat.bsize);
    if (free < needed) throw Object.assign(new Error(`디스크 공간이 부족합니다. 약 ${Math.ceil(needed / 1e6)}MB가 필요합니다.`), { code: 'ENOSPC' });
  } catch (error) { if (error.code === 'ENOSPC') throw error; }
}

const BASE = { java: 'jdk', python: 'cpython', csharp: 'dotnet-sdk', c: 'gcc' };

function createInstaller({ store, catalog, platform = process.platform, fetchImpl, exec, extract = extractZip } = {}) {
  async function finish(language, content, inspected, source, base, { signal, onProgress, stagingRoot }) {
    canceled(signal);
    onProgress?.({ phase: 'smoke', done: 0, total: 1 });
    const smoke = await smokeTest(language, content, inspected, { home: path.join(stagingRoot, 'home'), exec });
    onProgress?.({ phase: 'register', done: 0, total: 1 });
    const { files, bytes } = await measure(content);
    return store.commit(content, { base, language, version: inspected.version, vendor: inspected.vendor, source, features: inspected.features, files, bytes, smoke });
  }

  return {
    /** Download and install a pinned catalog entry. */
    async installCatalog(catalogId, { signal, onProgress } = {}) {
      const entry = catalog.get(catalogId);
      if (!entry) throw new Error('카탈로그에 없는 실행 환경입니다.');
      tarBinary(platform);
      await checkFreeSpace(store.root, entry.size * 4);
      const archive = await download(entry, { directory: store.dir('downloads'), hosts: catalog.hosts, fetchImpl, signal, onProgress });
      const record = await this.installArchive(catalogId, archive, { signal, onProgress, source: { kind: 'download', catalogId: entry.id, url: entry.url, hash: entry.hash } });
      await fs.rm(archive, { force: true }); // keep disk usage down; a re-install downloads again
      return record;
    },
    /**
     * Install the official archive of a catalog entry from a local file (download or offline pack, R6).
     * The file is accepted only if its size and hash match the catalog pinned in this app.
     */
    async installArchive(catalogId, archive, { signal, onProgress, source } = {}) {
      const entry = catalog.get(catalogId);
      if (!entry) throw new Error('카탈로그에 없는 실행 환경입니다.');
      tarBinary(platform);
      onProgress?.({ phase: 'verify-download', done: 0, total: 1 });
      if ((await fs.stat(archive)).size !== entry.size || await hashFile(archive, entry.hash.algorithm) !== entry.hash.value) {
        throw new Error(`${entry.id}: 공식 배포 파일의 크기·해시가 이 앱의 카탈로그와 다릅니다. 손상되었거나 바뀐 파일입니다.`);
      }
      const release = await store.lock(entry.language);
      const stagingRoot = await store.stagingDir(entry.id);
      try {
        await checkFreeSpace(store.root, entry.size * 3);
        const content = await extract(archive, path.join(stagingRoot, 'extract'), entry.archive.root, { platform, signal, onProgress });
        const inspected = inspect(entry.language, content, platform).find(item => item.complete && (entry.language !== 'csharp' || item.version === entry.version));
        if (!inspected) throw new Error('압축을 풀었지만 필요한 파일이 모두 있지 않습니다.');
        return await finish(entry.language, content, { ...inspected, version: entry.version }, source || { kind: 'download', catalogId: entry.id, url: entry.url, hash: entry.hash },
          `${BASE[entry.language]}-${entry.version}`, { signal, onProgress, stagingRoot });
      } finally {
        await fs.rm(stagingRoot, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
        await release();
      }
    },
    /** Register a toolchain folder that was already extracted and verified elsewhere (offline pack folder entry). */
    async installContent(language, content, { version, source, base, signal, onProgress } = {}) {
      const inspected = inspect(language, content, platform).find(item => item.complete && (!version || item.version === version));
      if (!inspected) throw new Error('팩의 실행 환경에 필요한 파일이 모두 있지 않습니다.');
      const release = await store.lock(language);
      const stagingRoot = await store.stagingDir(`${BASE[language]}-pack`);
      try {
        // finish() commits by renaming: move the folder into this staging area first (same volume).
        const target = path.join(stagingRoot, 'content');
        await fs.rename(content, target);
        return await finish(language, target, { ...inspected, root: target }, source, base || `${BASE[language]}-${inspected.version}-pack`, { signal, onProgress, stagingRoot });
      } finally {
        await fs.rm(stagingRoot, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
        await release();
      }
    },
    /** Copy a runtime that is already installed on this PC into the private store. */
    async importFolder(language, inspected, { signal, onProgress } = {}) {
      if (!inspected?.complete) throw new Error(`가져올 수 없는 실행 환경입니다: ${(inspected?.missing || []).join(', ')}`);
      if (path.resolve(inspected.root).toLowerCase().startsWith(path.resolve(store.root).toLowerCase() + path.sep)) throw new Error('이미 ClassTime 저장소에 있는 실행 환경입니다.');
      const release = await store.lock(language);
      const stagingRoot = await store.stagingDir(`${BASE[language]}-import`);
      try {
        const include = importFilter(language, inspected);
        const total = await measure(inspected.root, include);
        await checkFreeSpace(store.root, total.bytes * 1.2);
        const content = path.join(stagingRoot, 'content');
        await copyTree(inspected.root, content, { include, signal, onProgress, total });
        if (language === 'python') await fs.mkdir(path.join(content, 'Lib', 'site-packages'), { recursive: true });
        const copied = inspect(language, content, platform).find(item => item.complete && item.version === inspected.version);
        if (!copied) throw new Error('복사한 실행 환경에 필요한 파일이 없습니다.');
        return await finish(language, content, copied, { kind: 'import', from: inspected.root }, `${BASE[language]}-${inspected.version}-local`, { signal, onProgress, stagingRoot });
      } finally {
        await fs.rm(stagingRoot, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
        await release();
      }
    },
    /** Full integrity check: recorded file count/size and a fresh smoke test. */
    async verify(id, { onProgress } = {}) {
      const item = await store.get(id);
      if (!item) throw new Error('설치된 실행 환경이 없습니다.');
      const problems = [...(item.problems || [])];
      onProgress?.({ phase: 'verify', done: 0, total: 1 });
      const counted = await measure(item.root, rel => !['toolchain.json', '.ready'].includes(rel));
      if (counted.files !== item.files || counted.bytes !== item.bytes) problems.push(`파일 구성이 설치 당시와 다릅니다 (${counted.files}/${item.files}개)`);
      const home = await store.stagingDir('verify');
      try {
        const inspected = inspect(item.language, item.root, platform).find(x => x.version === item.version) || { version: item.version };
        await smokeTest(item.language, item.root, inspected, { home, exec });
      } catch (error) { problems.push(error.message); }
      finally { await fs.rm(home, { recursive: true, force: true }).catch(() => {}); }
      return { id, ok: problems.length === 0, problems };
    }
  };
}

module.exports = { createInstaller, download, extractZip, validateArchivePaths, importFilter, copyTree, measure, smokeTest, hashFile, runTar, tarBinary, walk, BASE };

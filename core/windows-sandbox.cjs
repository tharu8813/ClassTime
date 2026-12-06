'use strict';
// Node side of native/ClassTimeSandbox.exe (AppContainer + Job Object).
//   runInSandbox   — batch: stdin given up front, output collected, wall-clock limit.
//   spawnInSandbox — interactive: live stdin/stdout/stderr streams, CPU-time limit (R3 run sessions).
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { inheritedEnvironment } = require('./process-environment.cjs');
const { assertOfficialIsolation, assertOfficialDatabaseConnection, isOfficialGrading, withSandboxHelper } = require('./official-security.cjs');
const { createHostMetadata } = require('./temp-recovery.cjs');
const building = new Map();
const LANGUAGES = new Set(['java', 'python', 'csharp', 'c', 'native']);

// Copies a JDK the sandbox cannot be granted access to (e.g. under Program Files) into a cache.
// Toolchains from ClassTime's own store never need this: they are AppContainer-readable.
async function sandboxJdk(original, cacheRoot) {
  const root = await fs.realpath(original);
  const java = path.join(root, 'bin', 'java.exe'), javac = path.join(root, 'bin', 'javac.exe');
  const digest = createHash('sha256').update(root).update(await fs.readFile(java)).update(await fs.readFile(javac)).update(await fs.readFile(path.join(root, 'release'))).digest('hex');
  const destination = path.join(path.resolve(cacheRoot), `jdk-${digest.slice(0, 16)}`);
  if (fsSync.existsSync(path.join(destination, '.classtime-ready'))) return destination;
  if (building.has(destination)) return building.get(destination);
  const operation = (async () => {
    await fs.mkdir(cacheRoot, { recursive: true });
    if ((await fs.lstat(cacheRoot)).isSymbolicLink()) throw new Error('JDK 캐시 경로에 링크를 사용할 수 없습니다.');
    const temporary = await fs.mkdtemp(path.join(path.resolve(cacheRoot), 'jdk-copy-'));
    try {
      // A JDK folder that was itself copied out of this cache carries the marker: never copy it, write it fresh.
      const marker = path.join(root, '.classtime-ready');
      await fs.cp(root, temporary, { recursive: true, dereference: false,
        filter: async file => path.resolve(file) !== marker && !(await fs.lstat(file)).isSymbolicLink() });
      await fs.writeFile(path.join(temporary, '.classtime-ready'), digest, { flag: 'wx' });
      await fs.rename(temporary, destination); return destination;
    } finally {
      if (!path.resolve(temporary).startsWith(path.resolve(cacheRoot) + path.sep)) throw new Error('JDK 임시 경로 오류');
      await fs.rm(temporary, { recursive: true, force: true });
    }
  })();
  building.set(destination, operation);
  try { return await operation; } finally { building.delete(destination); }
}

/** A toolchain inside ClassTime's store is used in place; anything else goes through the JDK cache. */
function inStore(root, storeRoot) {
  return !!storeRoot && path.resolve(root).toLowerCase().startsWith(path.resolve(storeRoot).toLowerCase() + path.sep);
}

async function prepareRequest({ binary, args, cwd, jdk, roots, language = 'java', mode = 'batch', isolation = 'appcontainer', desktop = false, limit, cpuTimeMs = 0, memoryMb = 768, consoleCodePage = 0, helper, dbConnection }) {
  assertOfficialIsolation(isolation);
  assertOfficialDatabaseConnection(dbConnection,isolation);
  if (!['appcontainer', 'lowintegrity', 'job'].includes(isolation)) throw new Error('알 수 없는 실행 격리 방식입니다.');
  if (process.platform !== 'win32') throw new Error('Windows 실행 격리만 지원합니다.');
  if (!helper || !fsSync.existsSync(helper)) throw new Error('Windows 실행 격리 도우미가 없습니다. npm run build:sandbox를 실행하세요.');
  if (!LANGUAGES.has(language)) throw new Error('지원하지 않는 격리 실행 언어입니다.');
  const metadata = await createHostMetadata('ct-host-');
  const files = { metadata, request: path.join(metadata, 'request.json'), status: path.join(metadata, 'status.json'), cancel: path.join(metadata, 'cancel') };
  try {
    await fs.writeFile(files.request, JSON.stringify({ binary, args, cwd, language, mode, isolation, desktop: desktop === true, roots: roots || (jdk ? [jdk] : []),
      ownerPid: process.pid, timeLimitMs: limit, cpuTimeMs, memoryMb, cancelFile: files.cancel,
      ...(dbConnection ? { dbConnection } : {}),
      ...(Number.isInteger(consoleCodePage) && consoleCodePage > 0 ? { consoleCodePage } : {}) }), { flag: 'wx' });
    return files;
  } catch (error) { await cleanup(files); throw error; }
}
async function readStatus(files) {
  try { return JSON.parse((await require('./file-security.cjs').readRegularFile(files.status, 65536)).toString('utf8').replace(/^﻿/, '')); }
  catch { throw new Error('실행 격리 도우미가 정상 종료되지 않았습니다.'); }
}
async function recoverSandbox(helper) {
  if (process.platform !== 'win32' || !helper || !fsSync.existsSync(helper)) return;
  const result = await withSandboxHelper(helper, () => require('./runtime/process-runner.cjs').runBinary(helper, ['--recover'], os.tmpdir(), '', 30_000));
  if (result.exitCode !== 0 || result.error || result.timedOut) throw new Error('이전 Windows 격리 자원을 복구하지 못했습니다. 실행 도우미 또는 임시 폴더를 확인하세요.');
}
async function cleanup(files, helper) {
  if (!path.resolve(files.metadata).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('실행 메타데이터 경로 오류');
  const journal = path.join(files.metadata, 'recovery.jsonl');
  if (fsSync.existsSync(journal)) {
    await recoverSandbox(helper);
    if (fsSync.existsSync(journal)) throw new Error('격리 복구 기록을 보존했습니다. 자원 정리를 확인할 수 없습니다.');
  }
  await fs.rm(files.metadata, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
}
function translate(status, base = {}, requested = 'appcontainer') {
  if (!status.created) return { ...base, isolated: false, isolation: 'unknown', error: `Windows 격리 실행 실패: ${status.error}` };
  if ((status.isolation !== undefined && status.isolation !== requested) || (isOfficialGrading() && (status.isolation !== requested || status.jobDrained !== true))) {
    return { ...base, isolated: false, isolation: 'unknown', error: 'Windows 격리 실행 실패: 도우미의 격리 수준을 확인할 수 없습니다.' };
  }
  return { ...base, exitCode: status.exitCode, timedOut: status.timedOut === true, canceled: status.canceled === true,
    cpuLimited: status.cpuLimited === true, memoryLimited: status.memoryLimited === true, ownerExited: status.ownerExited === true,
    cpuMs: status.cpuMs ?? null, peakMemoryMb: status.peakMemoryMb ?? null, isolated: requested === 'appcontainer', isolation: requested, isolationConfirmed: status.isolation === requested };
}

async function runInSandbox({ binary, args, cwd, input, limit, signal, jdk, roots, language, mode, isolation, desktop, cpuTimeMs, helper, memoryMb = 768, consoleCodePage, dbConnection }) {
  const { canceledProcess } = require('./runtime/process-outcome.cjs');
  if (signal?.aborted) return canceledProcess();
  const files = await prepareRequest({ binary, args, cwd, jdk, roots, language, mode, isolation, desktop, limit, cpuTimeMs, memoryMb, consoleCodePage, helper, dbConnection });
  const abort = () => { try { fsSync.writeFileSync(files.cancel, 'cancel'); } catch {} };
  try {
    if (signal?.aborted) return canceledProcess();
    signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort();
    const result = await withSandboxHelper(helper, () => require('./runtime/process-runner.cjs').runBinary(helper, [files.request, files.status], files.metadata, input, limit + 15000, undefined, abort));
    return translate(await readStatus(files), result, isolation ?? 'appcontainer');
  } finally {
    signal?.removeEventListener('abort', abort);
    await cleanup(files, helper);
  }
}

/**
 * Interactive run: returns live streams immediately. `result` resolves when the program
 * ends (normally, stopped, CPU limit or the wall-clock cap). Output limiting and idle
 * detection are the caller's job, because only the caller sees the streams.
 */
async function spawnInSandbox({ binary, args, cwd, roots, language, cpuTimeMs = 10_000, wallLimitMs = 2 * 60 * 60_000, memoryMb = 768, isolation = 'appcontainer', consoleCodePage, helper }) {
  const files = await prepareRequest({ binary, args, cwd, roots, language, mode: 'interactive', isolation, limit: wallLimitMs, cpuTimeMs, memoryMb, consoleCodePage, helper });
  let child;
  try {
    child = spawn(helper, [files.request, files.status], { cwd: files.metadata, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: inheritedEnvironment() });
  } catch (error) { await cleanup(files); throw error; }
  child.stdin.on('error', () => {});
  const stop = () => { try { fsSync.writeFileSync(files.cancel, 'cancel'); } catch {} };
  const result = new Promise(resolve => {
    let spawnError = null;
    child.on('error', error => { spawnError = error.message; });
    child.on('close', async code => {
      let outcome;
      try { outcome = translate(await readStatus(files), { helperExitCode: code }, isolation); }
      catch (error) { outcome = { exitCode: -1, error: spawnError || error.message }; }
      finally { await cleanup(files, helper).catch(() => {}); }
      resolve(outcome);
    });
  });
  return { stdin: child.stdin, stdout: child.stdout, stderr: child.stderr, stop, result };
}

module.exports = { sandboxJdk, runInSandbox, spawnInSandbox, inStore, recoverSandbox };

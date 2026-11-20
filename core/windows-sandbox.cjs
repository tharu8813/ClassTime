'use strict';
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const building = new Map();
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
      await fs.cp(root, temporary, { recursive: true, dereference: false, filter: async file => !(await fs.lstat(file)).isSymbolicLink() });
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
async function runInSandbox({ binary, args, cwd, input, limit, signal, jdk, helper, memoryMb = 768 }) {
  if (process.platform !== 'win32') throw new Error('Windows 실행 격리만 지원합니다.');
  if (!helper || !fsSync.existsSync(helper)) throw new Error('Windows 실행 격리 도우미가 없습니다. npm run build:sandbox를 실행하세요.');
  const metadata = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-host-'));
  const requestPath = path.join(metadata, 'request.json'), statusPath = path.join(metadata, 'status.json'), cancelFile = path.join(metadata, 'cancel');
  const abort = () => { try { fsSync.writeFileSync(cancelFile, 'cancel'); } catch {} };
  try {
    await fs.writeFile(requestPath, JSON.stringify({ binary, args, cwd, jdk, timeLimitMs: limit, memoryMb, cancelFile }));
    signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort();
    const result = await require('./multi-runner.cjs').runBinary(helper, [requestPath, statusPath], metadata, input, limit + 15000, undefined, abort);
    let status;
    try { status = JSON.parse((await fs.readFile(statusPath, 'utf8')).replace(/^\uFEFF/, '')); } catch { throw new Error('실행 격리 도우미가 정상 종료되지 않았습니다.'); }
    if (!status.created) return { ...result, error: `Windows 격리 실행 실패: ${status.error}` };
    return { ...result, exitCode: status.exitCode, timedOut: status.timedOut === true, canceled: status.canceled === true, isolated: true };
  } finally {
    signal?.removeEventListener('abort', abort);
    if (!path.resolve(metadata).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('실행 메타데이터 경로 오류');
    await fs.rm(metadata, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
}
module.exports = { sandboxJdk, runInSandbox };

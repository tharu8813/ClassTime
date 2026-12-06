'use strict';
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
async function writeAtomic(filename, data) {
  await fs.mkdir(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${randomUUID()}.tmp`;
  try {
    const file = await fs.open(temporary, 'wx');
    try { await file.writeFile(data); await file.sync(); } finally { await file.close(); }
    await fs.rename(temporary, filename);
  } finally { await fs.rm(temporary, { force: true }); }
}
// A lock left behind by a crash, power loss or a removed USB drive must not block every
// later save. It is reclaimed only when its owner is provably gone (same PC, dead PID)
// or when it is older than any real save can take. Unreadable fresh locks stay conflicts.
const LOCK_STALE_MS = 15 * 60_000;
function readLockOwner(text) {
  try {
    const owner = JSON.parse(text);
    if (owner && Number.isSafeInteger(owner.pid) && owner.pid > 0 && typeof owner.host === 'string') return owner;
  } catch { /* plain or empty lock left by an older ClassTime */ }
  return null;
}
function ownerAlive(owner) {
  if (!owner || owner.host !== os.hostname()) return null;
  try { process.kill(owner.pid, 0); return true; }
  catch (error) { return error.code === 'EPERM'; }
}
async function lockIsStale(lock) {
  let stat;
  try { stat = await fs.stat(lock); } catch { return false; }
  // A live PID is not proof of a live writer: Windows reuses PIDs, so a crashed save that
  // left a lock can later look "owned" by an unrelated long-running process. Past the stale
  // window the lock is reclaimed regardless of the PID it names.
  if (Date.now() - stat.mtimeMs > LOCK_STALE_MS) return true;
  let owner = null;
  try { owner = readLockOwner(await fs.readFile(lock, 'utf8')); } catch { /* unreadable */ }
  if (owner?.host === os.hostname()) return ownerAlive(owner) === false;
  return false;
}
function conflictError() {
  const conflict = new Error('다른 작업이 파일을 저장 중이거나 이전 저장 잠금이 남아 있습니다.');
  conflict.code = 'CLASSTIME_FILE_CONFLICT';
  return conflict;
}
async function acquireLock(lock) {
  const token = randomUUID();
  const owner = JSON.stringify({ pid: process.pid, host: os.hostname(), at: Date.now(), token });
  for (let attempt = 0; attempt < 2; attempt++) {
    let handle;
    try { handle = await fs.open(lock, 'wx', 0o600); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (attempt === 0 && await lockIsStale(lock)) { await fs.rm(lock, { force: true }).catch(() => {}); continue; }
      throw conflictError();
    }
    try { await handle.writeFile(owner); await handle.sync(); }
    catch (error) { await handle.close().catch(() => {}); await fs.rm(lock, { force: true }).catch(() => {}); throw error; }
    await handle.close();
    return token;
  }
  throw conflictError();
}
// Remove only this writer's lock: a stale takeover may already have installed another one.
async function releaseLock(lock, token) {
  try {
    const owner = readLockOwner(await fs.readFile(lock, 'utf8'));
    if (owner?.token === token) await fs.rm(lock, { force: true });
  } catch { /* already removed or unreadable */ }
}
// Compare the actual bytes while holding an exclusive, short-lived sidecar lock.
// This coordinates cooperating ClassTime writers, not arbitrary external programs.
const fingerprint = data => createHash('sha256').update(data).digest('hex');
async function writeIfUnchanged(filename, data, expected, write = writeAtomic) {
  const target = path.resolve(filename);
  const lock = target + '.ct-write-lock';
  const token = await acquireLock(lock);
  try {
    const stat = await fs.lstat(target);
    // Do not replace symbolic links, device files or a replaced oversized file.
    if (!stat.isFile() || stat.size > 512 * 1024 * 1024 || fingerprint(await fs.readFile(target)) !== expected) {
      const conflict = new Error('다른 작업에서 파일이 변경되었습니다. 복구 사본을 보존한 뒤 다시 열어 주세요.');
      conflict.code = 'CLASSTIME_FILE_CONFLICT'; throw conflict;
    }
    await write(target, data);
    return fingerprint(data);
  } finally {
    // Cleanup failure must not turn a successful replacement into a failed save.
    await releaseLock(lock, token);
  }
}
module.exports = { writeAtomic, writeIfUnchanged, fingerprint, LOCK_STALE_MS };

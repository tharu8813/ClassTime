'use strict';
// An exclusive cooperative edit lease next to the actual file, visible to other ClassTime processes.
// Never remove a lock just because its PID is absent: a shared drive may be used by another PC.
// A leftover lock can be released only when this PC's own app data proves who made it (findAbandoned)
// and the user agrees. The lock file itself never names the PC, and its format is unchanged.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function canonicalFile(filename) {
  const canonical = fs.realpathSync.native(path.resolve(filename));
  const stat = fs.statSync(canonical, { bigint: true });
  if (!stat.isFile() || stat.nlink > 1n) throw new Error('일반 워크스페이스 파일을 선택하세요. 여러 하드 링크로 연결된 파일은 보호할 수 없습니다.');
  // dev/ino detect replacement even when a new file has the same path, ID and revision.
  return { target: canonical, identity: [stat.dev, stat.ino, stat.birthtimeNs].join(':') };
}
const keyOf = filename => process.platform === 'win32' ? filename.toLowerCase() : filename;
function conflict(lock) {
  const error = new Error('다른 교사 프로그램에서 사용 중이거나 이전 종료의 편집 잠금이 남아 있습니다. 모든 PC에서 이 파일을 닫았는지 확인하세요. 파일 메뉴의 [편집 잠금 파일 복구]에서 새 사본을 만들 수 있습니다. 잠금: ' + lock);
  error.code = 'CLASSTIME_WORKSPACE_LOCKED';
  return error;
}
function readSmallJson(filename) {
  try {
    const stat = fs.lstatSync(filename);
    return stat.isFile() && !stat.isSymbolicLink() && stat.size <= 4096 ? JSON.parse(fs.readFileSync(filename, 'utf8')) : null;
  } catch { return null; }
}
const tokenOf = lock => readSmallJson(lock)?.token;
const owns = lease => tokenOf(lease.lock) === lease.token;
const targetHash = target => createHash('sha256').update(keyOf(target)).digest('hex');
/** True only on proof. A reused PID or a process we may not inspect counts as still running. */
function processEnded({ pid, uptime }) {
  if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isFinite(uptime)) return false;
  // Uptime, unlike the clock, never jumps: a smaller value means that Windows was restarted since.
  if (os.uptime() < uptime) return true;
  try { process.kill(pid, 0); return false; }
  catch (error) { return error.code === 'ESRCH'; }
}
class WorkspaceEditLocks {
  /** recordDir: a folder in this PC's app data. Without it, leftover locks are never releasable. */
  constructor({ recordDir = null } = {}) { this.leases = new Map(); this.recordDir = recordDir; }
  recordFile(token) { return path.join(this.recordDir, token + '.json'); }
  remember({ target, token }) {
    if (!this.recordDir) return;
    // Losing this record only means that the lock cannot be released from the app later.
    try {
      fs.mkdirSync(this.recordDir, { recursive: true });
      fs.writeFileSync(this.recordFile(token), JSON.stringify({ version: 1, target: targetHash(target),
        host: os.hostname(), pid: process.pid, uptime: os.uptime() }), { flag: 'wx', mode: 0o600 });
    } catch {}
  }
  forget(token) { if (this.recordDir) { try { fs.unlinkSync(this.recordFile(token)); } catch {} } }
  /** The leftover lock of an app that ran on this PC and has certainly ended, or null. Changes nothing. */
  findAbandoned(filename) {
    if (!this.recordDir) return null;
    const { target } = canonicalFile(filename), lock = target + '.ct-edit-lock';
    if (this.leases.has(keyOf(target))) return null;
    const token = tokenOf(lock);
    if (typeof token !== 'string' || !UUID.test(token)) return null;
    const record = readSmallJson(this.recordFile(token));
    // Roaming profiles share app data between PCs, so the PC name is compared as well.
    if (record?.version !== 1 || record.host !== os.hostname() || record.target !== targetHash(target) || !processEnded(record)) return null;
    return { target, lock, token };
  }
  /** Call after the user agreed. Checks everything again; another window may have taken the file meanwhile. */
  releaseAbandoned(found) {
    const current = this.findAbandoned(found.target);
    if (!current || current.token !== found.token) throw conflict(found.lock);
    // Move it aside first, so a lock that was replaced at this very moment is put back, not deleted.
    const aside = current.lock + '.' + randomUUID();
    try { fs.renameSync(current.lock, aside); }
    catch (error) { if (error.code === 'ENOENT') throw conflict(current.lock); throw error; }
    if (tokenOf(aside) !== current.token) {
      try { fs.linkSync(aside, current.lock); fs.unlinkSync(aside); }
      catch (error) { if (error.code !== 'EEXIST') fs.renameSync(aside, current.lock); }
      throw conflict(current.lock);
    }
    fs.unlinkSync(aside);
    this.forget(current.token);
  }
  acquire(filename) {
    const { target, identity } = canonicalFile(filename), key = keyOf(target), lock = target + '.ct-edit-lock';
    const held = this.leases.get(key);
    if (held) {
      if (!owns(held) || held.identity !== identity) throw conflict(lock);
      return { target, fresh: false };
    }
    this.reserve(target, identity);
    return { target, fresh: true };
  }
  reserve(target, identity) {
    const key = keyOf(target), lock = target + '.ct-edit-lock';
    if (this.leases.has(key)) throw conflict(lock);
    const token = randomUUID();
    let fd;
    try { fd = fs.openSync(lock, 'wx', 0o600); }
    catch (error) { if (error.code === 'EEXIST') throw conflict(lock); throw error; }
    try {
      fs.writeFileSync(fd, JSON.stringify({ version: 1, token, pid: process.pid, openedAt: new Date().toISOString() }));
      fs.fsyncSync(fd);
    } catch (error) {
      try { fs.closeSync(fd); } finally { try { fs.unlinkSync(lock); } catch {} }
      throw error;
    }
    fs.closeSync(fd);
    const lease = { target, lock, token, identity };
    this.leases.set(key, lease);
    this.remember(lease);
    return lease;
  }
  create(filename, initialize) {
    // Reserve the canonical destination before making a file visible. Failed initialization
    // must not delete an unrelated replacement, and stale locks must not leave empty files.
    const resolved = path.resolve(filename);
    const target = path.join(fs.realpathSync.native(path.dirname(resolved)), path.basename(resolved));
    try {
      fs.lstatSync(target);
      throw Object.assign(new Error('이미 존재하는 워크스페이스입니다.'), { code: 'EEXIST' });
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const lease = this.reserve(target, null);
    let fd, created = false;
    try {
      fd = fs.openSync(target, 'wx', 0o600);
      const stat = fs.fstatSync(fd, { bigint: true });
      lease.identity = [stat.dev, stat.ino, stat.birthtimeNs].join(':');
      created = true;
      fs.closeSync(fd); fd = undefined;
      this.assertOwned(target);
      const value = initialize(target);
      this.assertOwned(target);
      return { target, value };
    } catch (error) {
      try { if (fd !== undefined) fs.closeSync(fd); } catch {}
      if (created) {
        try { this.assertOwned(target); fs.unlinkSync(target); } catch { /* never delete a replacement */ }
      }
      this.release(target);
      throw error;
    }
  }
  assertOwned(filename) {
    const { target, identity } = canonicalFile(filename), lease = this.leases.get(keyOf(target));
    if (!lease || !owns(lease) || lease.identity !== identity) throw conflict(target + '.ct-edit-lock');
    return target;
  }
  release(filename) {
    // The file may have been removed; use the canonical path recorded at acquisition.
    const key = keyOf(filename), lease = this.leases.get(key);
    if (!lease) return;
    this.leases.delete(key);
    // Keep the record if the lock could not be removed (e.g. the drive is gone), so it stays releasable.
    if (owns(lease)) { try { fs.unlinkSync(lease.lock); this.forget(lease.token); } catch {} }
  }
  close() {
    for (const lease of this.leases.values()) this.release(lease.target);
  }
}
module.exports = { WorkspaceEditLocks };

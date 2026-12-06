'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash, randomUUID } = require('node:crypto');

function directory(dirname) {
  try { fs.mkdirSync(dirname, { recursive: true }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  const stat = fs.lstatSync(dirname);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('작업 폴더가 일반 디렉터리가 아닙니다.');
}
function workspaceBackupRoot(dataDirectory) {
  return path.join(dataDirectory || path.join(os.tmpdir(), 'ClassTime'), 'workspace-backups');
}
function workspaceBackupDirectory(filename, dataDirectory) {
  const root = workspaceBackupRoot(dataDirectory);
  let resolved = path.resolve(filename);
  try { resolved = fs.realpathSync.native(resolved); } catch { /* a missing original still has a usable path */ }
  if (process.platform === 'win32') resolved = resolved.toLowerCase();
  const id = createHash('sha256').update(resolved).digest('hex');
  return path.join(root, id);
}
function backupPath(filename, backupDirectory, { automatic = false, workspaceId } = {}) {
  const root = path.resolve(backupDirectory || `${filename}.backups`);
  directory(root);
  const prefix = automatic ? `auto-${backupGroup(workspaceId)}-` : 'b-';
  return path.join(root, `${prefix}${Date.now().toString(36)}-${randomUUID().slice(0, 8)}.classworkspace`);
}
function backupGroup(workspaceId) {
  if (typeof workspaceId !== 'string' || !workspaceId) throw new Error('워크스페이스 백업 식별 정보 오류');
  return createHash('sha256').update(workspaceId).digest('hex').slice(0, 32);
}
function automaticBackups(directory, workspaceId) {
  const prefix = 'auto-' + backupGroup(workspaceId) + '-';
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    if (!entry.isFile() || !entry.name.startsWith(prefix)) return [];
    const match = /^([0-9a-z]+)-[0-9a-f]{8}\.classworkspace$/.exec(entry.name.slice(prefix.length));
    if (!match) return [];
    const time = parseInt(match[1], 36);
    if (!Number.isSafeInteger(time) || time < 0 || time > 8.64e15) return [];
    return [{ path: path.join(directory, entry.name), time }];
  }).sort((a, b) => b.time - a.time || b.path.localeCompare(a.path));
}
function fileDigest(filename) {
  const fd = fs.openSync(filename, 'r');
  try {
    const before = fs.fstatSync(fd);
    const digest = createHash('sha256'), buffer = Buffer.allocUnsafe(1024 * 1024);
    let n;
    while ((n = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) digest.update(buffer.subarray(0, n));
    const after = fs.fstatSync(fd);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) throw new Error('백업 파일이 변경되었습니다.');
    return digest.digest('hex');
  } finally { fs.closeSync(fd); }
}
function findIdenticalAutomaticBackup(temporary, workspaceId, directory = path.dirname(temporary)) {
  const latest = automaticBackups(directory, workspaceId)[0];
  if (!latest) return null;
  try {
    // A validated new snapshot may be replaced only by a byte-identical complete snapshot.
    const existing = fs.lstatSync(latest.path);
    if (!existing.isFile() || existing.isSymbolicLink() || existing.size !== fs.statSync(temporary).size) return null;
    return fileDigest(latest.path) === fileDigest(temporary) ? latest.path : null;
  } catch { return null; }
}
function pruneAutomaticBackups(newest, workspaceId) {
  const entries = automaticBackups(path.dirname(newest), workspaceId);
  // Keep 16 most recent plus up to 14 different UTC days outside that group.
  // Existing user-selected, pre-mutation, and older b-* backups are deliberately untouched.
  const keep = new Set(entries.slice(0, 16).map(entry => entry.path));
  keep.add(newest);
  const days = new Set(entries.slice(0, 16).map(entry => new Date(entry.time).toISOString().slice(0, 10)));
  let daily = 0;
  for (const entry of entries.slice(16)) {
    const day = new Date(entry.time).toISOString().slice(0, 10);
    if (days.has(day) || daily >= 14 || keep.has(entry.path)) continue;
    days.add(day); keep.add(entry.path); daily++;
  }
  for (const entry of entries) if (!keep.has(entry.path)) {
    try { fs.unlinkSync(entry.path); } catch { /* another writer or a locked file: leave it */ }
  }
}
module.exports = { workspaceBackupRoot, workspaceBackupDirectory, backupPath, findIdenticalAutomaticBackup, pruneAutomaticBackups };

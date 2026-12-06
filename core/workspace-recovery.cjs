'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { WorkspaceStore } = require('./workspace-store.cjs');
const { snapshotWorkspaceDatabase } = require('./workspace-database.cjs');
const { workspaceBackupRoot } = require('./workspace-files.cjs');
const BACKUP_NAME = /^(?:b-|auto-[a-f0-9]{32}-)[0-9a-z]+-[a-f0-9]{8}\.classworkspace$/;
const MAX_LIST = 100;
function regularDirectory(dir) {
  try { const stat = fs.lstatSync(dir); return stat.isDirectory() && !stat.isSymbolicLink(); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
function fileStamp(filename) {
  const stat = fs.lstatSync(filename, { bigint: true });
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('일반 백업 파일이 아닙니다.');
  return { stamp: [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':'), size: Number(stat.size), time: Number(stat.mtimeMs) };
}
function listLocalBackups(userData) {
  const root = workspaceBackupRoot(userData);
  if (!regularDirectory(root)) return { entries: [], omitted: 0, root };
  const candidates = [];
  for (const folder of fs.readdirSync(root, { withFileTypes: true })) {
    if (!folder.isDirectory() || !/^[a-f0-9]{64}$/.test(folder.name)) continue;
    const directory = path.join(root, folder.name);
    try {
      if (!regularDirectory(directory)) continue;
      for (const file of fs.readdirSync(directory, { withFileTypes: true })) {
        if (!file.isFile() || !BACKUP_NAME.test(file.name)) continue;
        const source = path.join(directory, file.name);
        try { candidates.push({ source, ...fileStamp(source), automatic: file.name.startsWith('auto-') }); } catch {}
      }
    } catch { /* continue with other folders */ }
  }
  candidates.sort((a, b) => b.time - a.time || a.source.localeCompare(b.source));
  const entries = candidates.slice(0, MAX_LIST).map(item => {
    const entry = { ...item, id: randomUUID(), valid: false };
    try {
      const db = new WorkspaceStore(item.source);
      try {
        const saved = db.load();
        if (fileStamp(item.source).stamp !== item.stamp) return entry;
        return { ...entry, valid: true, title: saved.workspace.title, workspaceId: saved.workspace.id, revision: saved.revision };
      } finally { db.close(); }
    } catch { return entry; }
  });
  return { entries, omitted: Math.max(0, candidates.length - entries.length), root };
}
function restoreLocalBackup(entry, destination) {
  if (!entry?.valid || !entry.source || !entry.stamp) throw new Error('복원할 백업을 다시 선택하세요.');
  if (!regularDirectory(path.dirname(entry.source)) || fileStamp(entry.source).stamp !== entry.stamp) throw new Error('선택한 백업이 변경되었습니다. 목록을 다시 열어 주세요.');
  const target = path.resolve(destination);
  try { fs.lstatSync(target); throw new Error('이미 존재하는 파일입니다. 새 복원 파일 이름을 선택하세요.'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const staging = fs.mkdtempSync(path.join(path.dirname(target), '.ct-recovery-'));
  const staged = path.join(staging, 'restore.classworkspace');
  try {
    const db = new WorkspaceStore(entry.source);
    try {
      if (db.pendingLegacyGrades()) throw new Error('이전 성적 DB가 이관되지 않은 백업입니다.');
      snapshotWorkspaceDatabase(db.db, staged);
    } finally { db.close(); }
    if (fileStamp(entry.source).stamp !== entry.stamp) throw new Error('복원하는 동안 백업이 변경되었습니다.');
    const check = new WorkspaceStore(staged);
    try {
      check.validateIntegrity();
      const saved = check.load();
      if (saved.workspace.id !== entry.workspaceId || saved.revision !== entry.revision) throw new Error('복원할 저장본이 변경되었습니다.');
    } finally { check.close(); }
    const fd = fs.openSync(staged, 'r+');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.linkSync(staged, target);
    return target;
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
}
module.exports = { listLocalBackups, restoreLocalBackup };

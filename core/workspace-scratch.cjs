'use strict';
// Temporary plaintext snapshots belong in a dedicated application-data directory.
// Never infer that an old directory is safe to delete from its age or PID.
const fs = require('node:fs');
const path = require('node:path');
const MANAGED = /^(?:\.classtime-backup-|\.ct-incremental-)[a-zA-Z0-9]{6}$/;
function regularDirectory(directory) {
  try {
    const stat = fs.lstatSync(directory);
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
function scratchRoot(userData, create = false) {
  if (!userData) throw new Error('앱 데이터 저장 위치를 확인할 수 없습니다.');
  const parent = path.resolve(userData), root = path.join(parent, 'workspace-scratch');
  if (create) fs.mkdirSync(parent, { recursive: true });
  if (!regularDirectory(parent)) throw new Error('앱 데이터 폴더를 확인할 수 없습니다.');
  if (create) {
    try { fs.mkdirSync(root, { mode: 0o700 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  if (fs.existsSync(root) && !regularDirectory(root)) throw new Error('임시 파일 폴더가 일반 폴더가 아닙니다.');
  return root;
}
function listScratch(userData) {
  const root = scratchRoot(userData, true), legacyRoot = path.resolve(userData);
  const entries = [];
  let skipped = 0;
  for (const [directory, legacy] of [[root, false], [legacyRoot, true]]) {
    for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
      if (!MANAGED.test(item.name)) continue;
      const filename = path.join(directory, item.name);
      try {
        if (!item.isDirectory() || !regularDirectory(filename)) { skipped++; continue; }
        const stat = fs.lstatSync(filename);
        // Only inspect the immediate directory; never walk links or enumerate student content.
        entries.push({ name: item.name, legacy, modifiedAt: stat.mtimeMs });
      } catch { skipped++; }
    }
  }
  entries.sort((a,b) => b.modifiedAt - a.modifiedAt || a.name.localeCompare(b.name));
  return { root, legacyRoot, entries: entries.slice(0,100), omitted: Math.max(0,entries.length-100), skipped };
}
module.exports = { scratchRoot, listScratch };

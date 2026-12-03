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
function workspaceBackupDirectory(filename, dataDirectory) {
  const root = dataDirectory || path.join(os.tmpdir(), 'ClassTime');
  const id = createHash('sha256').update(path.resolve(filename)).digest('hex');
  return path.join(root, 'workspace-backups', id);
}
function backupPath(filename, backupDirectory) {
  const root = path.resolve(backupDirectory || `${filename}.backups`);
  directory(root);
  return path.join(root, `b-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}.classworkspace`);
}
module.exports = { workspaceBackupDirectory, backupPath };

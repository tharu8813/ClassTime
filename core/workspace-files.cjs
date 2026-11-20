'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { normalizeWorkspace } = require('./workspace.cjs');

function directory(dirname) {
  try { fs.mkdirSync(dirname); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  const stat = fs.lstatSync(dirname);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('작업 폴더가 일반 디렉터리가 아닙니다.');
}
function sourceRoot(filename) {
  const root = path.resolve(`${filename}.files`);
  directory(root); return root;
}
function materialize(filename, workspace, revision, digest) {
  workspace = normalizeWorkspace(workspace);
  if (!Number.isSafeInteger(revision) || revision < 1 || !/^[a-f0-9]{64}$/.test(digest)) throw new Error('저장본 식별 오류');
  const root = sourceRoot(filename), target = path.join(root, `${revision}-${digest}`);
  const files = [];
  for (const lesson of workspace.lessons) for (const problem of lesson.problems) for (const file of problem.files) {
    files.push({ id: file.id, path: `${lesson.id}/${problem.id}/${file.path}`, readOnly: file.readOnly,
      hash: createHash('sha256').update(file.content).digest('hex') });
  }
  const manifest = JSON.stringify({ workspaceId: workspace.id, revision, digest, files }, null, 2);
  if (fs.existsSync(target)) {
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('소스 저장본 경로가 올바르지 않습니다.');
    // A failed transaction may have left the same immutable snapshot behind.
    const manifestPath = path.join(target, 'manifest.json');
    if (fs.lstatSync(manifestPath).isSymbolicLink() || fs.statSync(manifestPath).size > 5_000_000 || fs.readFileSync(manifestPath, 'utf8') !== manifest) throw new Error('소스 저장본이 손상되었습니다.');
    for (const entry of files) {
      const segments = entry.path.split('/'); let current = target;
      for (const part of segments) {
        current = path.join(current, part);
        if (fs.lstatSync(current).isSymbolicLink()) throw new Error('소스 저장본 링크는 허용되지 않습니다.');
      }
      if (createHash('sha256').update(fs.readFileSync(current)).digest('hex') !== entry.hash) throw new Error('소스 저장본이 손상되었습니다.');
    }
    return target;
  }
  const staging = fs.mkdtempSync(path.join(root, 'pending-'));
  try {
    for (const lesson of workspace.lessons) for (const problem of lesson.problems) for (const file of problem.files) {
      const relative = `${lesson.id}/${problem.id}/${file.path}`;
      const destination = path.join(staging, ...relative.split('/'));
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      const handle = fs.openSync(destination, 'wx');
      try { fs.writeFileSync(handle, file.content, 'utf8'); fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
    }
    fs.writeFileSync(path.join(staging, 'manifest.json'), manifest, { flag: 'wx' });
    fs.renameSync(staging, target);
    return target;
  } finally {
    if (!path.resolve(staging).startsWith(root + path.sep)) throw new Error('임시 작업 경로 오류');
    fs.rmSync(staging, { recursive: true, force: true });
  }
}
function backupPath(filename, backupDirectory) {
  const root = path.resolve(backupDirectory || `${filename}.backups`);
  directory(root);
  return path.join(root, `b-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}.classworkspace`);
}
module.exports = { materialize, backupPath };

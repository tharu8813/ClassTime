'use strict';
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { validSourcePath } = require('./workspace.cjs');

const key = value => process.platform === 'win32' ? value.toLowerCase() : value;
function sameObject(a, b) { return a.dev === b.dev && a.ino === b.ino; }
function inside(root, target) {
  const relative = path.relative(key(root), key(target));
  return !!relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}
async function info(filename) {
  try { return await fs.lstat(filename); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
// Read through one handle; validate the opened file and enforce a real byte cap
// even when its size changes after the initial stat. Refuse links and special files.
async function readRegularFile(filename, maxBytes) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error('파일 크기 제한 오류');
  const first = await fs.lstat(filename);
  if (!first.isFile() || first.isSymbolicLink()) throw new Error('일반 파일을 선택하세요.');
  if (first.size > maxBytes) throw new Error('파일 크기 제한 초과: 허용된 크기를 초과합니다.');
  const flags = constants.O_RDONLY | (process.platform === 'win32' ? 0 : (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  const handle = await fs.open(filename, flags);
  try {
    const opened = await handle.stat(), current = await fs.lstat(filename);
    if (!opened.isFile() || !current.isFile() || current.isSymbolicLink() || !sameObject(first, opened) || !sameObject(opened, current))
      throw new Error('파일이 바뀌었습니다. 다시 선택하세요.');
    if (opened.size > maxBytes) throw new Error('파일 크기 제한 초과: 허용된 크기를 초과합니다.');
    const chunks = []; let size = 0;
    for (;;) {
      const chunk = Buffer.allocUnsafe(Math.min(65536, maxBytes - size + 1));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (!bytesRead) break;
      size += bytesRead;
      if (size > maxBytes) throw new Error('파일 크기 제한 초과: 허용된 크기를 초과합니다.');
      chunks.push(chunk.subarray(0, bytesRead));
    }
    const after = await handle.stat();
    if (after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || size !== after.size)
      throw new Error('읽는 동안 파일이 바뀌었습니다. 다시 선택하세요.');
    return Buffer.concat(chunks, size);
  } finally { await handle.close(); }
}
// Only traverse ordinary directories in a project; never create directories
// recursively through an IDE-created junction or symlink. Not a race-proof OS
// handle-relative open: a concurrent hostile local process can still replace paths.
async function projectPath(root, relative, { directory = false } = {}) {
  if (!validSourcePath(relative)) throw new Error('프로젝트 파일 경로 오류');
  const base = path.resolve(root);
  const original = await fs.lstat(base);
  if (!original.isDirectory() || original.isSymbolicLink()) throw new Error('프로젝트 루트는 일반 폴더여야 합니다.');
  const canonical = await fs.realpath(base);
  const parts = relative.split('/');
  let parent = base;
  for (const part of parts.slice(0, directory ? parts.length : -1)) {
    const next = path.join(parent, part);
    let stat = await info(next);
    if (!stat) { await fs.mkdir(next).catch(error => { if (error.code !== 'EEXIST') throw error; }); stat = await fs.lstat(next); }
    if (!stat.isDirectory() || stat.isSymbolicLink() || !inside(canonical, await fs.realpath(next)))
      throw new Error('프로젝트 폴더의 링크 또는 외부 경로를 사용할 수 없습니다.');
    parent = next;
  }
  if (directory) return parent;
  const target = path.join(parent, parts.at(-1));
  const stat = await info(target);
  if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1 || !inside(canonical, await fs.realpath(target))))
    throw new Error('프로젝트 파일의 링크 또는 외부 경로를 사용할 수 없습니다.');
  if (key(await fs.realpath(base)) !== key(canonical) || !sameObject(original, await fs.lstat(base)))
    throw new Error('프로젝트 폴더가 바뀌었습니다.');
  return target;
}
module.exports = { readRegularFile, projectPath };

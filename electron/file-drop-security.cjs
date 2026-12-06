'use strict';
const path = require('node:path');
const fs = require('node:fs/promises');
// The preload provides paths only from trusted native drop events. The main
// process still independently checks their type and rejects device/stream paths.
async function validateDroppedPaths(paths, { role, platform = process.platform, stat = fs.lstat } = {}) {
  if (!Array.isArray(paths) || !paths.length || paths.length > (role === 'student' ? 1 : 100))
    throw new Error('수업·워크스페이스 또는 제출 파일 개수를 확인하세요.');
  const syntax = platform === 'win32' ? path.win32 : path.posix;
  for (const filename of paths) {
    if (typeof filename !== 'string' || !filename || filename.length > 32767 || /[\x00-\x1f]/.test(filename) || !syntax.isAbsolute(filename))
      throw new Error('올바른 파일 경로가 아닙니다.');
    // Never send a renderer-provided device, pipe or alternate stream to fs.
    // Ordinary network shares remain available through the native file picker.
    if (platform === 'win32' && (!/^[A-Za-z]:[\\/]/.test(filename) || filename.slice(2).includes(':')))
      throw new Error('로컬 일반 파일만 놓을 수 있습니다. 네트워크 파일은 파일 열기를 사용하세요.');
    const ext = syntax.extname(filename).toLowerCase();
    if (!(role === 'student' ? ['.classtime'] : ['.classworkspace','.classresult']).includes(ext))
      throw new Error('지원하지 않는 파일 형식입니다.');
    const info = await stat(filename);
    if (!info.isFile() || info.isSymbolicLink?.()) throw new Error('일반 파일만 놓을 수 있습니다.');
  }
  if (role !== 'student' && paths.some(p => syntax.extname(p).toLowerCase() === '.classworkspace') && paths.length !== 1)
    throw new Error('워크스페이스는 한 개씩 놓아 주세요.');
  return paths;
}
module.exports = { validateDroppedPaths };

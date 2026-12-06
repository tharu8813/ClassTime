'use strict';
// Publish verified staged files without overwriting an existing destination.
// Prefer atomic hard-link publication; FAT/exFAT and some removable/network filesystems
// do not support links. The exclusive-copy fallback is NOT atomic across a power loss.
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const unsupported = new Set(['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EPERM']);
const identity = stat => [stat.dev, stat.ino, stat.birthtimeNs].join(':');
const sameFile = (filename, expected) => {
  try { const stat = fs.lstatSync(filename, { bigint: true }); return stat.isFile() && identity(stat) === expected; }
  catch { return false; }
};
function publishNewFile(staged, target, { link = fs.linkSync, write = fs.writeSync } = {}) {
  const input = fs.openSync(staged, 'r+');
  try {
    const before = fs.fstatSync(input, { bigint: true });
    if (!before.isFile() || before.size < 1n || before.size > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('백업 원본 파일 크기 또는 형식 오류');
    fs.fsyncSync(input);
    try { link(staged, target); return 'link'; }
    catch (error) { if (!unsupported.has(error.code)) throw error; }
    // Reserve the final name exclusively. Never use rename-over-existing or ordinary copy.
    // If interrupted by an OS crash/unplug, an incomplete *new* file can remain; callers
    // validate formats/hashes before restoring it. Existing backups are never overwritten.
    let output, owned, completed = false;
    try {
      output = fs.openSync(target, 'wx+', 0o600);
      owned = identity(fs.fstatSync(output, { bigint: true }));
      const bytes = Buffer.allocUnsafe(1024 * 1024);
      const original = createHash('sha256'), copied = createHash('sha256');
      const size = Number(before.size);
      let offset = 0;
      while (offset < size) {
        const n = fs.readSync(input, bytes, 0, Math.min(bytes.length, size - offset), offset);
        if (!n) throw new Error('백업 원본이 복사 중 변경되었습니다.');
        original.update(bytes.subarray(0, n));
        let written = 0;
        while (written < n) {
          const count = write(output, bytes, written, n - written, offset + written);
          if (!count) throw new Error('백업 파일 쓰기에 실패했습니다.');
          written += count;
        }
        offset += n;
      }
      fs.fsyncSync(output);
      offset = 0;
      while (offset < size) {
        const n = fs.readSync(output, bytes, 0, Math.min(bytes.length, size - offset), offset);
        if (!n) throw new Error('복사한 백업을 읽을 수 없습니다.');
        copied.update(bytes.subarray(0, n)); offset += n;
      }
      const after = fs.fstatSync(input, { bigint: true });
      if (after.size !== before.size || after.mtimeNs !== before.mtimeNs ||
          fs.fstatSync(output, { bigint: true }).size !== before.size ||
          original.digest('hex') !== copied.digest('hex') || !sameFile(target, owned)) {
        throw new Error('복사한 백업의 무결성 검사에 실패했습니다.');
      }
      fs.closeSync(output); output = undefined;
      completed = true;
      return 'copy';
    } finally {
      try { if (output !== undefined) fs.closeSync(output); }
      finally {
        // An existing destination or externally replaced file is not ours to delete.
        if (!completed && owned && sameFile(target, owned)) { try { fs.unlinkSync(target); } catch {} }
      }
    }
  } finally { fs.closeSync(input); }
}
module.exports = { publishNewFile };

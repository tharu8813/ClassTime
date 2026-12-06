'use strict';
const fs = require('node:fs/promises');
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
// Compare the actual bytes while holding an exclusive, short-lived sidecar lock.
// This coordinates cooperating ClassTime writers, not arbitrary external programs.
const fingerprint = data => createHash('sha256').update(data).digest('hex');
async function writeIfUnchanged(filename, data, expected, write = writeAtomic) {
  const target = path.resolve(filename);
  const lock = target + '.ct-write-lock';
  let handle;
  try { handle = await fs.open(lock, 'wx', 0o600); }
  catch (error) {
    if (error.code === 'EEXIST') {
      const conflict = new Error('다른 작업이 파일을 저장 중이거나 이전 저장 잠금이 남아 있습니다.');
      conflict.code = 'CLASSTIME_FILE_CONFLICT'; throw conflict;
    }
    throw error;
  }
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
    await handle.close();
    // Cleanup failure must not turn a successful replacement into a failed save.
    await fs.rm(lock, { force: true }).catch(() => {});
  }
}
module.exports = { writeAtomic, writeIfUnchanged, fingerprint };

'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { readRegularFile } = require('../file-security.cjs');
const { validSourcePath } = require('../workspace.cjs');

// Windows MIC can lower a new process to the integrity label of its executable.
// A legacy SQL Server Job-only run must not accidentally inherit the Low
// Integrity label of the protected build directory. Recreate the output bytes
// in a new host directory; do not copy ACLs, labels, links or alternate streams.
// This is never used for official grading or a requested Low Integrity run.
async function stageJobRuntime(output, launch) {
  const root = path.resolve(output);
  const base = await fs.lstat(root);
  if (!base.isDirectory() || base.isSymbolicLink()) throw Error('실행 결과 폴더 오류');
  const canonical = await fs.realpath(root);
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-job-runtime-'));
  const maxBytes = 512 * 1024 * 1024;
  let remaining = maxBytes, count = 0;
  const inside = (base, target) => {
    const rel = path.relative(base, target);
    return !!rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
  };
  const checked = new Set();
  async function copy(folder, relative = '') {
    for (const name of await fs.readdir(folder)) {
      const rel = relative ? relative + '/' + name : name;
      if (++count > 5000 || !validSourcePath(rel)) throw Error('실행 결과 파일 경로 또는 개수 오류');
      const source = path.join(folder, name), destination = path.join(work, ...rel.split('/'));
      const stat = await fs.lstat(source);
      if (stat.isSymbolicLink() || !inside(canonical, await fs.realpath(source))) throw Error('실행 결과의 링크는 허용하지 않습니다.');
      if (stat.isDirectory()) { await fs.mkdir(destination); await copy(source, rel); continue; }
      if (!stat.isFile() || stat.nlink > 1 || stat.size > remaining) throw Error('실행 결과 파일 형식 또는 크기 오류');
      const bytes = await readRegularFile(source, Math.max(1, remaining));
      remaining -= bytes.length;
      if (remaining < 0) throw Error('실행 결과 크기 초과');
      await fs.writeFile(destination, bytes, { flag: 'wx' });
      checked.add(path.resolve(source));
    }
  }
  function mapped(filename) {
    const source = path.resolve(filename);
    if (!checked.has(source)) throw Error('실행 파일이 검증된 빌드 결과에 없습니다.');
    return path.join(work, path.relative(root, source));
  }
  try {
    await copy(root);
    return { directory: work, launch: { ...launch, binary: mapped(launch.binary), exe: mapped(launch.exe), ...(launch.harness ? { harness: mapped(launch.harness) } : {}), roots: [work] } };
  } catch (error) {
    await fs.rm(work, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
    throw error;
  }
}
module.exports = { stageJobRuntime };

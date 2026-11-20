'use strict';
const fs = require('node:fs/promises'), fsSync = require('node:fs'), path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const config = require('../config/java-runtime.json');
async function main() {
  if (process.platform !== 'win32') throw new Error('이 런타임은 Windows x64용입니다.');
  const root = path.resolve(__dirname, '..'), cache = path.join(root, '.runtime-download'), vendor = path.join(root, 'vendor', 'jdk');
  const archive = path.join(cache, `${config.sha256.slice(0, 12)}.zip`);
  await fs.mkdir(cache, { recursive: true });
  if (!fsSync.existsSync(archive)) {
    console.log('고정된 Temurin 런타임 다운로드 중…');
    const response = await fetch(config.url); if (!response.ok) throw new Error(`런타임 다운로드 HTTP ${response.status}`);
    const file = await fs.open(archive, 'wx'); let size = 0;
    try { for await (const chunk of response.body) { size += chunk.length; if (size > 250_000_000) throw new Error('런타임 다운로드 크기 초과'); await file.write(chunk); } }
    finally { await file.close(); }
  }
  const actual = createHash('sha256').update(await fs.readFile(archive)).digest('hex');
  if (actual !== config.sha256) throw new Error('런타임 SHA-256이 일치하지 않습니다.');
  if (fsSync.existsSync(path.join(vendor, 'bin', 'java.exe'))) {
    const installed = JSON.parse(await fs.readFile(path.join(vendor, 'classtime-runtime.json'), 'utf8'));
    if (installed.sha256 !== config.sha256) throw new Error('다른 내장 JDK가 있습니다. 기존 데이터를 먼저 별도로 보관하세요.');
    await fs.writeFile(path.join(vendor, 'classtime-runtime.json'), JSON.stringify(config, null, 2));
    console.log('고정된 내장 JDK가 이미 준비되어 있습니다.'); return;
  }
  const staging = path.join(cache, `extract-${randomUUID()}`); await fs.mkdir(staging);
  try {
    const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    const listed = spawnSync(tar, ['-tf', archive], { encoding: 'utf8', windowsHide: true, maxBuffer: 10_000_000 });
    if (listed.status !== 0) throw new Error(listed.stderr || '런타임 압축 목록을 읽지 못했습니다.');
    const entries = listed.stdout.trim().split(/\r?\n/);
    if (entries.some(entry => entry.startsWith('/') || entry.includes('..') || entry.includes('\\') || entry.includes(':'))) throw new Error('런타임 압축 경로 오류');
    const prefixes = new Set(entries.map(entry => entry.split('/')[0]));
    if (prefixes.size !== 1) throw new Error('런타임 압축 최상위 폴더 오류');
    const unpack = spawnSync(tar, ['-xf', archive, '-C', staging], { windowsHide: true, encoding: 'utf8' });
    if (unpack.status !== 0) throw new Error(unpack.stderr || '런타임 압축 해제 실패');
    const source = path.join(staging, [...prefixes][0]);
    await fs.mkdir(vendor, { recursive: true });
    for (const entry of await fs.readdir(source)) {
      const target = path.join(vendor, entry);
      if (fsSync.existsSync(target)) throw new Error(`기존 런타임 파일을 덮어쓸 수 없습니다: ${entry}`);
      await fs.rename(path.join(source, entry), target);
    }
    await fs.writeFile(path.join(vendor, 'classtime-runtime.json'), JSON.stringify(config, null, 2), { flag: 'wx' });
    const tested = spawnSync(path.join(vendor, 'bin', 'java.exe'), ['-version'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    if (tested.status !== 0) throw new Error(tested.error?.message || tested.stderr);
    console.log(tested.stderr || tested.stdout);
  } finally {
    if (!path.resolve(staging).startsWith(cache + path.sep)) throw new Error('런타임 임시 경로 오류');
    await fs.rm(staging, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });

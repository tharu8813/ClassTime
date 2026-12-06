'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { readZip } = require('../db/xlsx.cjs');

const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const VERSION = /^\d+(?:\.\d+){1,3}(?:-[A-Za-z0-9.-]+)?$/;
const DLL = /^[A-Za-z0-9_.-]+\.dll$/i;
const sha = (algorithm, bytes, encoding) => createHash(algorithm).update(bytes).digest(encoding);
const fail = message => { throw new Error('NuGet 오프라인 채점: ' + message); };
function frameworkRank(value) {
  const m = /^net(4)([0-9])([0-9]?)$/i.exec(value);
  return m ? Number(m[1]) * 100 + Number(m[2]) * 10 + Number(m[3] || 0) : null;
}
function lockedPackages(lockText, framework, declared) {
  if (typeof lockText !== 'string' || lockText.length > 150_000 || !Array.isArray(declared) || declared.length < 1 || declared.length > 30 || !['v4.7.2','v4.8','v4.8.1'].includes(framework)) fail('패키지 설정 형식 오류');
  if (declared.some(pkg => !ID.test(pkg?.id || '') || !VERSION.test(pkg?.version || ''))) fail('패키지 ID 또는 버전 오류');
  let lock;
  try { lock = JSON.parse(lockText); } catch { fail('교사의 packages.lock.json 형식 오류'); }
  const target = '.NETFramework,Version=' + framework;
  const group = lock?.dependencies?.[target];
  if (!group || typeof group !== 'object' || Array.isArray(group)) fail(target + ' 잠금 정보가 없습니다.');
  const entries = new Map();
  for (const [id, entry] of Object.entries(group)) {
    if (!ID.test(id) || entries.has(id.toLowerCase()) || !VERSION.test(entry?.resolved || '') || !/^[A-Za-z0-9+/]{86}==$/.test(entry?.contentHash || '')) fail('잘못된 잠금 항목: ' + id);
    entries.set(id.toLowerCase(), { ...entry, id });
  }
  const pending = [], seen = new Set(), result = [];
  for (const pkg of declared) {
    const key = String(pkg.id).toLowerCase(), entry = entries.get(key);
    if (!entry || entry.type !== 'Direct' || entry.resolved !== pkg.version) fail('교사 지정 버전과 잠금 파일이 다릅니다: ' + pkg.id + ' ' + pkg.version);
    pending.push(key);
  }
  while (pending.length) {
    const key = pending.pop();
    if (seen.has(key)) continue;
    seen.add(key);
    if (seen.size > 128) fail('패키지 수 제한 초과');
    const entry = entries.get(key);
    if (!entry) fail('잠금 파일에 전이 의존성이 없습니다: ' + key);
    result.push(entry);
    for (const dep of Object.keys(entry.dependencies || {})) pending.push(dep.toLowerCase());
  }
  return result.sort((a, b) => a.id.localeCompare(b.id));
}

function offlineCache(env = process.env) {
  const home = env.LOCALAPPDATA || env.USERPROFILE || env.HOME;
  return home ? path.join(home, 'ClassTime', 'NuGetOffline') : null;
}

async function archiveFor(entry, { packageRoots = [], env = process.env } = {}) {
  const id = entry.id.toLowerCase(), version = entry.resolved.toLowerCase();
  const home = env.USERPROFILE || env.HOME;
  const roots = [...packageRoots, ...(offlineCache(env) ? [offlineCache(env)] : []), ...(env.NUGET_PACKAGES ? [env.NUGET_PACKAGES] : []), ...(home ? [path.join(home, '.nuget', 'packages')] : [])];
  for (const root of roots) {
    for (const candidate of [path.join(root, id, version, id + '.' + version + '.nupkg'), path.join(root, entry.id + '.' + entry.resolved, entry.id + '.' + entry.resolved + '.nupkg')]) {
      try {
        const stat = await fs.stat(candidate);
        if (!stat.isFile()) continue;
        if (stat.size > 25_000_000) fail('패키지 크기 제한: ' + entry.id);
        const bytes = await fs.readFile(candidate);
        if (sha('sha512', bytes, 'base64') !== entry.contentHash) fail('잠금 해시 불일치: ' + entry.id);
        return bytes;
      } catch (error) { if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error; }
    }
  }
  fail('로컬 캐시에 패키지가 없습니다: ' + entry.id + ' ' + entry.resolved);
}

// Deliberately supports pure managed .NET Framework lib assets only. Do not execute
// package targets, restore scripts, analyzers, or guess native / runtime assets.
function managedLibraries(bytes, framework, id) {
  const archive = readZip(bytes);
  const limit = frameworkRank('net' + framework.replace(/^v/, '').replace(/\./g, ''));
  if (limit === null) fail('지원하지 않는 대상 프레임워크: ' + framework);
  const groups = new Map();
  for (const [entry, load] of archive) {
    const normalized = entry.replace(/\\/g, '/');
    if (/^(?:build(?:Transitive|MultiTargeting)?|analyzers|runtimes|native|contentFiles|content|tools)\//i.test(normalized) && !normalized.endsWith('/')) fail('별도 빌드/런타임 자산이 필요한 패키지: ' + id);
    const m = /^lib\/([^/]+)\/([^/]+)$/i.exec(normalized);
    if (!m || !DLL.test(m[2])) continue;
    const rank = frameworkRank(m[1]);
    if (rank === null || rank > limit) continue;
    if (!groups.has(rank)) groups.set(rank, []);
    groups.get(rank).push({ name: m[2], load });
  }
  if (!groups.size) fail('호환되는 .NET Framework DLL이 없습니다: ' + id);
  const selected = groups.get(Math.max(...groups.keys()));
  return selected.map(({ name, load }) => ({ name, bytes: load() }));
}

async function resolveLockedNuget({ lockText, framework, declared, packageRoots, env }) {
  const entries = lockedPackages(lockText, framework, declared);
  const libraries = new Map(), dependencies = [];
  let total = 0, expanded = 0;
  for (const entry of entries) {
    const bytes = await archiveFor(entry, { packageRoots, env });
    total += bytes.length;
    if (total > 100_000_000) fail('전체 패키지 크기 제한 초과');
    const assets = managedLibraries(bytes, framework, entry.id);
    const files = [];
    for (const dll of assets) {
      expanded += dll.bytes.length;
      if (expanded > 150_000_000) fail('전체 DLL 크기 제한 초과');
      const hash = sha('sha256', dll.bytes, 'hex'), key = dll.name.toLowerCase();
      const previous = libraries.get(key);
      if (previous && previous.sha256 !== hash) fail('동일 DLL 이름에 다른 내용이 있습니다: ' + dll.name);
      if (!previous) libraries.set(key, { ...dll, sha256: hash });
      files.push({ name: dll.name, sha256: hash });
    }
    dependencies.push({ id: entry.id, version: entry.resolved, contentHash: entry.contentHash, files });
  }
  return { libraries: [...libraries.values()], dependencies };
}

// Explicitly selected folders only. No recursive traversal, download or restore scripts.
async function prepareOfflineCache({ lockText, framework, declared, sourceRoot, destinationRoot, env = process.env }) {
  const entries = lockedPackages(lockText, framework, declared);
  const root = destinationRoot || offlineCache(env);
  if (!root) fail('사용자 캐시 경로를 확인할 수 없습니다.');
  // Validate the complete dependency graph before writing any new archive.
  const verified = [];
  let total = 0, expanded = 0;
  const dllHashes = new Map();
  for (const entry of entries) {
    const bytes = await archiveFor(entry, { packageRoots: sourceRoot ? [sourceRoot] : [], env });
    total += bytes.length;
    if (total > 100_000_000) fail('전체 패키지 크기 제한 초과');
    for (const dll of managedLibraries(bytes, framework, entry.id)) {
      expanded += dll.bytes.length;
      if (expanded > 150_000_000) fail('전체 DLL 크기 제한 초과');
      const key = dll.name.toLowerCase(), hash = sha('sha256', dll.bytes, 'hex');
      if (dllHashes.has(key) && dllHashes.get(key) !== hash) fail('동일 DLL 이름에 다른 내용이 있습니다: ' + dll.name);
      dllHashes.set(key, hash);
    }
    verified.push({ entry, bytes });
  }
  for (const { entry, bytes } of verified) {
    const id = entry.id.toLowerCase(), version = entry.resolved.toLowerCase();
    const target = path.join(root, id, version, id + '.' + version + '.nupkg');
    // Never overwrite another archive, including an archive in a teacher's export folder.
    try {
      const previous = await fs.stat(target);
      if (!previous.isFile() || previous.size !== bytes.length || sha('sha512', await fs.readFile(target), 'base64') !== entry.contentHash) fail('대상 폴더에 다른 패키지가 있습니다: ' + entry.id);
      continue;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    await fs.mkdir(path.dirname(target), { recursive: true });
    // Exclusive creation; a concurrent writer cannot replace an existing archive.
    try { await fs.writeFile(target, bytes, { flag: 'wx' }); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const previous = await fs.stat(target);
      if (!previous.isFile() || previous.size !== bytes.length || sha('sha512', await fs.readFile(target), 'base64') !== entry.contentHash) fail('동시 패키지 준비 충돌: ' + entry.id);
    }
  }
  return { packages: verified.map(({ entry }) => ({ id: entry.id, version: entry.resolved })), bytes: total };
}

module.exports = { lockedPackages, managedLibraries, resolveLockedNuget, prepareOfflineCache, offlineCache };

'use strict';
const fs = require('node:fs/promises');
const { createWriteStream } = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');
const semver = require('semver');
const { hashFile } = require('../core/toolchain/installer.cjs');

const REPOSITORY = 'tharu8813/ClassTime';
const RELEASES = `https://api.github.com/repos/${REPOSITORY}/releases`;
const DOWNLOAD_HOSTS = new Set(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const DOWNLOAD_TIMEOUT = 60 * 60_000;

function selectUpdate(releases, installed, role) {
  if (!semver.valid(installed) || !Array.isArray(releases)) return null;
  const product = role === 'teacher' ? 'Teacher' : 'Student';
  const preview = semver.prerelease(installed);
  let newest = null;
  for (const release of releases) {
    const tag = release?.tag_name;
    const version = semver.valid(tag);
    if (!version || release.draft || (!preview && (release.prerelease || semver.prerelease(version)))) continue;
    if (!semver.gt(version, newest?.version || installed)) continue;
    const name = `ClassTime-${product}-${version}-x64-Setup.exe`;
    const url = `https://github.com/${REPOSITORY}/releases/download/${encodeURIComponent(tag)}/${name}`;
    const asset = release.assets?.find(item => item?.name === name && item.state === 'uploaded' && item.browser_download_url === url
      && Number.isSafeInteger(item.size) && item.size > 0 && /^sha256:[a-f0-9]{64}$/i.test(item.digest));
    if (asset) newest = { version, url, size: asset.size, sha256: asset.digest.slice(7).toLowerCase() };
  }
  return newest;
}

async function fetchInstaller(url, fetchImpl, signal) {
  for (let hop = 0; hop <= 5; hop++) {
    const address = new URL(url);
    if (address.protocol !== 'https:' || address.port || !DOWNLOAD_HOSTS.has(address.hostname)) break;
    const response = await fetchImpl(address.href, { redirect: 'manual', signal });
    if (response.status === 200 && response.body) return response.body;
    const location = response.headers.get('location');
    await response.body?.cancel();
    if (![301, 302, 303, 307, 308].includes(response.status) || !location) {
      throw new Error(`업데이트 다운로드 실패 (HTTP ${response.status})`);
    }
    url = new URL(location, address).href;
  }
  throw new Error('허용된 GitHub 다운로드 주소를 확인할 수 없습니다.');
}

async function verifyInstaller(file, update) {
  return (await fs.stat(file)).size === update.size && await hashFile(file) === update.sha256;
}

async function downloadInstaller(update, directory, fetchImpl) {
  await fs.mkdir(directory, { recursive: true });
  const file = path.join(directory, `${update.version}-${update.sha256}.exe`);
  if (await verifyInstaller(file, update).catch(error => { if (error.code !== 'ENOENT') throw error; return false; })) return file;
  const partial = path.join(directory, `${randomUUID()}.part`);
  const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT);
  const body = await fetchInstaller(update.url, fetchImpl, signal);
  const hash = createHash('sha256');
  let bytes = 0;
  const verify = new Transform({ transform(chunk, _encoding, done) {
    bytes += chunk.length;
    if (bytes > update.size) return done(new Error('업데이트 파일 크기가 릴리스 정보와 다릅니다.'));
    hash.update(chunk);
    done(null, chunk);
  } });
  try {
    await pipeline(body, verify, createWriteStream(partial, { flags: 'wx' }), { signal });
    if (bytes !== update.size || hash.digest('hex') !== update.sha256) throw new Error('업데이트 파일의 크기 또는 SHA-256이 일치하지 않습니다.');
    await fs.rename(partial, file);
    return file;
  } finally { await fs.rm(partial, { force: true }); }
}

async function cleanUpdateCache(directory, installed) {
  const files = await fs.readdir(directory, { withFileTypes: true }).catch(() => []);
  const abandonedBefore = Date.now() - 2 * DOWNLOAD_TIMEOUT;
  for (const entry of files) {
    if (!entry.isFile()) continue;
    const file = path.join(directory, entry.name);
    const version = /^(.+)-[a-f0-9]{64}\.exe$/.exec(entry.name)?.[1];
    const obsolete = semver.valid(version) && semver.valid(installed) && semver.lte(version, installed);
    const partial = /^[a-f0-9-]{36}\.part$/.test(entry.name) && (await fs.stat(file).catch(() => null))?.mtimeMs < abandonedBefore;
    if (obsolete || partial) await fs.rm(file, { force: true }).catch(() => {});
  }
}

function createAppUpdater({ directory, version, role, onChange, fetchImpl = globalThis.fetch }) {
  let ready = null, checking = null;
  const state = () => ready && { version: ready.version };
  async function checkForUpdate() {
    await cleanUpdateCache(directory, version);
    let update = null;
    for (let page = 1; ; page++) {
      const response = await fetchImpl(`${RELEASES}?per_page=100&page=${page}`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'ClassTime' },
        redirect: 'error', signal: AbortSignal.timeout(15_000)
      });
      if (!response.ok) throw new Error(`릴리스 확인 실패 (HTTP ${response.status})`);
      const candidate = selectUpdate(await response.json(), version, role);
      if (candidate && (!update || semver.gt(candidate.version, update.version))) update = candidate;
      if (!response.headers.get('link')?.includes('rel="next"')) break;
    }
    if (update && ready?.version === update.version && ready.sha256 === update.sha256) return;
    if (ready) { ready = null; onChange(state()); }
    if (!update) return;
    const file = await downloadInstaller(update, directory, fetchImpl);
    ready = { ...update, file };
    onChange(state());
  }
  return {
    state,
    check() {
      checking ??= checkForUpdate().finally(() => { checking = null; });
      return checking;
    },
    async prepareInstaller() {
      const update = ready;
      if (!update) throw new Error('다운로드한 업데이트가 없습니다.');
      const verify = async () => {
        if (await verifyInstaller(update.file, update).catch(() => false)) return;
        if (ready === update) { ready = null; onChange(state()); }
        throw new Error('업데이트 파일의 SHA-256을 확인할 수 없습니다.');
      };
      await verify();
      return { file: update.file, verify };
    }
  };
}

module.exports = { createAppUpdater, selectUpdate };

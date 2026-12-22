'use strict';
// Application updates (docs/AI_UPDATE_ROADMAP.md): GitHub Releases, verified download, progress, settings and
// silent install. Only the packaged Windows x64 app uses this. The installer replaces packaged program files.
const fs = require('node:fs/promises');
const { createWriteStream } = require('node:fs');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const semver = require('semver');
const { hashFile } = require('../core/toolchain/installer.cjs');
const { writeAtomic } = require('../core/atomic-file.cjs');

const REPOSITORY = 'tharu8813/ClassTime';
const RELEASES = `https://api.github.com/repos/${REPOSITORY}/releases`;
const DOWNLOAD_HOSTS = new Set(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const DOWNLOAD_TIMEOUT = 60 * 60_000;
const CHANNELS = Object.freeze(['stable', 'beta']);
const DEFAULT_SETTINGS = Object.freeze({
  channel: 'stable', autoCheck: true, autoDownload: true, installOnQuit: true, relaunchAfterInstall: true
});
// settings.json written before version 2 always held installOnQuit: false, the old default, whether or not the
// person chose it. Version 2 makes installing a downloaded update on quit the default, so that old value is dropped.
const SETTINGS_VERSION = 2;
function readSavedSettings(file) {
  const saved = JSON.parse(require('node:fs').readFileSync(file, 'utf8'));
  if (saved?.version !== SETTINGS_VERSION) delete saved.installOnQuit;
  return saved;
}

function selectUpdate(releases, installed, role, channel = 'stable') {
  if (!semver.valid(installed) || !Array.isArray(releases) || !CHANNELS.includes(channel)) return null;
  const product = role === 'teacher' ? 'Teacher' : 'Student';
  const allowPreview = channel === 'beta' || !!semver.prerelease(installed);
  let newest = null;
  for (const release of releases) {
    const tag = release?.tag_name;
    const version = semver.valid(tag);
    if (!version || release.draft || (!allowPreview && (release.prerelease || semver.prerelease(version)))) continue;
    if (!semver.gt(version, newest?.version || installed)) continue;
    const name = `ClassTime-${product}-${version}-x64-Setup.exe`;
    const url = `https://github.com/${REPOSITORY}/releases/download/${encodeURIComponent(tag)}/${name}`;
    const asset = release.assets?.find(item => item?.name === name && item.state === 'uploaded' && item.browser_download_url === url
      && Number.isSafeInteger(item.size) && item.size > 0 && /^sha256:[a-f0-9]{64}$/i.test(item.digest));
    if (asset) newest = {
      version, url, size: asset.size, sha256: asset.digest.slice(7).toLowerCase(),
      notes: typeof release.body === 'string' ? release.body.slice(0, 8000) : '',
      publishedAt: release.published_at || null, name: release.name || `ClassTime ${version}`
    };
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

function rateTracker() {
  let lastAt = Date.now(), lastBytes = 0, speed = 0;
  return bytes => {
    const now = Date.now(), elapsed = now - lastAt;
    if (elapsed >= 250) {
      const delta = bytes - lastBytes;
      if (delta >= 0) speed = Math.round(delta / (elapsed / 1000));
      lastAt = now; lastBytes = bytes;
    }
    return speed;
  };
}

async function downloadInstaller(update, directory, fetchImpl, { signal, onProgress = () => {}, now = () => Date.now() } = {}) {
  await fs.mkdir(directory, { recursive: true });
  const file = path.join(directory, `${update.version}-${update.sha256}.exe`);
  if (await verifyInstaller(file, update).catch(error => { if (error.code !== 'ENOENT') throw error; return false; })) {
    onProgress({ received: update.size, total: update.size, percent: 100, bytesPerSecond: 0, remainingMs: 0, cached: true });
    return file;
  }
  const partial = path.join(directory, `${randomUUID()}.part`);
  const timeout = AbortSignal.timeout(DOWNLOAD_TIMEOUT);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const body = await fetchInstaller(update.url, fetchImpl, combined);
  const hash = createHash('sha256');
  const speedOf = rateTracker();
  let bytes = 0, lastEmit = 0;
  try {
    const progress = new Transform({
      transform(chunk, _encoding, next) {
        bytes += chunk.length;
        if (bytes > update.size) { next(new Error('업데이트 파일 크기가 릴리스 정보와 다릅니다.')); return; }
        hash.update(chunk);
        if (now() - lastEmit >= 250) {
          lastEmit = now();
          const speed = speedOf(bytes);
          onProgress({ received: bytes, total: update.size, percent: Math.round((bytes / update.size) * 1000) / 10,
            bytesPerSecond: speed, remainingMs: speed > 0 ? Math.round(((update.size - bytes) / speed) * 1000) : null });
        }
        next(null, chunk);
      }
    });
    await pipeline(Readable.fromWeb(body), progress, createWriteStream(partial, { flags: 'wx' }), { signal: combined });
    if (bytes !== update.size || hash.digest('hex') !== update.sha256) throw new Error('업데이트 파일의 크기 또는 SHA-256이 일치하지 않습니다.');
    await fs.rename(partial, file);
    onProgress({ received: update.size, total: update.size, percent: 100, bytesPerSecond: 0, remainingMs: 0 });
    return file;
  } catch (error) {
    await fs.rm(partial, { force: true }).catch(() => {});
    throw error;
  }
}

async function cleanUpdateCache(directory, installed, keep = null) {
  const files = await fs.readdir(directory, { withFileTypes: true }).catch(() => []);
  const abandonedBefore = Date.now() - 2 * DOWNLOAD_TIMEOUT;
  for (const entry of files) {
    if (!entry.isFile()) continue;
    const file = path.join(directory, entry.name);
    if (keep && path.resolve(file) === path.resolve(keep)) continue;
    const version = /^(.+)-[a-f0-9]{64}\.exe$/.exec(entry.name)?.[1];
    const obsolete = semver.valid(version) && semver.valid(installed) && semver.lte(version, installed);
    const partial = /^[a-f0-9-]{36}\.part$/.test(entry.name) && (await fs.stat(file).catch(() => null))?.mtimeMs < abandonedBefore;
    if (obsolete || partial) await fs.rm(file, { force: true }).catch(() => {});
  }
}

function normalizeSettings(value = {}) {
  const result = { ...DEFAULT_SETTINGS };
  if (CHANNELS.includes(value?.channel)) result.channel = value.channel;
  for (const key of ['autoCheck', 'autoDownload', 'installOnQuit', 'relaunchAfterInstall']) {
    if (typeof value?.[key] === 'boolean') result[key] = value[key];
  }
  return result;
}

/**
 * One updater per app role. `onChange(state)` is called for every visible change (check, progress, ready, error), so
 * the title bar and settings card can follow along. `state()` is null until the first check finishes.
 */
function createAppUpdater({ directory, version, role, onChange = () => {}, fetchImpl = globalThis.fetch, settings = {} }) {
  const settingsFile = path.join(directory, 'settings.json');
  let preferences = normalizeSettings(settings);
  try { preferences = normalizeSettings({ ...preferences, ...readSavedSettings(settingsFile) }); } catch { /* first run */ }
  let candidate = null, ready = null, checking = null, downloading = null, downloadController = null;
  let phase = 'idle', error = '', progress = null, checkedAt = null, lastCheckManual = false;
  let saving = Promise.resolve(), clearing = false;

  const persist = () => { saving = saving.catch(() => {}).then(() => writeAtomic(settingsFile, JSON.stringify({ version: SETTINGS_VERSION, ...preferences }))); return saving; };
  const state = () => {
    return {
      current: version, latest: candidate?.version || ready?.version || null,
      status: phase, channel: preferences.channel, error,
      size: candidate?.size || ready?.size || 0,
      received: progress?.received || 0, percent: progress?.percent ?? 0,
      bytesPerSecond: progress?.bytesPerSecond || 0, remainingMs: progress?.remainingMs ?? null,
      notes: candidate?.notes || ready?.notes || '', publishedAt: candidate?.publishedAt || ready?.publishedAt || null,
      checkedAt, manual: lastCheckManual, settings: { ...preferences },
      canInstall: phase === 'ready'
    };
  };
  const emit = () => { try { onChange(state()); } catch { /* a listener never breaks an update */ } };
  const setPhase = next => { phase = next; emit(); };

  async function fetchReleases() {
    const releases = [];
    for (let page = 1; ; page++) {
      const response = await fetchImpl(`${RELEASES}?per_page=100&page=${page}`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'ClassTime' },
        redirect: 'error', signal: AbortSignal.timeout(15_000)
      });
      if (!response.ok) throw new Error(response.status === 403 ? '릴리스 확인 요청이 너무 많습니다. 잠시 후 다시 확인하세요.' : `릴리스 확인 실패 (HTTP ${response.status})`);
      const list = await response.json();
      if (Array.isArray(list)) releases.push(...list);
      if (!response.headers.get('link')?.includes('rel="next"')) break;
    }
    return releases;
  }

  async function download() {
    if (downloading) return downloading;
    if (clearing || phase === 'installing') throw new Error('진행 중인 업데이트 작업을 마친 뒤 내려받으세요.');
    const update = candidate || ready;
    if (!update) throw new Error('내려받을 업데이트가 없습니다.');
    downloadController = new AbortController();
    const controller = downloadController;
    downloading = (async () => {
      error = ''; progress = { received: 0, total: update.size, percent: 0, bytesPerSecond: 0, remainingMs: null };
      phase = 'downloading'; emit();
      try {
        const file = await downloadInstaller(update, directory, fetchImpl, {
          signal: controller.signal,
          onProgress: next => { progress = next; phase = 'downloading'; emit(); }
        });
        ready = { ...update, file }; candidate = update; phase = 'ready'; progress = { ...progress, percent: 100, received: update.size };
        emit();
      } catch (failure) {
        if (controller.signal.aborted) { phase = 'available'; progress = null; emit(); return; }
        phase = 'error'; error = failure.message || String(failure); progress = null; emit();
        throw failure;
      } finally { downloading = null; downloadController = null; }
    })();
    return downloading;
  }

  async function check({ manual = false } = {}) {
    if (phase === 'installing' || downloading || clearing) return state();
    checking ??= (async () => {
      lastCheckManual = manual;
      error = ''; phase = 'checking'; emit();
      try {
        await cleanUpdateCache(directory, version, ready?.file || null);
        const update = selectUpdate(await fetchReleases(), version, role, preferences.channel);
        checkedAt = new Date().toISOString();
        if (!update) {
          candidate = null;
          if (ready && semver.lte(ready.version, version)) ready = null;
          phase = ready ? 'ready' : 'up-to-date';
          if (!ready) progress = null;
          emit();
          return state();
        }
        const same = ready?.version === update.version && ready.sha256 === update.sha256;
        candidate = update;
        if (!same) { ready = null; progress = null; }
        phase = same ? 'ready' : 'available';
        emit();
        if (!same && preferences.autoDownload) return await download();
        return state();
      } catch (failure) {
        phase = 'error'; error = failure.message || String(failure); emit();
        throw failure;
      } finally { checking = null; }
    })();
    return checking;
  }

  return {
    state,
    settings: () => ({ ...preferences }),
    async setSettings(patch = {}) {
      const before = preferences.channel;
      if (patch.channel && patch.channel !== before && (checking || downloading || phase === 'installing')) {
        throw new Error('진행 중인 업데이트 작업이 끝난 뒤 채널을 변경하세요.');
      }
      preferences = normalizeSettings({ ...preferences, ...patch });
      await persist();
      if (preferences.channel !== before) {
        downloadController?.abort();
        candidate = null; ready = null; progress = null; phase = 'idle';
      }
      emit();
      return { ...preferences };
    },
    check,
    download,
    retry: () => candidate && phase === 'error' ? download() : check({ manual: true }),
    cancelDownload() {
      if (!downloadController) return false;
      downloadController.abort();
      return true;
    },
    clearCache: async () => {
      if (checking || downloading || clearing || phase === 'installing') throw new Error('진행 중인 업데이트 작업이 끝난 뒤 캐시를 정리하세요.');
      clearing = true;
      try {
        const entries = await fs.readdir(directory, { withFileTypes: true }).catch(error => {
          if (error.code === 'ENOENT') return [];
          throw error;
        });
        await Promise.all(entries.filter(entry => entry.isFile() &&
          (/^.+-[a-f0-9]{64}\.exe$/.test(entry.name) || /^[a-f0-9-]{36}\.part$/.test(entry.name)))
          .map(entry => fs.rm(path.join(directory, entry.name), { force: true })));
        candidate = null; ready = null; progress = null; phase = 'idle'; error = '';
        emit();
        return state();
      } finally { clearing = false; }
    },
    async prepareInstaller() {
      if (checking || downloading || clearing) throw new Error('진행 중인 업데이트 작업을 마친 뒤 설치하세요.');
      const update = ready;
      if (!update) throw new Error('다운로드한 업데이트가 없습니다. 먼저 업데이트를 내려받으세요.');
      const verify = async () => {
        if (await verifyInstaller(update.file, update).catch(() => false)) return;
        if (ready === update) { ready = null; phase = 'available'; progress = null; emit(); }
        throw new Error('업데이트 파일의 SHA-256을 확인할 수 없습니다. 다시 내려받으세요.');
      };
      await verify();
      phase = 'installing'; emit();
      return { file: update.file, version: update.version, sha256: update.sha256, verify };
    },
    cancelInstall() {
      if (phase === 'installing' && ready) setPhase('ready');
    }
  };
}

// Inno Setup command line for an in-app update. /SILENT (not /VERYSILENT) keeps Setup's own progress window on
// screen, with its real file-copy progress, after ClassTime has quit. Message boxes are not suppressed, so a file
// in use or a copy failure is shown to the person instead of being answered silently. /CLASSTIMEUPDATE lets the
// installer report completion when it will not relaunch the app; /LOG keeps Setup's record for the recovery notice.
function installerArguments({ directory, relaunch = true, logFile } = {}) {
  if (!directory) throw new Error('설치 위치를 확인할 수 없습니다.');
  return ['/SILENT', '/NORESTART', '/CLOSEAPPLICATIONS', '/CLASSTIMEUPDATE',
    ...(logFile ? [`/LOG=${logFile}`] : []),
    `/DIR=${directory}`, relaunch ? '/MERGETASKS=relaunch' : '/MERGETASKS=!relaunch'];
}
// Setup outlives this process (detached) and must stay visible (no windowsHide).
const INSTALLER_SPAWN_OPTIONS = Object.freeze({ detached: true, stdio: 'ignore', windowsHide: false });
// Steps ClassTime performs itself before Setup's window takes over, in order.
const INSTALL_STAGES = Object.freeze(['preparing', 'saving', 'verifying', 'closing']);

module.exports = { createAppUpdater, selectUpdate, installerArguments, INSTALLER_SPAWN_OPTIONS, INSTALL_STAGES, DEFAULT_SETTINGS, CHANNELS };

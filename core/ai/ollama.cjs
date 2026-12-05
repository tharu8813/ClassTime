'use strict';
// Local AI (Ollama) managed by ClassTime (docs/AI_UPDATE_ROADMAP.md).
//
// A separate Ollama install must keep working untouched, so ClassTime uses its own runtime folder, model store and
// loopback port (11535 by default): it downloads the official Windows build from the ollama/ollama GitHub release,
// unpacks it under userData/ollama/runtime/<version>, and runs `ollama.exe serve` with OLLAMA_MODELS pointing at
// userData/ollama/models. Only a process ClassTime started is stopped when the app quits. A teacher may also point
// ClassTime at an Ollama server on another PC (their own or the school's), which is then never installed or stopped.
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createServer } = require('node:net');
const { createHash, randomUUID } = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { writeAtomic } = require('../atomic-file.cjs');

const REPOSITORY = 'ollama/ollama';
const RELEASES = `https://api.github.com/repos/${REPOSITORY}/releases/latest`;
const DOWNLOAD_HOSTS = new Set(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const DEFAULT_PORT = 11535;
const DOWNLOAD_TIMEOUT = 60 * 60_000;
const exec = promisify(execFile);

// The five model tiers. The candidates follow the language / programming / JSON / tool-calling requirements; a model
// that measures worse on the project's own checks can be replaced here without touching the UI.
const TIERS = Object.freeze([
  { tier: 1, model: 'qwen3.5:2b', name: '초경량', vram: 4, ram: 8, download: 2_700_000_000 },
  { tier: 2, model: 'qwen3.5:4b', name: '경량', vram: 5, ram: 12, download: 3_300_000_000 },
  { tier: 3, model: 'qwen3.5:9b', name: '표준', vram: 8, ram: 16, download: 6_600_000_000 },
  { tier: 4, model: 'qwen3.5:27b', name: '고성능', vram: 16, ram: 32, download: 17_000_000_000, note: '16GB 이상 그래픽' },
  { tier: 5, model: 'qwen3.5:35b', name: '최고 성능', vram: 24, ram: 48, download: 23_000_000_000, note: '24GB 이상 그래픽' }
]);

const vramOf = hardware => Math.max(0, Number(hardware?.vramGB) || 0);
const ramOf = hardware => Math.max(0, Number(hardware?.ramGB) || 0);

/** Picks a tier from measured CPU / RAM / VRAM and says why, in the words the settings card shows. */
function recommendModel(hardware = {}, disk = null) {
  const vram = vramOf(hardware), ram = ramOf(hardware);
  const cpuOnly = vram < TIERS[0].vram;
  const cpuTier = hardware.cores >= 6 && ram >= 32 ? 2 : 1;
  const chosen = TIERS.findLast(tier => tier.ram <= ram &&
    (cpuOnly ? tier.tier <= cpuTier : tier.vram <= vram) &&
    (disk == null || disk >= tier.download + 1_000_000_000));
  const gpu = vram ? `VRAM ${vram} GiB` : 'VRAM 확인 불가 · CPU 기준';
  const reason = [hardware.cores ? `CPU ${hardware.cores}스레드` : 'CPU', gpu, `RAM ${ram} GiB`].join(' · ');
  if (!chosen) return {
    model: null, reason: `${reason} · 초경량 모델에 필요한 메모리 또는 디스크 여유가 부족합니다.`, cpuOnly, fit: false
  };
  return {
    ...chosen,
    cpuOnly,
    reason,
    speed: cpuOnly ? '느림 예상 (CPU 기준)' : 'GPU 사용 시 더 빠를 수 있음',
    fit: true
  };
}

function normalizeBaseUrl(value) {
  const text = String(value || '').trim().replace(/\/+$/, '');
  if (!text) return '';
  let url;
  try { url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `http://${text}`); } catch { throw new Error('서버 주소를 확인하세요. 예: http://192.168.0.10:11434'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('서버 주소는 http 또는 https 주소여야 합니다.');
  const host = url.hostname.toLowerCase();
  const lan = /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.local') || host.endsWith('.lan') || /^[a-z0-9-]+$/.test(host);
  if (url.protocol === 'http:' && !lan) throw new Error('인터넷에 공개된 서버는 https 주소를 사용하세요.');
  const base = `${url.protocol}//${url.host}`;
  return /\/v1$/.test(url.pathname) ? `${base}${url.pathname}` : `${base}/v1`;
}

/** Parses `GET /api/tags` into the shape the settings card and the model picker use. */
function parseTags(data) {
  if (!Array.isArray(data?.models)) return [];
  return data.models.map(item => ({
    id: String(item?.name || item?.model || ''),
    size: Number(item?.size) || 0,
    modified: item?.modified_at || null,
    family: item?.details?.family || ''
  })).filter(item => item.id);
}

/** One line of `POST /api/pull`: status text plus byte progress while a layer downloads. */
function parsePullLine(line) {
  let event;
  try { event = JSON.parse(line); } catch { return null; }
  if (!event || typeof event !== 'object') return null;
  if (event.error) return { error: String(event.error) };
  const total = Number(event.total) || 0, completed = Number(event.completed) || 0;
  return {
    status: String(event.status || ''),
    total: total > 0 ? total : 0,
    completed: completed > 0 ? completed : Math.min(completed, total),
    percent: total > 0 ? Math.min(100, Math.round((completed / total) * 1000) / 10) : null
  };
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

function hardwareFrom({ cpus, totalmem, platform = process.platform } = {}) {
  const cores = (cpus || os.cpus()).length || 1;
  const ramGB = Math.round(((totalmem || os.totalmem()) / 1024 ** 3) * 10) / 10;
  return { cores, ramGB, platform, vramGB: 0, gpu: '' };
}

/** Best-effort GPU detection. The settings card can always be edited by hand; a failed probe just means CPU advice. */
async function detectGpu({ run = exec, platform = process.platform } = {}) {
  if (platform !== 'win32') return { vramGB: 0, gpu: '' };
  const options = { encoding: 'utf8', timeout: 5000, windowsHide: true };
  try {
    const { stdout } = await run('nvidia-smi.exe', ['--query-gpu=memory.total,name', '--format=csv,noheader,nounits'], options);
    const cards = stdout.trim().split(/\r?\n/).map(line => /^(\d+),\s*(.+)$/.exec(line)).filter(Boolean);
    const best = cards.sort((a, b) => Number(b[1]) - Number(a[1]))[0];
    if (best) return { vramGB: Math.round(Number(best[1]) / 102.4) / 10, gpu: best[2] };
  } catch { /* The NVIDIA utility may be absent. */ }
  const script = 'Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM | ConvertTo-Json -Compress';
  try {
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], options);
    const parsed = JSON.parse(stdout.trim());
    const cards = Array.isArray(parsed) ? parsed : [parsed];
    let best = { vramGB: 0, gpu: '' };
    for (const card of cards) {
      const name = String(card?.Name || '');
      if (!name || /basic display|remote|virtual|parsec|citrix/i.test(name)) continue;
      // CIM's 32-bit field can truncate newer adapters. Keep this conservative when the vendor utility is absent.
      const raw = Number(card?.AdapterRAM) || 0;
      const vramGB = raw > 0 && raw < 2 ** 31 ? Math.round((raw / 1024 ** 3) * 10) / 10 : 0;
      if (vramGB > best.vramGB) best = { vramGB, gpu: name };
    }
    return { ...best, gpu: best.gpu || (cards[0]?.Name ? String(cards[0].Name) : '') };
  } catch { return { vramGB: 0, gpu: '' }; }
}

async function detectHardware({ run, cpus, totalmem, platform = process.platform } = {}) {
  const base = hardwareFrom({ cpus, totalmem, platform });
  const gpu = await detectGpu({ run, platform });
  return { ...base, ...gpu };
}

async function freeDisk(directory) {
  try { const stats = await fs.statfs(directory); return stats.bavail * stats.bsize; } catch { return null; }
}

// Windows ships bsdtar, which extracts a zip. It is used only for the official Ollama archive.
async function expandZip(zip, destination, { spawnProcess = spawn, platform = process.platform } = {}) {
  if (platform !== 'win32') throw new Error('내장 로컬 AI 설치 파일은 Windows용입니다. 이 운영체제에서는 Ollama를 직접 설치한 뒤 서버 주소로 연결하세요.');
  await fs.mkdir(destination, { recursive: true });
  await new Promise((resolve, reject) => {
    const child = spawnProcess('tar.exe', ['-xf', zip, '-C', destination], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr?.on('data', chunk => { stderr = (stderr + chunk.toString('utf8')).slice(-2000); });
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(new Error(`압축을 풀지 못했습니다: ${stderr.trim() || `종료 코드 ${code}`}`)));
  });
}

function createOllamaManager({
  directory, modelsDir = path.join(directory, 'models'), port = DEFAULT_PORT,
  fetchImpl = globalThis.fetch, spawnProcess = spawn, runHardwareProbe = exec,
  platform = process.platform, arch = process.arch, onProgress = () => {}, onState = () => {},
  now = () => Date.now()
} = {}) {
  const runtimeRoot = path.join(directory, 'runtime');
  const configFile = path.join(directory, 'config.json');
  let config = { externalUrl: '', autoStart: true };
  try { config = { ...config, ...JSON.parse(fsSync.readFileSync(configFile, 'utf8')) }; } catch { /* first run */ }
  let child = null, starting = null, pulling = null, installing = null, lastError = '', version = '', models = [], refreshing = null;
  const state = () => {
    const baseURL = config.externalUrl || `http://127.0.0.1:${port}/v1`;
    return {
      supported: platform === 'win32' && arch === 'x64',
      source: config.externalUrl ? 'external' : 'managed', baseURL,
      externalUrl: config.externalUrl, autoStart: config.autoStart !== false,
      installed: !!version, version, running: !!child, models, error: lastError,
      directory, modelsDir
    };
  };
  const notify = () => { try { onState(state()); } catch { /* a listener must not break the runtime */ } };

  async function saveConfig(next) {
    config = { ...config, ...next };
    await fs.mkdir(directory, { recursive: true });
    await writeAtomic(configFile, JSON.stringify(config));
    notify();
    return state();
  }

  async function findRuntime() {
    const entries = await fs.readdir(runtimeRoot, { withFileTypes: true }).catch(() => []);
    const versions = entries.filter(entry => entry.isDirectory() && /^\d+\.\d+\.\d+/.test(entry.name))
      .map(entry => entry.name).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    for (const name of versions.reverse()) {
      const exe = path.join(runtimeRoot, name, 'ollama.exe');
      if (fsSync.existsSync(exe)) return { exe, version: name, folder: path.join(runtimeRoot, name) };
    }
    return null;
  }

  async function api(pathname, options = {}, timeout = 15_000) {
    const url = config.externalUrl ? new URL(pathname.replace(/^\/v1/, ''), config.externalUrl.replace(/\/v1$/, '')) : new URL(pathname, `http://127.0.0.1:${port}`);
    const signal = options.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(timeout)])
      : AbortSignal.timeout(timeout);
    const response = await fetchImpl(url.href, { ...options, signal, redirect: 'error' });
    return response;
  }

  async function refresh() {
    refreshing ??= (async () => {
      lastError = '';
      const runtime = await findRuntime();
      version = runtime?.version || '';
      if (!config.externalUrl && !runtime) { models = []; notify(); return state(); }
      if (!config.externalUrl && !child) { models = []; notify(); return state(); }
      try {
        const response = await api('/api/tags', { headers: { Accept: 'application/json' } });
        if (!response.ok) throw new Error(`로컬 AI 서버 응답 ${response.status}`);
        models = parseTags(await response.json());
      } catch (error) {
        lastError = error.message || String(error);
        models = [];
      }
      notify();
      return state();
    })().finally(() => { refreshing = null; });
    return refreshing;
  }

  async function waitForServer(ms = 25_000) {
    const deadline = now() + ms;
    while (now() < deadline) {
      if (!child) throw new Error('로컬 AI가 종료되었습니다.');
      try {
        const response = await api('/api/version', {}, 2_000);
        if (response.ok) { const data = await response.json().catch(() => ({})); if (data.version) version = version || data.version; return true; }
      } catch { /* still starting */ }
      await new Promise(resolve => setTimeout(resolve, 400));
    }
    throw new Error('로컬 AI를 시작했지만 응답하지 않습니다. 다른 프로그램이 포트를 쓰고 있는지 확인하세요.');
  }

  function start() {
    starting ??= startRuntime().finally(() => { starting = null; });
    return starting;
  }

  async function startRuntime() {
    if (config.externalUrl) { await refresh(); return state(); }
    if (child) return state();
    const runtime = await findRuntime();
    if (!runtime) throw new Error('내장 로컬 AI가 아직 설치되지 않았습니다. [로컬 AI 설치]를 먼저 누르세요.');
    await fs.mkdir(modelsDir, { recursive: true });
    await new Promise((resolve, reject) => {
      const probe = createServer();
      probe.once('error', () => reject(new Error('ClassTime 로컬 AI 포트를 다른 프로그램이 쓰고 있습니다.')));
      probe.listen(port, '127.0.0.1', () => probe.close(resolve));
    });
    child = spawnProcess(runtime.exe, ['serve'], {
      cwd: runtime.folder, windowsHide: true, stdio: 'ignore',
      env: {
        ...process.env,
        OLLAMA_HOST: `127.0.0.1:${port}`,
        OLLAMA_MODELS: modelsDir,
        OLLAMA_KEEP_ALIVE: '10m',
        OLLAMA_ORIGINS: 'http://127.0.0.1'
      }
    });
    version = runtime.version;
    const owned = child;
    owned.once('exit', () => { if (child === owned) { child = null; notify(); } });
    owned.once('error', error => { if (child === owned) { lastError = error.message; child = null; notify(); } });
    notify();
    try { await waitForServer(); } catch (error) { lastError = error.message; await stop(); throw error; }
    await refresh();
    return state();
  }

  async function stop() {
    const running = child;
    child = null;
    if (!running) return state();
    await new Promise(resolve => {
      const done = () => resolve();
      running.once('exit', done);
      try {
        if (platform === 'win32' && running.pid) spawnProcess('taskkill.exe', ['/T', '/F', '/PID', String(running.pid)], { windowsHide: true, stdio: 'ignore' }).once('error', () => running.kill());
        else running.kill('SIGTERM');
      } catch { resolve(); }
      setTimeout(done, 4000);
    });
    notify();
    return state();
  }

  async function releaseInfo() {
    const response = await fetchImpl(RELEASES, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'ClassTime' },
      redirect: 'error', signal: AbortSignal.timeout(20_000)
    });
    if (!response.ok) throw new Error(`로컬 AI 설치 파일을 확인하지 못했습니다 (HTTP ${response.status})`);
    const release = await response.json();
    const name = `ollama-windows-${arch === 'arm64' ? 'arm64' : 'amd64'}.zip`;
    const asset = release.assets?.find(item => item?.name === name && item.state === 'uploaded');
    if (!asset || !Number.isSafeInteger(asset.size) || asset.size <= 0) throw new Error('이 PC에 맞는 로컬 AI 설치 파일을 찾지 못했습니다.');
    const expected = /^sha256:([a-f0-9]{64})$/i.exec(asset.digest || '')?.[1]?.toLowerCase() || null;
    return { tag: String(release.tag_name || '').replace(/^v/, ''), url: asset.browser_download_url, size: asset.size, sha256: expected };
  }

  async function download(url, destination, size, signal) {
    let address = url;
    let body = null;
    for (let hop = 0; hop <= 5; hop++) {
      const target = new URL(address);
      if (target.protocol !== 'https:' || target.port || !DOWNLOAD_HOSTS.has(target.hostname)) break;
      const response = await fetchImpl(target.href, { redirect: 'manual', signal });
      if (response.status === 200 && response.body) { body = response.body; break; }
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (![301, 302, 303, 307, 308].includes(response.status) || !location) throw new Error(`로컬 AI 다운로드 실패 (HTTP ${response.status})`);
      address = new URL(location, target).href;
    }
    if (!body) throw new Error('허용된 GitHub 다운로드 주소를 확인할 수 없습니다.');
    const partial = `${destination}.${randomUUID()}.part`;
    const hash = createHash('sha256');
    const speedOf = rateTracker();
    let received = 0, lastEmit = 0;
    try {
      const progress = new Transform({
        transform(chunk, _encoding, next) {
          received += chunk.length;
          if (received > size) { next(new Error('설치 파일 크기가 릴리스 정보와 다릅니다.')); return; }
          hash.update(chunk);
          if (now() - lastEmit >= 250) {
            lastEmit = now();
            onProgress({ type: 'runtime-download', received, total: size, percent: Math.round(received / size * 1000) / 10, bytesPerSecond: speedOf(received) });
          }
          next(null, chunk);
        }
      });
      await pipeline(Readable.fromWeb(body), progress, fsSync.createWriteStream(partial, { flags: 'wx' }), { signal });
      if (received !== size) throw new Error('설치 파일 크기가 릴리스 정보와 다릅니다.');
      await fs.rename(partial, destination);
      return { received, sha256: hash.digest('hex') };
    } catch (error) {
      await fs.rm(partial, { force: true }).catch(() => {});
      throw error;
    }
  }

  async function install() {
    if (installing) throw new Error('로컬 AI를 이미 설치하고 있습니다.');
    if (platform !== 'win32' || arch !== 'x64') throw new Error('내장 로컬 AI 설치는 Windows x64에서 사용할 수 있습니다.');
    const controller = new AbortController();
    installing = controller;
    let zip, staging;
    try {
      const release = await releaseInfo();
      if (!release.sha256 || !/^\d+\.\d+\.\d+$/.test(release.tag)) throw new Error('공식 런타임의 버전과 SHA-256을 확인할 수 없습니다.');
      controller.signal.throwIfAborted();
      await fs.mkdir(runtimeRoot, { recursive: true });
      zip = path.join(runtimeRoot, `ollama-${randomUUID()}.zip`);
      const folder = path.join(runtimeRoot, release.tag);
      if (await fs.stat(path.join(folder, 'ollama.exe')).catch(() => null)) return refresh();
      onProgress({ type: 'runtime-download', received: 0, total: release.size, percent: 0 });
      const downloaded = await download(release.url, zip, release.size, controller.signal);
      if (downloaded.sha256 !== release.sha256) throw new Error('로컬 AI 설치 파일의 SHA-256이 일치하지 않습니다.');
      controller.signal.throwIfAborted();
      onProgress({ type: 'runtime-download', status: 'extracting' });
      staging = await fs.mkdtemp(path.join(runtimeRoot, '.extract-'));
      await expandZip(zip, staging, { spawnProcess, platform });
      if (!(await fs.stat(path.join(staging, 'ollama.exe'))).isFile()) throw new Error('Ollama 실행 파일을 찾을 수 없습니다.');
      await fs.rename(staging, folder);
      version = release.tag;
      lastError = '';
      notify();
      onProgress({ type: 'runtime-download', received: release.size, total: release.size, percent: 100, done: true });
      return state();
    } catch (error) {
      if (controller.signal.aborted) {
        onProgress({ type: 'runtime-download', error: 'Ollama 설치를 취소했습니다.' });
        return state();
      }
      lastError = error.message;
      onProgress({ type: 'runtime-download', error: error.message });
      throw error;
    } finally {
      if (zip) await fs.rm(zip, { force: true }).catch(() => {});
      if (staging) await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
      installing = null;
    }
  }

  function cancelInstall() { installing?.abort(); return true; }

  async function pull(model, { signal } = {}) {
    if (pulling) throw new Error('다른 모델을 이미 내려받고 있습니다.');
    const controller = new AbortController();
    pulling = controller;
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    try {
      if (!config.externalUrl && !child) await start();
      const response = await api('/api/pull', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: model, stream: true }), signal: combined
      }, 24 * 60 * 60_000);
      if (!response.ok) throw new Error(`모델 다운로드 실패 (HTTP ${response.status})`);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '', status = '', overall = { total: 0, completed: 0 };
      const speedOf = rateTracker();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || '';
        for (const line of lines) {
          const event = parsePullLine(line);
          if (!event) continue;
          if (event.error) throw new Error(event.error);
          status = event.status || status;
          if (event.total) { overall = { total: Math.max(overall.total, event.total), completed: event.completed }; }
          onProgress({ type: 'model-pull', model, status, total: event.total, completed: event.completed, percent: event.percent,
            bytesPerSecond: speedOf(event.completed) });
        }
      }
      if (buffer.trim()) {
        const event = parsePullLine(buffer);
        if (event?.error) throw new Error(event.error);
        status = event?.status || status;
      }
      combined.throwIfAborted();
      if (status !== 'success') throw new Error('모델 다운로드가 끝나기 전에 서버 연결이 끊겼습니다.');
      onProgress({ type: 'model-pull', model, status: 'done', total: overall.total, completed: overall.total, percent: 100, done: true });
      await refresh();
      return state();
    } catch (error) {
      if (combined.aborted) {
        onProgress({ type: 'model-pull', model, error: '모델 다운로드를 취소했습니다.' });
        return state();
      }
      lastError = error.message;
      onProgress({ type: 'model-pull', model, error: error.message });
      throw error;
    } finally { pulling = null; }
  }

  function cancelPull() { pulling?.abort(); return true; }

  async function remove(model) {
    if (!config.externalUrl && !child) await start();
    const response = await api('/api/delete', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: model }) });
    if (!response.ok) throw new Error(`모델을 삭제하지 못했습니다 (HTTP ${response.status})`);
    await refresh();
    return state();
  }

  async function recommend() {
    const [hardware, disk] = await Promise.all([
      detectHardware({ run: runHardwareProbe, platform }),
      freeDisk(directory).then(value => value ?? freeDisk(path.dirname(directory)))
    ]);
    return { hardware, disk, ...recommendModel(hardware, disk) };
  }

  return {
    state, refresh, install, cancelInstall, start, stop, pull, cancelPull, remove, recommend,
    setExternal: url => saveConfig({ externalUrl: url ? normalizeBaseUrl(url) : '' }),
    setAutoStart: value => saveConfig({ autoStart: value !== false }),
    baseURL: () => state().baseURL,
    dispose: () => stop()
  };
}

module.exports = { createOllamaManager, recommendModel, detectHardware, normalizeBaseUrl, parseTags, parsePullLine, TIERS, DEFAULT_PORT };

'use strict';

/** Launch Electron and announce readiness only when Chromium has a ClassTime page target. */
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const { spawn, spawnSync } = require('node:child_process');
const { appPageUrl, appPageFile } = require('../electron/app-page.cjs');

const ROOT = path.resolve(__dirname, '..');
const PORT_MAIN = 9229;
const PORT_RENDERER = 9222;
const READY_TIMEOUT_MS = 60000;
const POLL_MS = 250;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function isClassTimePage(target, role) {
  return Boolean(target && target.type === 'page' && target.webSocketDebuggerUrl &&
    target.url === appPageUrl(role));
}

function isPortOccupied(port) {
  return new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port });
    let done = false;
    const finish = busy => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(busy);
    };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.setTimeout(1200, () => finish(false));
  });
}

function getTargets() {
  return new Promise(resolve => {
    const req = http.get({ hostname: '127.0.0.1', port: PORT_RENDERER, path: '/json/list', timeout: 1500 }, res => {
      if (res.statusCode !== 200) { res.resume(); resolve([]); return; }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', s => { body += s; if (body.length > 200000) req.destroy(); });
      res.on('end', () => {
        try { const parsed = JSON.parse(body); resolve(Array.isArray(parsed) ? parsed : []); }
        catch { resolve([]); }
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve([]));
  });
}

function stopTree(child) {
  if (!child?.pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true });
  } else {
    try { child.kill('SIGTERM'); } catch { /* process already exited */ }
  }
}

async function run(role) {
  require('./ensure-sandbox.cjs');
  process.stdout.write('CLASSTIME_DEBUG_START\n');
  if (!['student', 'teacher'].includes(role)) throw new Error('학생 또는 선생님 모드를 지정해야 합니다.');

  for (const port of [PORT_MAIN, PORT_RENDERER]) {
    if (await isPortOccupied(port)) {
      throw new Error(`127.0.0.1:${port} 포트가 이미 사용 중입니다. 이전 ClassTime 디버그 앱을 종료하고 다시 실행하세요.`);
    }
  }

  // Use Node directly, not npm.ps1 (blocked by default PowerShell policies on many Windows PCs).
  const vitePackageFile = require.resolve('vite/package.json', { paths: [ROOT] });
  const vitePackage = JSON.parse(fs.readFileSync(vitePackageFile, 'utf8'));
  const viteCommand = typeof vitePackage.bin === 'string' ? vitePackage.bin : vitePackage.bin?.vite;
  if (!viteCommand) throw new Error('Vite 실행 파일을 찾을 수 없습니다. npm.cmd install을 확인하세요.');
  const vite = path.resolve(path.dirname(vitePackageFile), viteCommand);
  const result = spawnSync(process.execPath, [vite, 'build'], { cwd: ROOT, stdio: 'inherit', timeout: 120000 });
  if (result.error || result.status !== 0) throw new Error(`UI 빌드 실패: ${result.error?.message || `exit ${result.status}`}`);
  for (const appRole of ['student', 'teacher']) {
    if (!fs.existsSync(appPageFile(path.join(ROOT, 'dist'), appRole))) {
      throw new Error(`UI 빌드 파일을 찾을 수 없습니다: ${appPageFile(path.join(ROOT, 'dist'), appRole)}`);
    }
  }

  const electronPath = require.resolve('electron', { paths: [ROOT] });
  const electronBinary = require(electronPath);
  const child = spawn(electronBinary, [
    '--inspect=127.0.0.1:9229', '--remote-debugging-port=9222',
    '--remote-debugging-address=127.0.0.1', '.', `--${role}`, '--classtime-vscode-debug'
  ], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, ELECTRON_ENABLE_LOGGING: '1' }, windowsHide: false });

  let exited = false;
  child.on('exit', code => { exited = true; process.exitCode = code ?? 1; });
  child.on('error', err => { exited = true; process.exitCode = 1; console.error(`[ClassTime] Electron 실행 오류: ${err.message}`); });
  const stop = () => { stopTree(child); process.exit(0); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  const began = Date.now();
  let lastTargets = [];
  while (!exited && Date.now() - began < READY_TIMEOUT_MS) {
    lastTargets = await getTargets();
    if (lastTargets.some(target => isClassTimePage(target, role))) {
      process.stdout.write(`ClassTime ${role} 디버깅 준비 완료 (9229 / 9222)\n`);
      process.stdout.write('CLASSTIME_DEBUG_READY\n');
      return;
    }
    await sleep(POLL_MS);
  }
  if (!exited) stopTree(child);
  const urls = lastTargets.map(t => `${t.type || '?'}: ${t.url || '(no URL)'}`).join(', ');
  throw new Error(`Electron 화면 디버깅 대상 준비 실패 (${READY_TIMEOUT_MS / 1000}초). ` +
    `현재 대상: ${urls || '없음'}. Electron 앱 오류 또는 포트 설정을 확인하세요.`);
}

if (require.main === module) {
  run(process.argv[2]).catch(error => {
    console.error('[ClassTime Debug] ' + error.message);
    process.exitCode = 1;
  });
}

module.exports = { isClassTimePage, isPortOccupied, getTargets };

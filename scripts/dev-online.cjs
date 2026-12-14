'use strict';
// Development launcher for the online teacher/student apps (no installer build).
//
//   node scripts/dev-online.cjs teacher|student|both [--watch] [--fresh]
//
// - Server: read from a private profile JSON outside the repository (the same shape as the
//   private installer profile). Path: CLASSTIME_DEV_PROFILE or <home>/.classtime/dev-online.json.
//   Only the public endpoints and the publishable key are used; a secret key is refused.
// - Data: each role uses <home>/.classtime/dev-data/<role> (CLASSTIME_DEV_DATA overrides the root),
//   never the installed apps' %APPDATA%\ClassTime Student|Teacher. --fresh uses a new empty folder.
// - --watch: rebuilds the UI on change, saves the open file and reloads each window.
//   Changes under electron/ or core/ need a restart (Ctrl+C, run again).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn, spawnSync } = require('node:child_process');
const { validateBuildCloudProfile, ENV_NAMES } = require('../electron/cloud/config.cjs');

const ROOT = path.resolve(__dirname, '..');
// Renderer debug ports for reload. Not the VS Code debug ports (9222/9223), so both launchers can run at once.
const PORTS = { student: 9224, teacher: 9225 };
const HOME_DIR = path.join(os.homedir(), '.classtime');

function parseArgs(argv) {
  const target = argv.find(a => !a.startsWith('--')) || 'both';
  if (!['teacher', 'student', 'both'].includes(target)) throw new Error('사용법: node scripts/dev-online.cjs teacher|student|both [--watch] [--fresh]');
  return { roles: target === 'both' ? ['teacher', 'student'] : [target], watch: argv.includes('--watch'), fresh: argv.includes('--fresh') };
}

function profileFile(env = process.env) {
  return path.resolve(env.CLASSTIME_DEV_PROFILE || path.join(HOME_DIR, 'dev-online.json'));
}

function loadProfile(env = process.env) {
  const file = profileFile(env);
  const relative = path.relative(ROOT, file);
  if (!relative.startsWith('..') && !path.isAbsolute(relative)) throw new Error('개발 서버 설정 파일은 저장소 밖에 두세요.');
  if (!fs.existsSync(file)) {
    throw new Error(`개발 서버 설정 파일이 없습니다: ${file}\n비공개 설치본용 프로필 JSON을 이 위치에 복사하거나 CLASSTIME_DEV_PROFILE로 경로를 지정하세요.`);
  }
  const profile = validateBuildCloudProfile(JSON.parse(fs.readFileSync(file, 'utf8')));
  if (profile.profile !== 'private-classroom') throw new Error('private-classroom 프로필만 사용할 수 있습니다.');
  return { file, endpoints: profile.endpoints };
}

function cloudEnv(endpoints, base = process.env) {
  const env = { ...base };
  for (const [key, name] of Object.entries(ENV_NAMES)) env[name] = endpoints[key];
  return env;
}

function dataDir(role, { fresh = false, env = process.env } = {}) {
  const root = path.resolve(env.CLASSTIME_DEV_DATA || path.join(HOME_DIR, 'dev-data'));
  const dir = fresh ? path.join(root, `${role}-${new Date().toISOString().replace(/[:.]/g, '-')}`) : path.join(root, role);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function electronArgs(role, dir) {
  return [`--remote-debugging-port=${PORTS[role]}`, '--remote-debugging-address=127.0.0.1', '.', `--${role}`, `--classtime-data=${dir}`, '--classtime-vscode-debug'];
}

// Run node scripts directly (no shell): same steps as npm run build:ui.
const VITE = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
const run = args => {
  const r = spawnSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`node ${args.join(' ')} 실패`);
};

function getJson(port, pathname) {
  return new Promise(resolve => {
    const req = http.get({ hostname: '127.0.0.1', port, path: pathname, timeout: 1500 }, res => {
      let body = ''; res.setEncoding('utf8'); res.on('data', c => { body += c; });
      res.on('end', () => { try { resolve(JSON.parse(body)); } catch { resolve([]); } });
    });
    req.on('timeout', () => req.destroy()); req.on('error', () => resolve([]));
  });
}

// Save the open lesson/workspace through the app's own flush hook, then reload the page.
async function reloadRole(role) {
  const targets = await getJson(PORTS[role], '/json/list');
  for (const t of Array.isArray(targets) ? targets : []) {
    if (t.type !== 'page' || !String(t.url).startsWith('classtime://') || !t.webSocketDebuggerUrl) continue;
    await new Promise(resolve => {
      const ws = new WebSocket(t.webSocketDebuggerUrl);
      const done = () => { try { ws.close(); } catch { /* closed */ } resolve(); };
      const timer = setTimeout(done, 8000);
      ws.onerror = () => { clearTimeout(timer); done(); };
      ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: {
        expression: '(async () => { try { await window.__classtimeFlush?.(true); } catch {} })()', awaitPromise: true } }));
      ws.onmessage = msg => {
        const data = JSON.parse(String(msg.data));
        if (data.id === 1) ws.send(JSON.stringify({ id: 2, method: 'Page.reload', params: { ignoreCache: true } }));
        else if (data.id === 2) { clearTimeout(timer); done(); }
      };
    });
  }
}

function watchUi(roles) {
  // vite --watch writes dist/; reload once a build settles.
  const child = spawn(process.execPath, [VITE, 'build', '--watch'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'] });
  let first = true, timer = null;
  child.stdout.on('data', chunk => {
    const text = String(chunk); process.stdout.write(text);
    if (!/built in/i.test(text)) return;
    if (first) { first = false; return; }
    clearTimeout(timer);
    timer = setTimeout(async () => {
      for (const role of roles) await reloadRole(role);
      console.log(`[dev-online] UI 변경을 반영했습니다: ${roles.join(', ')}`);
    }, 300);
  });
  return child;
}

async function main() {
  const { roles, watch, fresh } = parseArgs(process.argv.slice(2));
  const { file, endpoints } = loadProfile();
  console.log(`[dev-online] 서버: ${endpoints.apiBaseUrl} (설정: ${file})`);
  run(['scripts/ensure-sandbox.cjs']);
  run([VITE, 'build']);
  run(['scripts/check-ui-build.cjs']);
  const electron = require('electron');
  const env = cloudEnv(endpoints);
  const children = roles.map(role => {
    const dir = dataDir(role, { fresh });
    console.log(`[dev-online] ${role === 'teacher' ? '교사' : '학생'} 프로그램 · 데이터: ${dir}`);
    return spawn(electron, electronArgs(role, dir), { cwd: ROOT, env, stdio: 'inherit' });
  });
  const watcher = watch ? watchUi(roles) : null;
  let open = children.length;
  const stopAll = () => { watcher?.kill(); for (const c of children) if (c.exitCode === null) c.kill(); };
  for (const c of children) c.on('exit', () => { if (--open === 0) { watcher?.kill(); process.exit(0); } });
  process.once('SIGINT', stopAll); process.once('SIGTERM', stopAll);
}

if (require.main === module) main().catch(error => { console.error(`[dev-online] ${error.message}`); process.exit(1); });
module.exports = { parseArgs, profileFile, loadProfile, cloudEnv, dataDir, electronArgs, PORTS };

#!/usr/bin/env node
'use strict';
/*
 * ClassTime backend CLI helper (Supabase CLI, Wrangler, Resend CLI). Read-only by design.
 *
 *   node scripts/backend-env.cjs check        CLI install + pinned versions + local dev readiness (offline, default)
 *   node scripts/backend-env.cjs versions     Installed CLI versions vs package.json pins (offline)
 *   node scripts/backend-env.cjs local        Docker, WSL2, ports, workerd/local R2 readiness (offline)
 *   node scripts/backend-env.cjs auth         Login state of each CLI (network, read-only; prints no secrets)
 *   node scripts/backend-env.cjs migrations   Repo migrations vs manifest (offline); add --remote to compare
 *                                             with the ClassTime project's history via `supabase migration list`
 *   node scripts/backend-env.cjs status       versions + local + auth + migrations --remote
 *
 * Options: --json, --strict (warnings fail).
 *
 * Never runs: db push/reset/pull, migration repair/up, deploy, secret put, r2 object put/delete,
 * email send, domain/API-key creation, login/logout. CLIs run through `node <bin>` so the
 * PowerShell execution policy (npx.ps1) and .cmd shims do not matter.
 */
const fs = require('fs');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const IS_WIN = process.platform === 'win32';
const PROJECT_REF = 'ubwtikzzocuusknonxwp';
const WORKER = 'classtime-api-dev';
const BUCKET = 'classtime-dev';

// Ports the local stacks use by default (supabase/config.toml defaults, wrangler dev).
const PORTS = [
  { port: 54321, use: 'Supabase API (Kong)' },
  { port: 54322, use: 'Supabase Postgres' },
  { port: 54323, use: 'Supabase Studio' },
  { port: 54324, use: 'Supabase Mailpit (local mail)' },
  { port: 54327, use: 'Supabase Analytics' },
  { port: 8787, use: 'wrangler dev' },
  { port: 9229, use: 'wrangler dev inspector' },
];

const CLIS = {
  supabase: { pkg: 'supabase', bin: 'supabase', versionArgs: ['--version'] },
  wrangler: { pkg: 'wrangler', bin: 'wrangler', versionArgs: ['--version'] },
  resend: { pkg: 'resend-cli', bin: 'resend', versionArgs: ['--version'] },
};

const args = process.argv.slice(2);
const command = (args.find(a => !a.startsWith('--')) || 'check').toLowerCase();
const flag = name => args.includes('--' + name);

const results = [];
const record = (level, area, message) => results.push({ level, area, message });
const ok = (a, m) => record('ok', a, m);
const warn = (a, m) => record('warn', a, m);
const fail = (a, m) => record('fail', a, m);
const info = (a, m) => record('info', a, m);

const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, ''));
const exists = p => { try { fs.statSync(p); return true; } catch { return false; } };

// Strip anything that looks like a credential before it can reach the console.
const SECRET_RE = /(sbp_[A-Za-z0-9]{8,}|re_[A-Za-z0-9_]{8,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_.-]+|Bearer\s+\S+)/g;
const scrub = s => String(s || '').replace(SECRET_RE, '[redacted]');

/* --------------------------------------------------------------- CLI runner */

function cliEntry(name) {
  const c = CLIS[name];
  try {
    const pj = require.resolve(c.pkg + '/package.json', { paths: [ROOT] });
    const meta = readJson(pj);
    const bin = typeof meta.bin === 'string' ? meta.bin : meta.bin && meta.bin[c.bin];
    if (!bin) return null;
    return { script: path.join(path.dirname(pj), bin), version: meta.version };
  } catch { return null; }
}

function runCli(name, cliArgs, opts = {}) {
  const e = cliEntry(name);
  if (!e) return { status: -1, stdout: '', stderr: `${name} is not installed (npm.cmd install)` };
  const r = spawnSync(process.execPath, [e.script, ...cliArgs], {
    cwd: opts.cwd || ROOT,
    encoding: 'utf8',
    timeout: opts.timeout || 60000,
    input: '', // never wait for an interactive prompt
    env: { ...process.env, CI: '1', NO_COLOR: '1', WRANGLER_SEND_METRICS: 'false', ...(opts.env || {}) },
  });
  return { status: r.status ?? -1, stdout: r.stdout || '', stderr: r.stderr || '', error: r.error };
}

function pinnedVersion(pkg) {
  const pj = readJson(path.join(ROOT, 'package.json'));
  return (pj.devDependencies || {})[pkg] || (pj.dependencies || {})[pkg] || null;
}

/* ----------------------------------------------------------------- versions */

function checkVersions() {
  for (const [name, c] of Object.entries(CLIS)) {
    const pin = pinnedVersion(c.pkg);
    const e = cliEntry(name);
    if (!pin) { fail('versions', `${c.pkg} is not in package.json devDependencies`); continue; }
    if (!/^\d+\.\d+\.\d+$/.test(pin)) warn('versions', `${c.pkg} pin "${pin}" is a range; use an exact version (npm install --save-exact)`);
    if (!e) { fail('versions', `${c.pkg}@${pin} not installed (run: npm.cmd install)`); continue; }
    if (e.version !== pin) { fail('versions', `${c.pkg}: installed ${e.version}, package.json pins ${pin} (run: npm.cmd install)`); continue; }
    const r = runCli(name, c.versionArgs, { timeout: 30000 });
    const reported = (r.stdout.match(/\d+\.\d+\.\d+/) || [])[0];
    if (r.status !== 0 || reported !== pin) fail('versions', `${name} --version failed or reported ${reported || '?'} (expected ${pin})`);
    else ok('versions', `${name} ${pin} (npm package ${c.pkg}, run with npx.cmd ${name} ...)`);
  }
  const [maj, min] = process.versions.node.split('.').map(Number);
  if (maj < 22 || (maj === 22 && min < 12)) fail('versions', `Node ${process.versions.node}: wrangler 4 needs >= 22.12`);
  else ok('versions', `Node ${process.versions.node} satisfies wrangler (>=22.12) and resend-cli (>=22)`);
  // CI replays migrations with its own pinned CLI; report it so the two pins stay visible.
  const wf = path.join(ROOT, '.github', 'workflows', 'cloud-database-replay.yml');
  if (exists(wf)) {
    const m = /supabase@(\d+\.\d+\.\d+)/.exec(fs.readFileSync(wf, 'utf8'));
    const pin = pinnedVersion('supabase');
    if (m && pin && m[1].split('.')[0] !== pin.split('.')[0]) {
      info('versions', `CI replay workflow pins supabase@${m[1]} (v${m[1].split('.')[0]}); local dev uses ${pin}. See docs/AGENT_ENVIRONMENT.md 11.2 before moving CI to v3`);
    }
  }
}

/* -------------------------------------------------------------------- local */

function portFree(port) {
  return new Promise(resolve => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.once('listening', () => s.close(() => resolve(true)));
    s.listen(port, '127.0.0.1');
  });
}

function tool(cmd, cmdArgs) {
  const r = spawnSync(cmd, cmdArgs, { encoding: IS_WIN && cmd === 'wsl.exe' ? 'utf16le' : 'utf8', timeout: 20000 });
  if (r.error) return null;
  return { status: r.status, out: ((r.stdout || '') + (r.stderr || '')).replace(/\0/g, '').trim() };
}

async function checkLocal() {
  // Docker: needed by `supabase start` (local Postgres/Auth/Storage). Not needed by wrangler dev.
  const d = tool('docker', ['--version']);
  if (!d || d.status !== 0) {
    warn('local', 'Docker not installed: `supabase start` / `supabase db reset` (local) unavailable. Install Docker Desktop (needs admin + WSL2) — see docs/AGENT_ENVIRONMENT.md 11.5');
  } else {
    ok('local', d.out.split(/\r?\n/)[0]);
    const e = tool('docker', ['info', '--format', '{{.ServerVersion}} {{.OperatingSystem}}']);
    if (!e || e.status !== 0) warn('local', 'Docker engine is not running (start Docker Desktop)');
    else ok('local', `Docker engine running: ${e.out.split(/\r?\n/)[0]}`);
  }
  if (IS_WIN) {
    const w = tool('wsl.exe', ['--status']);
    if (!w) warn('local', 'wsl.exe not found');
    else if (w.status !== 0 || /not installed|설치되어 있지 않습니다/i.test(w.out)) warn('local', 'WSL2 not installed (Docker Desktop backend). Run `wsl --install` as admin, then reboot — not done automatically');
    else ok('local', 'WSL installed');
  }
  // Ports
  const busy = [];
  for (const p of PORTS) if (!(await portFree(p.port))) busy.push(`${p.port} (${p.use})`);
  if (busy.length) warn('local', `ports in use: ${busy.join(', ')} — another worktree's stack may be running; stop it or change ports in supabase/config.toml / wrangler dev --port`);
  else ok('local', `default ports free: ${PORTS.map(p => p.port).join(', ')}`);
  // workerd (wrangler local runtime incl. R2 emulation)
  const wd = (() => { try { return require.resolve('workerd/package.json', { paths: [path.dirname(require.resolve('wrangler/package.json', { paths: [ROOT] }))] }); } catch { return null; } })();
  if (!wd) fail('local', 'workerd not found (wrangler local runtime); run npm.cmd install');
  else ok('local', `workerd ${readJson(wd).version} present: wrangler dev runs Workers + R2/KV/D1 locally (state in .wrangler/, git-ignored)`);
  // Repo config files
  if (exists(path.join(ROOT, 'supabase', 'config.toml'))) ok('local', 'supabase/config.toml present');
  else info('local', 'supabase/config.toml absent: CI creates it with `supabase init`; locally run `npx.cmd supabase init` (do not commit before updating CI) — docs 11.2');
  const wr = ['wrangler.jsonc', 'wrangler.json', 'wrangler.toml'].flatMap(f => [f, path.join('workers', 'api', f)]).find(f => exists(path.join(ROOT, f)));
  if (wr) ok('local', `wrangler config: ${wr}`);
  else info('local', `no Worker source/wrangler config yet (remote ${WORKER} is an empty Worker); create it in the backend step`);
  for (const f of ['.env', '.dev.vars', 'supabase/.temp/project-ref', '.wrangler/state']) {
    const r = spawnSync('git', ['check-ignore', '-q', '--', f], { cwd: ROOT });
    if (r.status !== 0) fail('local', `${f} is NOT git-ignored`);
  }
}

/* ---------------------------------------------------------------- migrations */

function localMigrations() {
  const dir = path.join(ROOT, 'supabase', 'migrations');
  if (!exists(dir)) return [];
  return fs.readdirSync(dir).filter(f => /^\d{14}_.+\.sql$/.test(f)).sort();
}

function checkMigrationsOffline() {
  const manifestPath = path.join(ROOT, 'supabase', 'migration-manifest.json');
  if (!exists(manifestPath)) { fail('migrations', 'supabase/migration-manifest.json missing'); return null; }
  const manifest = readJson(manifestPath);
  const files = localMigrations();
  let bad = 0;
  for (const m of manifest.remote_migrations) {
    const p = path.join(ROOT, m.path);
    if (!exists(p)) { fail('migrations', `missing ${m.path}`); bad++; continue; }
    const bytes = fs.readFileSync(p);
    if (bytes.length !== m.bytes || crypto.createHash('md5').update(bytes).digest('hex') !== m.md5) {
      fail('migrations', `${path.basename(m.path)} differs from the recorded original (never edit applied migrations)`); bad++;
    }
  }
  const known = new Set(manifest.remote_migrations.map(m => path.basename(m.path)));
  // Reviewed repo-only migrations awaiting a user-approved remote apply: pinned by bytes/MD5 like the
  // originals so they cannot change silently after review. Unlisted new files still warn below.
  const pending = manifest.pending_migrations || [];
  for (const m of pending) {
    const p = path.join(ROOT, m.path);
    if (known.has(path.basename(m.path))) { fail('migrations', `${path.basename(m.path)} is listed as both applied and pending`); continue; }
    if (!exists(p)) { fail('migrations', `missing pending ${m.path}`); continue; }
    const bytes = fs.readFileSync(p);
    if (bytes.length !== m.bytes || crypto.createHash('md5').update(bytes).digest('hex') !== m.md5) {
      fail('migrations', `${path.basename(m.path)} differs from its reviewed pending record (add a new migration instead)`);
    }
  }
  if (pending.length) info('migrations', `${pending.length} reviewed migrations not yet applied remotely: ${pending.map(m => m.version).join(', ')} (apply only with user approval + classtime-deployment)`);
  const pendingNames = new Set(pending.map(m => path.basename(m.path)));
  const baseline = manifest.reconstructed_baseline && path.basename(manifest.reconstructed_baseline);
  const extra = files.filter(f => !known.has(f) && !pendingNames.has(f) && f !== baseline);
  if (!bad) ok('migrations', `${manifest.remote_migrations.length} archived originals match manifest bytes/MD5`);
  if (baseline) {
    if (files.includes(baseline)) info('migrations', `${baseline.slice(0, 14)} is the reconstructed auth baseline: not in the remote history by design, never push it to the existing project`);
    else fail('migrations', `reconstructed baseline ${baseline} missing`);
  }
  if (extra.length) warn('migrations', `new local migrations not yet applied remotely: ${extra.join(', ')} (apply only through review + classtime-deployment)`);
  return { manifest, files, baseline };
}

const VERSION_RE = /^\d{14}$/;

function parseMigrationList(text) {
  // Accepts `supabase migration list --output-format json` ({ migrations: [{ local, remote, time }] })
  // or the text table. CLI 2.x wraps text cells in backticks ("| `20261207144639` |"), so strip
  // them before matching; an unrecognised format yields [] and the caller must treat that as a failure.
  const norm = v => { const t = String(v == null ? '' : v).replace(/`/g, '').trim(); return VERSION_RE.test(t) ? t : null; };
  const trimmed = String(text || '').trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const data = JSON.parse(trimmed);
      const list = Array.isArray(data) ? data : data.migrations || [];
      return list.map(m => ({ local: norm(m.local), remote: norm(m.remote) })).filter(r => r.local || r.remote);
    } catch { return []; }
  }
  const rows = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const cells = line.split('|');
    if (cells.length < 2) continue;
    const local = norm(cells[0]), remote = norm(cells[1]);
    if (local || remote) rows.push({ local, remote });
  }
  return rows;
}

/**
 * Compare the remote history (rows from `supabase migration list`) with the archive. Three sets must
 * stay distinct: the remote history, the archived originals listed in migration-manifest.json
 * (remote_migrations), and the reconstructed auth baseline (local-only by design, never pushed).
 * Returns [{ level, message }]; an empty or partial comparison is a failure, never a pass.
 */
function compareMigrationHistory(rows, manifest, baselineFile) {
  const out = [];
  const add = (level, message) => out.push({ level, message });
  if (!rows.length) {
    add('fail', 'remote comparison produced no rows: `supabase migration list` output was not understood, so nothing was compared');
    return out;
  }
  const remote = new Set(rows.filter(r => r.remote).map(r => r.remote));
  const local = new Set(rows.filter(r => r.local).map(r => r.local));
  const archived = new Set(((manifest && manifest.remote_migrations) || []).map(m => String(m.version)));
  const baselineV = baselineFile ? path.basename(baselineFile).slice(0, 14) : null;
  const sorted = set => [...set].sort();

  if (!remote.size) add('fail', 'remote history is empty or unreadable (0 remote versions): cannot confirm the archive');
  const remoteNotArchived = sorted(remote).filter(v => !archived.has(v));
  const archivedNotRemote = sorted(archived).filter(v => !remote.has(v));
  const remoteNotLocal = sorted(remote).filter(v => !local.has(v));
  const localExtra = sorted(local).filter(v => !remote.has(v) && v !== baselineV);
  if (remoteNotArchived.length) add('fail', `remote migrations missing from migration-manifest.json: ${remoteNotArchived.join(', ')} — archive them (bytes + MD5) before writing new migrations`);
  if (archivedNotRemote.length) add('fail', `manifest lists migrations the remote history does not have: ${archivedNotRemote.join(', ')}`);
  if (remoteNotLocal.length) add('fail', `remote-only migrations (no file in supabase/migrations): ${remoteNotLocal.join(', ')}`);
  if (baselineV) {
    if (remote.has(baselineV)) add('fail', `reconstructed baseline ${baselineV} appears in the remote history — it must never be pushed to the existing project`);
    else if (!local.has(baselineV)) add('warn', `reconstructed baseline ${baselineV} was not listed locally by the CLI`);
  }
  if (localExtra.length) add('warn', `local-only migrations: ${localExtra.join(', ')} (pending review/apply)`);
  if (remote.size && !out.some(r => r.level === 'fail')) {
    const last = sorted(remote).slice(-1)[0];
    add('ok', `remote history matches the archive: ${remote.size} remote = ${archived.size} manifest originals = ${remote.size} local files (last ${last})${baselineV && local.has(baselineV) && !remote.has(baselineV) ? `; reconstructed baseline ${baselineV} is local-only by design` : ''}`);
  }
  return out;
}

function checkMigrationsRemote(offline) {
  // Read-only: lists the history table. Needs `supabase login` (or SUPABASE_ACCESS_TOKEN) and may
  // ask for the DB password (SUPABASE_DB_PASSWORD) depending on the token's privileges.
  const login = runCli('supabase', ['projects', 'list', '--output-format', 'json'], { timeout: 60000 });
  if (login.status !== 0) {
    warn('migrations', 'remote comparison skipped: Supabase CLI not logged in (run: npx.cmd supabase login)');
    info('migrations', 'Without CLI login, compare through the read-only MCP: list_migrations, or `node scripts/classtime-skills.cjs remote --input <fingerprint.json>`');
    return;
  }
  if (!offline || !offline.manifest) { fail('migrations', 'remote comparison needs supabase/migration-manifest.json'); return; }
  const linked = exists(path.join(ROOT, 'supabase', '.temp', 'project-ref'));
  if (!linked) {
    warn('migrations', `remote comparison skipped: this checkout is not linked (run once: npx.cmd supabase link --project-ref ${PROJECT_REF})`);
    return;
  }
  const r = runCli('supabase', ['migration', 'list', '--remote', '--output-format', 'json'], { timeout: 120000 });
  if (r.status !== 0) {
    const msg = scrub((r.stderr || r.stdout).split(/\r?\n/).filter(Boolean).slice(-1)[0] || 'failed');
    if (/AccessToken|access token|login/i.test(msg)) warn('migrations', 'remote comparison skipped: Supabase CLI not logged in (run: npx.cmd supabase login)');
    else if (/pooler|IPv4/i.test(msg)) warn('migrations', 'remote comparison needs a DB connection: run `npx.cmd supabase link --project-ref ' + PROJECT_REF + '` once, or set SUPABASE_DB_PASSWORD in your shell (never in a file)');
    else warn('migrations', `remote comparison failed: ${msg}`);
    info('migrations', 'Without CLI login, compare through the read-only MCP: list_migrations, or `node scripts/classtime-skills.cjs remote --input <fingerprint.json>`');
    return;
  }
  for (const x of compareMigrationHistory(parseMigrationList(r.stdout), offline.manifest, offline.baseline)) record(x.level, 'migrations', x.message);
}

/* --------------------------------------------------------------------- auth */

function checkAuth() {
  // Supabase
  const s = runCli('supabase', ['projects', 'list', '--output-format', 'json'], { timeout: 60000 });
  if (s.status !== 0) {
    if (/AccessToken/i.test(s.stdout + s.stderr)) warn('auth', 'supabase: not logged in (run: npx.cmd supabase login)');
    else warn('auth', `supabase: ${scrub((s.stdout + s.stderr).trim().split(/\r?\n/).pop())}`);
  } else {
    let projects = [];
    try { const j = JSON.parse(s.stdout); projects = Array.isArray(j) ? j : (j.projects || j.data || []); } catch {}
    const p = projects.find(x => (x.id || x.ref || x.reference_id) === PROJECT_REF);
    if (p) ok('auth', `supabase: logged in; ClassTime project ${PROJECT_REF} visible (${p.name || 'unnamed'})`);
    else warn('auth', `supabase: logged in, but project ${PROJECT_REF} is not visible to this account`);
    const linked = path.join(ROOT, 'supabase', '.temp', 'project-ref');
    if (exists(linked)) {
      const ref = fs.readFileSync(linked, 'utf8').trim();
      if (ref === PROJECT_REF) ok('auth', `supabase: repo linked to ${ref}`);
      else fail('auth', `supabase: repo linked to ${ref}, expected ${PROJECT_REF}`);
    } else info('auth', `supabase: repo not linked (optional): npx.cmd supabase link --project-ref ${PROJECT_REF}`);
  }
  // Wrangler
  const w = runCli('wrangler', ['whoami', '--json'], { timeout: 60000 });
  if (w.status !== 0) warn('auth', 'wrangler: not logged in (run: npx.cmd wrangler login)');
  else {
    let accounts = [];
    try { const j = JSON.parse(w.stdout.slice(w.stdout.indexOf('{'))); accounts = j.accounts || []; } catch {}
    ok('auth', `wrangler: logged in (${accounts.length} account${accounts.length === 1 ? '' : 's'})`);
    const wl = runCli('wrangler', ['deployments', 'list', '--name', WORKER, '--json'], { timeout: 60000 });
    if (wl.status === 0) ok('auth', `wrangler: Worker ${WORKER} readable`);
    else warn('auth', `wrangler: cannot read Worker ${WORKER}: ${scrub((wl.stderr || wl.stdout).trim().split(/\r?\n/).pop())}`);
    const rb = runCli('wrangler', ['r2', 'bucket', 'info', BUCKET], { timeout: 60000 });
    if (rb.status === 0) ok('auth', `wrangler: R2 bucket ${BUCKET} readable`);
    else warn('auth', `wrangler: cannot read R2 bucket ${BUCKET}: ${scrub((rb.stderr || rb.stdout).trim().split(/\r?\n/).pop())}`);
  }
  // Resend
  const r = runCli('resend', ['whoami', '--json'], { timeout: 60000 });
  if (r.status !== 0) warn('auth', 'resend: not logged in (run: npx.cmd resend login --web)');
  else {
    ok('auth', 'resend: logged in');
    const d = runCli('resend', ['domains', 'list', '--json'], { timeout: 60000 });
    if (d.status === 0) {
      let n = '?'; try { const j = JSON.parse(d.stdout); n = (j.data || j).length; } catch {}
      ok('auth', `resend: domains readable (${n})`);
    } else warn('auth', 'resend: domains list failed (key may be sending-only)');
  }
  info('auth', 'Credentials live in each CLI\'s per-user store, never in this repo: Supabase in the OS credential store (Windows Credential Manager), Wrangler in its user config dir, Resend as a profile in its user config dir (%APPDATA%\\resend on Windows) with the key in the OS secure storage');
}

/* ------------------------------------------------------------------ output */

function print(asJson) {
  if (asJson) { console.log(JSON.stringify(results, null, 2)); return; }
  const icon = { ok: '[ OK ]', warn: '[WARN]', fail: '[FAIL]', info: '[INFO]' };
  let area = '';
  for (const r of results) {
    if (r.area !== area) { area = r.area; console.log(`\n== ${area}`); }
    console.log(`${icon[r.level]} ${scrub(r.message)}`);
  }
  const n = l => results.filter(r => r.level === l).length;
  console.log(`\n${n('ok')} ok, ${n('warn')} warnings, ${n('fail')} failures`);
}

async function main() {
  switch (command) {
    case 'check': checkVersions(); await checkLocal(); checkMigrationsOffline(); break;
    case 'versions': checkVersions(); break;
    case 'local': await checkLocal(); break;
    case 'auth': checkAuth(); break;
    case 'migrations': { const off = checkMigrationsOffline(); if (flag('remote')) checkMigrationsRemote(off); break; }
    case 'status': { checkVersions(); await checkLocal(); checkAuth(); const off = checkMigrationsOffline(); checkMigrationsRemote(off); break; }
    default:
      console.error(`Unknown command "${command}". Use: check | versions | local | auth | migrations [--remote] | status`);
      return 2;
  }
  print(flag('json'));
  if (results.some(r => r.level === 'fail')) return 1;
  if (flag('strict') && results.some(r => r.level === 'warn')) return 1;
  return 0;
}

if (require.main === module) main().then(code => { process.exitCode = code; });

module.exports = { checkVersions, checkLocal, checkMigrationsOffline, parseMigrationList, compareMigrationHistory, scrub, results, PORTS, CLIS };

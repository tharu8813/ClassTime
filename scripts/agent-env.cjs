#!/usr/bin/env node
'use strict';
/*
 * ClassTime agent environment helper (Windows / Linux / macOS).
 *
 *   node scripts/agent-env.cjs check      Report skills, links, MCP config, git safety, OS support (default)
 *   node scripts/agent-env.cjs link       Rebuild .claude/skills and .grok/skills from .agents/skills
 *   node scripts/agent-env.cjs install    Restore missing skills from skills-lock.json, then link
 *   node scripts/agent-env.cjs update     Update project skills with the official skills CLI, then link + check
 *   node scripts/agent-env.cjs restore    Restore .agents/skills from git (or the lock file), then link
 *   node scripts/agent-env.cjs platform   Show OS / tool compatibility only
 *
 * Options: --json (check only), --dry-run (link/install/restore), --strict (check: warnings fail).
 *
 * It never reads or prints token values, never touches user-global folders,
 * and never contacts Supabase, Cloudflare or Resend.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const MANIFEST_PATH = path.join(ROOT, '.agents', 'manifest.json');
const IS_WIN = process.platform === 'win32';
const args = process.argv.slice(2);
const command = (args.find(a => !a.startsWith('--')) || 'check').toLowerCase();
const flag = name => args.includes('--' + name);
const DRY = flag('dry-run');

const results = [];
const record = (level, area, message) => results.push({ level, area, message });
const ok = (a, m) => record('ok', a, m);
const warn = (a, m) => record('warn', a, m);
const fail = (a, m) => record('fail', a, m);
const info = (a, m) => record('info', a, m);

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
}
function rel(p) { return path.relative(ROOT, p).split(path.sep).join('/'); }
function lstat(p) { try { return fs.lstatSync(p); } catch { return null; } }
function exists(p) { try { fs.statSync(p); return true; } catch { return false; } }

function loadManifest() {
  if (!exists(MANIFEST_PATH)) {
    console.error('Missing .agents/manifest.json');
    process.exit(2);
  }
  return readJson(MANIFEST_PATH);
}

// Run a tool. On Windows npm/npx are .cmd shims, which Node only starts through a
// shell; calling the .cmd also avoids the PowerShell execution policy that blocks npx.ps1.
function run(tool, toolArgs, opts = {}) {
  const exe = IS_WIN && ['npm', 'npx'].includes(tool) ? tool + '.cmd' : tool;
  const useShell = IS_WIN && exe.endsWith('.cmd');
  for (const a of toolArgs) {
    if (useShell && /[&|<>^%"\s]/.test(a)) throw new Error('Unsafe argument for shell: ' + a);
  }
  // With a shell, pass one pre-validated command line (Node DEP0190).
  return spawnSync(useShell ? [exe, ...toolArgs].join(' ') : exe, useShell ? [] : toolArgs, {
    cwd: ROOT,
    encoding: 'utf8',
    shell: useShell,
    stdio: opts.inherit ? 'inherit' : 'pipe',
    timeout: opts.timeout || 60000,
    env: { ...process.env, ...(opts.env || {}) },
  });
}
function version(tool, toolArgs = ['--version']) {
  try {
    const r = run(tool, toolArgs, { timeout: 30000 });
    if (r.status !== 0) return null;
    return (r.stdout || '').trim().split(/\r?\n/)[0];
  } catch { return null; }
}

/* ------------------------------------------------------------------ links */

function linkTargetFor(agentDir, name) {
  return path.join(ROOT, '.agents', 'skills', name);
}

// Is `entry` a link (symlink or junction) that resolves to the canonical skill?
function linkState(entry, target) {
  const st = lstat(entry);
  if (!st) return 'missing';
  if (st.isSymbolicLink()) {
    let raw;
    try { raw = fs.readlinkSync(entry); } catch { return 'broken'; }
    let real;
    try { real = fs.realpathSync(entry); } catch { return 'broken'; }
    if (path.resolve(real) !== path.resolve(fs.realpathSync(target))) return 'wrong-target';
    // Junctions are always absolute (and local to this checkout); that is fine.
    // A true symlink with an absolute target is the portability problem we fix.
    const isJunction = IS_WIN && path.isAbsolute(raw) && isWinJunction(entry);
    if (path.isAbsolute(raw) && !isJunction) return 'absolute';
    return 'ok';
  }
  if (st.isDirectory()) {
    return exists(path.join(entry, '.agent-env-copy')) ? 'copy' : 'foreign';
  }
  return 'foreign';
}

function isWinJunction(entry) {
  // fsutil ships with Windows; its text is localized, so match the reparse tag
  // IO_REPARSE_TAG_MOUNT_POINT (0xa0000003) instead of the words "Mount Point".
  const r = spawnSync('fsutil', ['reparsepoint', 'query', entry], { encoding: 'latin1' });
  return r.status === 0 && /0xa0000003/i.test(r.stdout || '');
}

function removeEntry(entry) {
  const st = lstat(entry);
  if (!st) return;
  if (st.isSymbolicLink()) {
    // rmdir removes Windows directory symlinks/junctions without touching the target.
    try { fs.unlinkSync(entry); } catch { fs.rmdirSync(entry); }
  } else {
    fs.rmSync(entry, { recursive: true, force: true });
  }
}

function copyDir(src, dest) {
  fs.cpSync(src, dest, { recursive: true, dereference: true });
  fs.writeFileSync(path.join(dest, '.agent-env-copy'),
    'Copied by scripts/agent-env.cjs from .agents/skills. Do not edit here; run `node scripts/agent-env.cjs link`.\n');
}

// Preferred order: relative symlink (portable, survives moving the repo) ->
// junction on Windows (no Developer Mode needed) -> plain copy.
// AGENT_ENV_LINK_MODE=symlink|junction|copy forces one mode (e.g. copy for tools that do not follow links).
function createLink(entry, target) {
  const forced = (process.env.AGENT_ENV_LINK_MODE || '').toLowerCase();
  if (forced === 'copy') { copyDir(target, entry); return 'copy'; }
  if (forced === 'junction' && IS_WIN) { fs.symlinkSync(target, entry, 'junction'); return 'junction'; }
  const relTarget = path.relative(path.dirname(entry), target);
  try { fs.symlinkSync(relTarget, entry, 'dir'); return 'symlink'; } catch (e) { if (forced === 'symlink') throw e; }
  if (IS_WIN) {
    try { fs.symlinkSync(target, entry, 'junction'); return 'junction'; } catch {}
  }
  copyDir(target, entry);
  return 'copy';
}

function canonicalSkills() {
  const dir = path.join(ROOT, '.agents', 'skills');
  if (!exists(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(d => d.isDirectory() && exists(path.join(dir, d.name, 'SKILL.md')))
    .map(d => d.name).sort();
}

function link(manifest) {
  const skills = canonicalSkills();
  let changed = 0;
  for (const [agent, dirRel] of Object.entries(manifest.agentSkillDirs)) {
    const agentDir = path.join(ROOT, dirRel);
    if (!DRY) fs.mkdirSync(agentDir, { recursive: true });
    for (const name of skills) {
      const entry = path.join(agentDir, name);
      const target = linkTargetFor(agentDir, name);
      const state = linkState(entry, target);
      if (state === 'ok') continue;
      if (state === 'foreign') {
        warn('link', `${rel(entry)} is a real folder not managed here; left untouched`);
        continue;
      }
      if (DRY) { info('link', `[dry-run] would (re)create ${rel(entry)} (${state})`); changed++; continue; }
      removeEntry(entry);
      const how = createLink(entry, target);
      ok('link', `${rel(entry)} -> .agents/skills/${name} (${how}, was ${state})`);
      changed++;
    }
    // Remove managed entries whose canonical skill is gone.
    if (exists(agentDir)) {
      for (const name of fs.readdirSync(agentDir)) {
        if (skills.includes(name)) continue;
        const entry = path.join(agentDir, name);
        const st = lstat(entry);
        const managed = st && (st.isSymbolicLink() || exists(path.join(entry, '.agent-env-copy')));
        if (!managed) continue;
        let pointsHere = true;
        if (st.isSymbolicLink()) {
          const raw = fs.readlinkSync(entry);
          pointsHere = /[\\/]\.agents[\\/]skills[\\/]/.test(path.resolve(agentDir, raw) + path.sep);
        }
        if (!pointsHere) continue;
        if (DRY) { info('link', `[dry-run] would remove stale ${rel(entry)}`); changed++; continue; }
        removeEntry(entry);
        ok('link', `removed stale ${rel(entry)}`);
        changed++;
      }
    }
  }
  if (!changed) ok('link', `all agent folders already point at .agents/skills (${skills.length} skills)`);
}

/* ------------------------------------------------------------------ checks */

function parseFrontmatterName(file) {
  const text = fs.readFileSync(file, 'utf8');
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return null;
  const n = /^name:\s*["']?([^"'\r\n]+)["']?\s*$/m.exec(m[1]);
  return n ? n[1].trim() : null;
}

function gitIgnored(relPath) {
  const r = spawnSync('git', ['check-ignore', '-q', '--', relPath], { cwd: ROOT });
  return r.status === 0;
}
function gitTracked(relPath) {
  const r = spawnSync('git', ['ls-files', '--error-unmatch', '--', relPath], { cwd: ROOT, encoding: 'utf8' });
  return r.status === 0;
}

function checkSkills(manifest) {
  const lock = exists(path.join(ROOT, manifest.lockFile)) ? readJson(path.join(ROOT, manifest.lockFile)) : null;
  if (!lock) fail('skills', `${manifest.lockFile} is missing`);
  const lockSkills = (lock && lock.skills) || {};
  const present = canonicalSkills();
  const expected = Object.keys(manifest.skills).sort();

  for (const name of expected) {
    const dir = path.join(ROOT, '.agents', 'skills', name);
    if (!present.includes(name)) { fail('skills', `${name}: missing in .agents/skills (run: node scripts/agent-env.cjs install)`); continue; }
    const fmName = parseFrontmatterName(path.join(dir, 'SKILL.md'));
    if (fmName !== name) warn('skills', `${name}: SKILL.md name is "${fmName}"`);
    const l = lockSkills[name];
    if (manifest.skills[name].source === 'local') continue; // project-authored, committed, not in the lock
    if (!l) { warn('skills', `${name}: not recorded in ${manifest.lockFile}`); continue; }
    if (l.source !== manifest.skills[name].source) warn('skills', `${name}: lock source ${l.source} differs from manifest ${manifest.skills[name].source}`);
    if (!/^[0-9a-f]{40}$/.test(l.commit || '')) warn('skills', `${name}: lock has no pinned commit`);
  }
  for (const name of present) {
    if (!expected.includes(name)) {
      if (manifest.removed[name]) warn('skills', `${name}: was removed on purpose (${manifest.removed[name].reason.split('.')[0]}). Remove it again or move it to "skills" in the manifest.`);
      else warn('skills', `${name}: installed but not listed in .agents/manifest.json`);
    }
  }
  for (const name of Object.keys(lockSkills)) {
    if (!present.includes(name)) warn('skills', `${name}: in ${manifest.lockFile} but not installed`);
  }
  const sources = {};
  for (const name of expected) if (lockSkills[name]) sources[lockSkills[name].source] = lockSkills[name].commit.slice(0, 7);
  ok('skills', `${present.filter(n => expected.includes(n)).length}/${expected.length} managed skills present; pinned: ` +
    Object.entries(sources).map(([s, c]) => `${s}@${c}`).join(', '));
}

function checkLinks(manifest) {
  const skills = canonicalSkills();
  for (const [agent, dirRel] of Object.entries(manifest.agentSkillDirs)) {
    const agentDir = path.join(ROOT, dirRel);
    if (!exists(agentDir)) { fail('links', `${dirRel} missing for ${agent} (run: node scripts/agent-env.cjs link)`); continue; }
    const counts = {};
    for (const name of skills) {
      const s = linkState(path.join(agentDir, name), linkTargetFor(agentDir, name));
      counts[s] = (counts[s] || 0) + 1;
    }
    const bad = Object.entries(counts).filter(([s]) => !['ok', 'copy'].includes(s));
    const summary = Object.entries(counts).map(([s, n]) => `${s}=${n}`).join(' ');
    if (bad.length) fail('links', `${dirRel} (${agent}): ${summary} -> run: node scripts/agent-env.cjs link`);
    else ok('links', `${dirRel} (${agent}): ${summary}`);
    if (counts.copy) warn('links', `${dirRel} uses copies; re-run link after every skills update`);
  }
  for (const [agent, dirRel] of Object.entries(manifest.nativeReaders || {})) {
    info('links', `${agent} reads ${dirRel} directly (no link needed)`);
  }
}

const SECRET_PATTERNS = [
  /\bBearer\s+[A-Za-z0-9._~+\/-]{12,}/i,
  /\bre_[A-Za-z0-9_]{16,}/,            // Resend key
  /\bsbp_[A-Za-z0-9]{20,}/,            // Supabase personal access token
  /\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/, // JWT (service_role/anon)
  /"(authorization|x-api-key|apikey|api_key|token|access_token)"\s*:\s*"(?!\$\{)[^"]{8,}"/i,
];

function checkMcp(manifest) {
  const file = path.join(ROOT, manifest.mcp.configFile);
  if (!exists(file)) { fail('mcp', `${manifest.mcp.configFile} missing`); return; }
  const raw = fs.readFileSync(file, 'utf8');
  let cfg;
  try { cfg = JSON.parse(raw.replace(/^﻿/, '')); } catch (e) { fail('mcp', `${manifest.mcp.configFile} is not valid JSON`); return; }
  if (SECRET_PATTERNS.some(re => re.test(raw))) fail('mcp', `${manifest.mcp.configFile} appears to contain a literal credential; use OAuth or \${ENV_VAR} instead`);
  else ok('mcp', `${manifest.mcp.configFile} contains no literal credentials`);

  const servers = cfg.mcpServers || {};
  for (const [name, spec] of Object.entries(manifest.mcp.servers)) {
    const s = servers[name];
    if (!s) { fail('mcp', `${name}: not configured`); continue; }
    let url;
    try { url = new URL(s.url); } catch { fail('mcp', `${name}: invalid url`); continue; }
    if (url.origin + url.pathname !== spec.url) warn('mcp', `${name}: url ${url.origin + url.pathname} differs from ${spec.url}`);
    if (url.protocol !== 'https:') fail('mcp', `${name}: not https`);
    for (const [k, v] of Object.entries(spec.requiredQuery || {})) {
      if (url.searchParams.get(k) !== v) fail('mcp', `${name}: query ${k} must be "${v}" (got "${url.searchParams.get(k)}")`);
    }
    const scope = spec.requiredQuery ? ' ' + Object.entries(spec.requiredQuery).map(([k, v]) => `${k}=${v}`).join(' ') : '';
    ok('mcp', `${name}: ${s.type || 'http'} ${spec.url}${scope} [${spec.auth}]`);
  }
  for (const name of Object.keys(servers)) {
    if (!manifest.mcp.servers[name]) warn('mcp', `${name}: configured but not in manifest`);
  }
  const local = path.join(ROOT, '.claude', 'settings.local.json');
  if (exists(local)) {
    try {
      const enabled = readJson(local).enabledMcpjsonServers || [];
      const missing = Object.keys(manifest.mcp.servers).filter(n => !enabled.includes(n));
      if (missing.length) warn('mcp', `Claude Code has not approved: ${missing.join(', ')} (approve on first start, or /mcp)`);
      else ok('mcp', 'Claude Code project approval present for all servers');
    } catch { warn('mcp', '.claude/settings.local.json unreadable'); }
  } else {
    info('mcp', 'Claude Code will ask to approve the .mcp.json servers on first start');
  }
  info('mcp', 'OAuth tokens are stored per user by each agent, never in this repo; authenticate with /mcp (Claude Code)');
}

function checkGit(manifest) {
  if (spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: ROOT }).status !== 0) {
    warn('git', 'not a git work tree; skipped'); return;
  }
  const mustIgnore = [
    '.claude/settings.local.json', '.env', '.env.local', '.dev.vars', '.mcp.local.json',
    ...Object.values(manifest.agentSkillDirs).map(d => d + '/supabase'),
  ];
  for (const p of mustIgnore) {
    if (gitIgnored(p)) ok('git', `${p} is ignored`);
    else fail('git', `${p} is NOT ignored`);
  }
  if (gitTracked('.claude/settings.local.json')) fail('git', '.claude/settings.local.json is tracked; run git rm --cached');
  for (const p of ['.agents/skills/supabase/SKILL.md', '.agents/skills/classtime-architecture/SKILL.md',
    '.agents/skills/classtime-architecture/assets/survey.json', '.agents/manifest.json', '.agents/sync-rules.json', 'skills-lock.json', '.mcp.json']) {
    if (gitIgnored(p)) fail('git', `${p} is ignored but must be committed`);
  }
  ok('git', 'canonical and ClassTime skills, manifest, lock file and .mcp.json are committable');
}

// ClassTime project skills (source "local"): structure, frontmatter, links, survey drift and the
// offline Supabase docs/snapshot check (no network; remote comparison is `classtime-skills.cjs remote`)
// and the agent guides check (AGENTS.md single source, skill table, links, personal paths, sync rules).
function checkLocalSkills() {
  const local = path.join(ROOT, 'scripts', 'classtime-skills.cjs');
  if (!exists(local)) { warn('local-skills', 'scripts/classtime-skills.cjs missing; ClassTime skills not checked'); return; }
  const { validate, drift, docs, guides } = require(local);
  for (const r of [...validate(), ...drift(), ...(docs ? docs() : []), ...(guides ? guides() : [])]) {
    const text = ['validate', 'docs', 'guides'].includes(r.area) && r.skill && r.skill !== '*' && r.skill !== '-' ? `${r.skill}: ${r.message}` : r.message;
    record(r.level, 'local-skills', text);
  }
}

// Backend CLIs (Supabase CLI, Wrangler, Resend CLI): pinned versions and the migration archive, offline.
function checkBackend() {
  const file = path.join(ROOT, 'scripts', 'backend-env.cjs');
  if (!exists(file)) { warn('backend', 'scripts/backend-env.cjs missing; backend CLIs not checked'); return; }
  const backend = require(file);
  backend.results.length = 0;
  backend.checkVersions();
  backend.checkMigrationsOffline();
  for (const r of backend.results) record(r.level, 'backend', r.message);
  info('backend', 'local stack, ports and login state: npm.cmd run backend:check / backend:status');
}

function checkGlobalDuplicates(manifest) {
  // Read-only: report names that also exist in user-global skill folders.
  const home = os.homedir();
  const globals = ['.claude/skills', '.agents/skills', '.grok/skills', '.codex/skills'].map(d => path.join(home, d));
  const dups = [];
  for (const g of globals) {
    if (!exists(g)) continue;
    for (const name of Object.keys(manifest.skills)) if (exists(path.join(g, name))) dups.push(`${name} (~/${rel2(home, g)})`);
  }
  if (dups.length) warn('global', `same skill also installed user-wide: ${dups.join(', ')} - project copy wins; not changed`);
  else ok('global', 'no managed skill is duplicated in user-global skill folders');
  info('global', 'Cloudflare and Resend MCP servers also expose these skills as cloudflare:* / resend:* in Claude Code; the project copies are the cross-agent baseline');
}
function rel2(base, p) { return path.relative(base, p).split(path.sep).join('/'); }

function checkPlatform() {
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  info('platform', `${process.platform} ${os.release()} (${process.arch}), Node ${process.versions.node}`);
  if (nodeMajor < 20) fail('platform', 'Node 20+ required (skills CLI)'); else ok('platform', 'Node version OK');
  const npx = version('npx');
  if (npx) ok('platform', `npx ${npx}${IS_WIN ? ' (via npx.cmd, avoids PowerShell execution policy)' : ''}`);
  else fail('platform', 'npx not found');
  const git = version('git');
  if (git) ok('platform', git); else fail('platform', 'git not found');
  if (IS_WIN) {
    const sym = spawnSync('git', ['config', '--get', 'core.symlinks'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim();
    info('platform', `git core.symlinks=${sym || 'unset'} (agent links are generated locally, so this does not matter)`);
    const probe = path.join(os.tmpdir(), `agent-env-probe-${process.pid}`);
    const t = path.join(probe, 't'); const l = path.join(probe, 'l');
    fs.mkdirSync(t, { recursive: true });
    let mode = 'copy';
    try { fs.symlinkSync('t', l, 'dir'); mode = 'symlink'; } catch {
      try { fs.symlinkSync(t, l, 'junction'); mode = 'junction'; } catch {}
    }
    fs.rmSync(probe, { recursive: true, force: true });
    info('platform', `link mode available: ${mode}${mode === 'symlink' ? '' : ' (enable Developer Mode for relative symlinks)'}`);
  }
  const shellNote = IS_WIN
    ? 'PowerShell: use npm.cmd / npx.cmd if npm.ps1 is blocked by execution policy'
    : 'POSIX shell: npm / npx work directly';
  info('platform', shellNote);
}

/* --------------------------------------------------------------- commands */

function print(asJson) {
  if (asJson) { console.log(JSON.stringify(results, null, 2)); return; }
  const icon = { ok: '[ OK ]', warn: '[WARN]', fail: '[FAIL]', info: '[INFO]' };
  let area = '';
  for (const r of results) {
    if (r.area !== area) { area = r.area; console.log(`\n== ${area}`); }
    console.log(`${icon[r.level]} ${r.message}`);
  }
  const n = l => results.filter(r => r.level === l).length;
  console.log(`\n${n('ok')} ok, ${n('warn')} warnings, ${n('fail')} failures`);
}

function exitCode() {
  if (results.some(r => r.level === 'fail')) return 1;
  if (flag('strict') && results.some(r => r.level === 'warn')) return 1;
  return 0;
}

function skillsCli(manifest, cliArgs) {
  const pkg = manifest.skillsCli || 'skills';
  console.log(`> npx${IS_WIN ? '.cmd' : ''} --yes ${pkg} ${cliArgs.join(' ')}`);
  if (DRY) return 0;
  const r = run('npx', ['--yes', pkg, ...cliArgs], { inherit: true, timeout: 600000 });
  if (r.error) { console.error(r.error.message); return 1; }
  return r.status ?? 1;
}

function main() {
  const manifest = loadManifest();
  switch (command) {
    case 'check':
    case 'doctor':
      checkPlatform(); checkSkills(manifest); checkLocalSkills(); checkLinks(manifest); checkMcp(manifest); checkGit(manifest); checkGlobalDuplicates(manifest); checkBackend();
      print(flag('json'));
      return exitCode();
    case 'platform':
      checkPlatform(); print(flag('json')); return exitCode();
    case 'link':
      link(manifest); print(false); return exitCode();
    case 'install': {
      const missing = Object.keys(manifest.skills).filter(n => !canonicalSkills().includes(n));
      if (missing.length) {
        const code = skillsCli(manifest, ['install', '--frozen-lockfile']);
        if (code !== 0) return code;
      } else {
        console.log('All managed skills are present in .agents/skills; nothing to download.');
      }
      link(manifest); checkSkills(manifest); print(false); return exitCode();
    }
    case 'update': {
      const code = skillsCli(manifest, ['update', '--project', '--yes']);
      if (code !== 0) return code;
      link(manifest); checkSkills(manifest); checkLinks(manifest); print(false);
      console.log('\nReview the diff (git diff -- .agents skills-lock.json) before committing.');
      return exitCode();
    }
    case 'restore': {
      const tracked = gitTracked('.agents/skills');
      if (tracked) {
        console.log('> git checkout -- .agents/skills skills-lock.json');
        if (!DRY) {
          const r = spawnSync('git', ['checkout', '--', '.agents/skills', 'skills-lock.json'], { cwd: ROOT, stdio: 'inherit' });
          if (r.status !== 0) return r.status || 1;
        }
      } else {
        const code = skillsCli(manifest, ['install', '--frozen-lockfile', '--force']);
        if (code !== 0) return code;
      }
      link(manifest); checkSkills(manifest); print(false); return exitCode();
    }
    default:
      console.error(`Unknown command "${command}". Use: check | link | install | update | restore | platform`);
      return 2;
  }
}

process.exitCode = main();

#!/usr/bin/env node
'use strict';
/*
 * ClassTime project skills (.agents/skills/classtime-*) checker. Windows / Linux / macOS.
 *
 *   node scripts/classtime-skills.cjs validate   Structure, frontmatter, sections, links, paths, secrets, duplication
 *   node scripts/classtime-skills.cjs drift      Compare the recorded survey (classtime-architecture/assets/survey.json)
 *                                                with the repository as it is now
 *   node scripts/classtime-skills.cjs docs       Offline: docs/backend Supabase docs, snapshot, survey.json and
 *                                                every `public.x` / `private.x()` named in skills and docs agree
 *   node scripts/classtime-skills.cjs remote --input <file>
 *                                                Compare a fingerprint JSON (docs/backend/sql/schema-fingerprint.sql
 *                                                run through the read-only Supabase MCP) with the recorded snapshot
 *   node scripts/classtime-skills.cjs            validate + drift + docs (offline only)
 *
 * Options: --json, --strict (warnings fail). Read-only: it never writes files and never contacts
 * Supabase, Cloudflare or Resend. Remote state is fetched by an agent through the read-only MCP servers
 * and handed to `remote` as a file.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SKILLS_DIR = path.join(ROOT, '.agents', 'skills');
const MANIFEST = path.join(ROOT, '.agents', 'manifest.json');
const SURVEY = path.join(SKILLS_DIR, 'classtime-architecture', 'assets', 'survey.json');
const BACKEND_DIR = path.join(ROOT, 'docs', 'backend');
const BACKEND_DOCS = ['DATABASE_SCHEMA.md', 'DATABASE_RELATIONSHIPS.md', 'DATABASE_SECURITY.md', 'DATABASE_FUNCTIONS.md', 'DATABASE_MIGRATIONS.md'];
const SNAPSHOT = path.join(BACKEND_DIR, 'supabase-snapshot.json');
const FINGERPRINT_SQL = path.join(BACKEND_DIR, 'sql', 'schema-fingerprint.sql');
const STATUS_LABEL = /\[(구현|DB만|미구현)\]/;
const FINGERPRINT_LISTS = ['tables', 'views', 'policies', 'functions', 'triggers', 'clientGrants', 'rlsDisabled'];

const EXPECTED = [
  'classtime-architecture', 'classtime-database', 'classtime-backend', 'classtime-auth', 'classtime-license',
  'classtime-education', 'classtime-workspace', 'classtime-grading', 'classtime-storage', 'classtime-email',
  'classtime-security', 'classtime-deployment', 'classtime-testing',
];
const REQUIRED_SECTIONS = ['언제 사용하나', '현재 상태', '관련 시스템', '작업 절차', '개발 규칙', '금지 사항', '검증 절차', '관련 Skills와 문서', '참조 파일'];
const MAX_SKILL_LINES = 500;          // Agent Skills guidance: keep SKILL.md short, move detail to references/
const MAX_DESCRIPTION = 1024;          // Agent Skills spec limit
const STALE_DAYS = 45;
const SECRET_PATTERNS = [
  /\bBearer\s+[A-Za-z0-9._~+\/-]{20,}/,
  /\bre_[A-Za-z0-9_]{16,}/,
  /\bsbp_[A-Za-z0-9]{20,}/,
  /\bsb_(secret|publishable)_[A-Za-z0-9_-]{10,}/,
  /\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

const exists = p => { try { fs.statSync(p); return true; } catch { return false; } };
const rel = p => path.relative(ROOT, p).split(path.sep).join('/');
const read = p => fs.readFileSync(p, 'utf8').replace(/^﻿/, '');

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p)); else out.push(p);
  }
  return out;
}

/** Minimal frontmatter reader: top-level `key: value` pairs plus one nested `metadata:` map. */
function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  if (!m) return null;
  const data = {}; let nested = null;
  for (const line of m[1].split(/\r?\n/)) {
    if (!line.trim()) continue;
    const child = /^\s{2,}([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (child && nested) { data[nested][child[1]] = unquote(child[2]); continue; }
    const top = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!top) return { __error: `cannot parse line: ${line}` };
    if (top[2] === '') { nested = top[1]; data[nested] = {}; } else { nested = null; data[top[1]] = unquote(top[2]); }
  }
  return { data, body: text.slice(m[0].length) };
}
function unquote(v) { v = v.trim(); return /^(["']).*\1$/.test(v) ? v.slice(1, -1) : v; }

function sections(body) {
  return [...body.matchAll(/^##\s+(.+?)\s*$/gm)].map(m => m[1].replace(/\s*\(.*\)$/, '').trim());
}

/** Repo paths quoted in backticks such as `core/gradebook.cjs` or `tests/helpers/`. */
function quotedRepoPaths(text) {
  const out = new Set();
  for (const m of text.matchAll(/`([^`\s]+)`/g)) {
    const v = m[1];
    if (!/^(core|electron|src|scripts|tests|docs|config|samples|native|\.github|\.agents)\//.test(v) &&
        !/^(AGENTS|CLAUDE|README|SECURITY|LICENSE|WINDOWS_BUILD)(\.md)?$/.test(v) && !/^(package\.json|\.mcp\.json|\.gitignore|skills-lock\.json|tsconfig\.runtime\.json)$/.test(v)) continue;
    if (/[*<>{}]/.test(v)) continue; // globs and placeholders
    out.add(v.replace(/[.,:;)]+$/, ''));
  }
  return [...out];
}

function validate() {
  const results = [];
  const add = (level, skill, message) => results.push({ level, area: 'validate', skill, message });

  // Manifest registration
  let manifest = null;
  try { manifest = JSON.parse(read(MANIFEST)); } catch { add('fail', '-', '.agents/manifest.json unreadable'); }
  for (const name of EXPECTED) {
    const dir = path.join(SKILLS_DIR, name);
    if (!exists(path.join(dir, 'SKILL.md'))) { add('fail', name, 'missing .agents/skills/' + name + '/SKILL.md'); continue; }
    if (manifest) {
      const entry = manifest.skills && manifest.skills[name];
      if (!entry) add('fail', name, 'not listed in .agents/manifest.json "skills"');
      else if (entry.source !== 'local') add('fail', name, `manifest source must be "local" (got "${entry.source}")`);
    }
  }
  for (const d of fs.readdirSync(SKILLS_DIR)) {
    if (d.startsWith('classtime-') && !EXPECTED.includes(d)) add('warn', d, 'unexpected classtime-* skill; add it to EXPECTED in scripts/classtime-skills.cjs and docs/CLASSTIME_SKILLS.md');
  }

  const lineOwners = new Map();
  for (const name of EXPECTED) {
    const dir = path.join(SKILLS_DIR, name);
    const file = path.join(dir, 'SKILL.md');
    if (!exists(file)) continue;
    const text = read(file);
    const fm = parseFrontmatter(text);
    if (!fm) { add('fail', name, 'SKILL.md has no YAML frontmatter'); continue; }
    if (fm.__error) { add('fail', name, 'frontmatter: ' + fm.__error); continue; }
    const { data, body } = fm;
    if (data.name !== name) add('fail', name, `frontmatter name "${data.name}" must equal folder name`);
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(data.name || '') || (data.name || '').length > 64) add('fail', name, 'name must be lowercase-hyphen, <= 64 chars');
    const desc = data.description || '';
    if (!desc) add('fail', name, 'description missing');
    else {
      if (desc.length > MAX_DESCRIPTION) add('fail', name, `description ${desc.length} chars > ${MAX_DESCRIPTION}`);
      if (/[<>]/.test(desc)) add('fail', name, 'description must not contain < or >');
      if (!/사용한다|Use for/.test(desc)) add('warn', name, 'description should say when to use the skill');
    }
    for (const k of Object.keys(data)) {
      if (!['name', 'description', 'license', 'compatibility', 'metadata', 'allowed-tools'].includes(k)) add('warn', name, `non-standard frontmatter key "${k}"`);
    }
    if (!data.metadata || !data.metadata.surveyed) add('warn', name, 'metadata.surveyed (survey date) missing');

    const lines = text.split(/\r?\n/).length;
    if (lines > MAX_SKILL_LINES) add('fail', name, `SKILL.md has ${lines} lines (> ${MAX_SKILL_LINES}); move detail to references/`);
    const heads = sections(body);
    const missing = REQUIRED_SECTIONS.filter(s => !heads.includes(s));
    if (missing.length) add('fail', name, 'missing sections: ' + missing.join(', '));

    // Every file of the skill: links, repo paths, secrets
    for (const f of walk(dir)) {
      const content = read(f);
      if (SECRET_PATTERNS.some(re => re.test(content))) add('fail', name, `${rel(f)} looks like it contains a credential`);
      if (!f.endsWith('.md')) continue;
      for (const m of content.matchAll(/\]\(([^)#\s]+)(#[^)]*)?\)/g)) {
        const target = m[1];
        if (/^[a-z]+:/.test(target)) continue; // http:, mailto:
        if (!exists(path.resolve(path.dirname(f), target))) add('fail', name, `${rel(f)}: broken link ${target}`);
      }
      for (const p of quotedRepoPaths(content)) {
        const abs = path.join(ROOT, p);
        if (!exists(abs)) {
          // Paths that the skills explicitly describe as not existing yet are allowed when the line says so.
          const line = content.split(/\r?\n/).find(l => l.includes('`' + p));
          if (line && /(없|아직|새로|planned|계획|권장|새 파일)/.test(line)) continue;
          add('fail', name, `${rel(f)}: path \`${p}\` does not exist`);
        }
      }
    }
    // Referenced-files section must point at real relative files
    const refSection = (body.split(/^##\s+참조 파일\s*$/m)[1] || '').split(/^##\s/m)[0];
    // (skill-relative first, then repository-relative: `scripts/x` may be either)
    for (const m of refSection.matchAll(/`((?:references|assets|scripts|\.\.)\/[^`]+)`/g)) {
      if (!exists(path.resolve(dir, m[1])) && !exists(path.join(ROOT, m[1]))) add('fail', name, `참조 파일 \`${m[1]}\` does not exist`);
    }
    // Duplicate long lines across skills (minimise overlap)
    for (const raw of body.split(/\r?\n/)) {
      const l = raw.trim();
      if (l.length < 70 || l.startsWith('|') || l.startsWith('```') || l.startsWith('상태 표기:')) continue; // shared status legend is intentional
      if (!lineOwners.has(l)) lineOwners.set(l, new Set());
      lineOwners.get(l).add(name);
    }
  }
  for (const [line, owners] of lineOwners) {
    if (owners.size > 1) add('warn', [...owners].join(','), 'same line repeated in several skills: ' + line.slice(0, 80) + '…');
  }
  if (!results.some(r => r.level !== 'ok')) add('ok', '*', `${EXPECTED.length} ClassTime skills: frontmatter, sections, links, paths, secrets and duplication OK`);
  return results;
}

function drift({ now = new Date() } = {}) {
  const results = [];
  const add = (level, message) => results.push({ level, area: 'drift', skill: 'classtime-architecture', message });
  if (!exists(SURVEY)) { add('fail', 'survey.json missing'); return results; }
  const s = JSON.parse(read(SURVEY));

  // Local calendar days, so a survey made "today" is never negative in UTC+ time zones.
  const age = Math.max(0, Math.floor((now - new Date(s.surveyedAt + 'T00:00:00')) / 86400000));
  if (age > STALE_DAYS) add('warn', `survey is ${age} days old (${s.surveyedAt}); re-survey remote services with the read-only MCP servers`);
  else add('ok', `survey date ${s.surveyedAt} (${age} days old)`);
  if (!s.supabase.schemaVerified) add('warn', 'Supabase schema was not verified in the survey; follow classtime-database/references/supabase-verification.md before any Supabase work');
  else add('ok', `Supabase schema verified ${s.supabase.surveyedAt} (latest migration ${s.supabase.latestMigration}); remote changes need \`remote --input\``);

  // Supabase migrations in the repository
  const migDir = path.join(ROOT, 'supabase', 'migrations');
  const files = exists(migDir) ? fs.readdirSync(migDir).filter(f => f.endsWith('.sql')).sort() : [];
  const recorded = (s.repo.supabaseMigrations || []).slice().sort();
  if (exists(path.join(ROOT, 'supabase')) !== !!s.repo.supabaseDir) add('warn', `supabase/ folder ${exists(path.join(ROOT, 'supabase')) ? 'now exists' : 'disappeared'}; update survey.json repo.supabaseDir and the database skill`);
  const added = files.filter(f => !recorded.includes(f)), removed = recorded.filter(f => !files.includes(f));
  if (added.length || removed.length) add('warn', `migrations differ from survey: +[${added.join(', ')}] -[${removed.join(', ')}]; update survey.json repo.supabaseMigrations and classtime-database`);
  else add('ok', `supabase migrations in repo match survey (${files.length})`);

  // Worker source / wrangler config
  const wrangler = ['wrangler.jsonc', 'wrangler.json', 'wrangler.toml'].some(f => exists(path.join(ROOT, f))) ||
    (exists(path.join(ROOT, 'workers')) && walk(path.join(ROOT, 'workers')).some(f => /wrangler\.(jsonc?|toml)$/.test(f)));
  if (wrangler !== !!s.repo.wranglerConfig) add('warn', `wrangler config ${wrangler ? 'now exists' : 'disappeared'}; compare its bindings with classtime-backend/references/worker-state.md and update survey.json`);
  else add('ok', `wrangler config present: ${wrangler} (as surveyed)`);

  // Local SQLite schema
  const storeSrc = read(path.join(ROOT, 'core', 'workspace-store.cjs'));
  const versions = [...storeSrc.matchAll(/PRAGMA user_version = (\d+)/g)].map(m => Number(m[1]));
  const maxVersion = Math.max(...versions);
  if (maxVersion !== s.local.workspaceDb.userVersion) add('warn', `workspace SQLite user_version is now ${maxVersion} (survey ${s.local.workspaceDb.userVersion}); update classtime-database/references/local-sqlite.md`);
  else add('ok', `workspace SQLite user_version ${maxVersion} (as surveyed)`);
  const tables = new Set([...storeSrc.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(\w+)/g)].map(m => m[1]));
  const want = new Set(s.local.workspaceDb.tables);
  const extra = [...tables].filter(t => !want.has(t)), gone = [...want].filter(t => !tables.has(t));
  if (extra.length || gone.length) add('warn', `workspace tables differ: +[${extra.join(', ')}] -[${gone.join(', ')}]`);
  else add('ok', `workspace tables match survey (${tables.size})`);
  const wsSrc = read(path.join(ROOT, 'core', 'workspace.cjs'));
  const schema = Number((/const SCHEMA_VERSION = (\d+)/.exec(wsSrc) || [])[1]);
  if (schema !== s.local.workspaceSchemaVersion) add('warn', `workspace document SCHEMA_VERSION is now ${schema} (survey ${s.local.workspaceSchemaVersion})`);

  // Code that would mean a backend integration landed in the desktop app
  const hits = [];
  for (const dir of ['core', 'electron', 'src']) {
    for (const f of walk(path.join(ROOT, dir))) {
      if (!/\.(c|m)?js$/.test(f) || f.includes(`${path.sep}ai${path.sep}`)) continue;
      if (/@supabase\/|supabase\.co|RESEND_API|api\.resend\.com|CLASSTIME_STORAGE|classtime-api/.test(read(f))) hits.push(rel(f));
    }
  }
  if (hits.length) add('warn', `backend client code found (${hits.join(', ')}); the survey says none exists — update the affected skills' "현재 상태"`);
  else add('ok', 'no backend client code in core/electron/src (as surveyed)');
  return results;
}

/** Snapshot object names: `public.addons`, `private.bump_workspace_draft` (functions without arguments). */
function snapshotObjects(fp) {
  const names = new Set();
  for (const t of fp.tables) names.add('public.' + t);
  for (const v of fp.views) names.add('public.' + v);
  for (const f of fp.functions) names.add(f.replace(/\(.*$/, ''));
  return names;
}

/** `public.x` / `private.x` references inside backticks, with the line they appear on. */
function dbReferences(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    for (const span of line.matchAll(/`([^`]+)`/g)) {
      for (const m of span[1].matchAll(/(?<![\w.])(public|private)\.([a-z_][a-z0-9_]*)/g)) out.push({ name: `${m[1]}.${m[2]}`, line });
    }
  }
  return out;
}

function docs() {
  const results = [];
  const add = (level, skill, message) => results.push({ level, area: 'docs', skill, message });
  for (const f of [...BACKEND_DOCS.map(d => path.join(BACKEND_DIR, d)), SNAPSHOT, FINGERPRINT_SQL]) {
    if (!exists(f)) add('fail', '-', `${rel(f)} missing`);
  }
  if (!exists(SNAPSHOT)) return results;
  const snap = JSON.parse(read(SNAPSHOT));
  const fp = snap.fingerprint;
  const latest = fp.migrations.latest.version;

  // The SQL must stay read-only
  if (exists(FINGERPRINT_SQL)) {
    const sql = read(FINGERPRINT_SQL).replace(/--.*$/gm, '');
    if (/\b(insert|update|delete|drop|alter|create|grant|revoke|truncate|comment\s+on)\b/i.test(sql)) add('fail', '-', `${rel(FINGERPRINT_SQL)} must contain SELECT only`);
  }
  if (fp.migrations.versions.length !== fp.migrations.count || !fp.migrations.versions[fp.migrations.versions.length - 1].startsWith(latest)) {
    add('fail', '-', 'snapshot migrations.count / latest do not match migrations.versions');
  }

  // Doc headers carry the survey date and the latest migration
  for (const d of BACKEND_DOCS) {
    const f = path.join(BACKEND_DIR, d);
    if (!exists(f)) continue;
    const head = read(f).split(/\r?\n/).slice(0, 8).join('\n');
    if (!head.includes(snap.surveyedAt)) add('fail', '-', `docs/backend/${d}: header lacks survey date ${snap.surveyedAt}`);
    if (!head.includes(latest)) add('fail', '-', `docs/backend/${d}: header lacks latest migration ${latest}`);
  }

  // survey.json agrees with the snapshot
  if (exists(SURVEY)) {
    const sb = JSON.parse(read(SURVEY)).supabase || {};
    const want = { latestMigration: latest, migrationCount: fp.migrations.count, publicTables: fp.tables.length, publicViews: fp.views.length,
      rlsPolicies: fp.policies.length, rlsDisabledTables: fp.rlsDisabled.length, functions: fp.functions.length, triggers: fp.triggers.length, surveyedAt: snap.surveyedAt };
    const bad = Object.entries(want).filter(([k, v]) => sb[k] !== v).map(([k, v]) => `${k}=${sb[k]} (snapshot ${v})`);
    if (bad.length) add('fail', 'classtime-architecture', 'survey.json supabase differs from snapshot: ' + bad.join(', '));
    if (!sb.schemaVerified) add('warn', 'classtime-architecture', 'survey.json supabase.schemaVerified is not true');
  }

  // Every snapshot table and view is described in DATABASE_SCHEMA.md
  const schemaDoc = exists(path.join(BACKEND_DIR, 'DATABASE_SCHEMA.md')) ? read(path.join(BACKEND_DIR, 'DATABASE_SCHEMA.md')) : '';
  const undocumented = [...fp.tables, ...fp.views].filter(t => !schemaDoc.includes('`' + t + '`') && !schemaDoc.includes('`public.' + t));
  if (undocumented.length) add('fail', '-', `DATABASE_SCHEMA.md does not mention: ${undocumented.join(', ')}`);

  // Every `public.x` / `private.x` in skills and docs exists in the snapshot
  const known = snapshotObjects(fp);
  const files = [...EXPECTED.flatMap(n => exists(path.join(SKILLS_DIR, n)) ? walk(path.join(SKILLS_DIR, n)) : []),
    ...BACKEND_DOCS.map(d => path.join(BACKEND_DIR, d)).filter(exists)].filter(f => f.endsWith('.md'));
  let refCount = 0;
  for (const f of files) {
    const unknown = new Set();
    for (const r of dbReferences(read(f))) {
      refCount++;
      if (known.has(r.name)) continue;
      if (/(없|아직|planned|계획|새로)/.test(r.line)) continue; // described as not existing yet
      unknown.add(r.name);
    }
    if (unknown.size) add('fail', rel(f).split('/')[2] || '-', `${rel(f)}: not in Supabase snapshot: ${[...unknown].join(', ')}`);
  }

  // Skills: status labels in 현재 상태 and the migration they were written against
  for (const name of EXPECTED) {
    const file = path.join(SKILLS_DIR, name, 'SKILL.md');
    if (!exists(file)) continue;
    const fm = parseFrontmatter(read(file));
    if (!fm || fm.__error) continue;
    const status = (fm.body.split(/^##\s+현재 상태.*$/m)[1] || '').split(/^##\s/m)[0];
    if (!STATUS_LABEL.test(status)) add('fail', name, '"현재 상태" uses none of the labels [구현] / [DB만] / [미구현]');
    const mig = fm.data.metadata && fm.data.metadata['supabase-migration'];
    if (!mig) add('warn', name, 'metadata.supabase-migration missing');
    else if (mig !== latest) add('fail', name, `metadata.supabase-migration ${mig} but snapshot is ${latest}; re-check the skill's Supabase facts`);
  }

  // Repository migration files (when supabase/migrations exists) against the remote snapshot
  const migDir = path.join(ROOT, 'supabase', 'migrations');
  if (exists(migDir)) {
    const local = fs.readdirSync(migDir).filter(f => f.endsWith('.sql')).map(f => f.split('_')[0]);
    const remoteV = fp.migrations.versions.map(v => v.split('_')[0]);
    // The reconstructed auth baseline (supabase/migration-manifest.json) is repo-only by design.
    const manifestFile = path.join(ROOT, 'supabase', 'migration-manifest.json');
    const baseline = exists(manifestFile) ? path.basename(JSON.parse(read(manifestFile)).reconstructed_baseline || '').split('_')[0] : '';
    const onlyRemote = remoteV.filter(v => !local.includes(v)), onlyLocal = local.filter(v => !remoteV.includes(v) && v !== baseline);
    if (!remoteV.length) add('fail', 'classtime-database', 'snapshot lists no remote migrations: nothing to compare against supabase/migrations');
    else if (onlyRemote.length || onlyLocal.length) add('warn', 'classtime-database', `supabase/migrations vs snapshot: remote-only [${onlyRemote.join(', ')}], repo-only [${onlyLocal.join(', ')}]`);
    else add('ok', 'classtime-database', `supabase/migrations match snapshot (${remoteV.length}${baseline && local.includes(baseline) ? ` + reconstructed baseline ${baseline}` : ''})`);
  }

  if (!results.some(r => r.level === 'fail')) {
    add('ok', '*', `docs/backend consistent with snapshot (latest ${latest}, ${fp.tables.length} tables, ${refCount} DB references checked)`);
  }
  return results;
}

/** Accepts the raw fingerprint, `{ fingerprint }`, an MCP row array, or a fingerprint serialized as a string. */
function normalizeFingerprint(value) {
  let v = value;
  for (let i = 0; i < 4; i++) {
    if (typeof v === 'string') v = JSON.parse(v);
    else if (Array.isArray(v)) v = v[0];
    else if (v && v.fingerprint && !v.migrations) v = v.fingerprint;
    else break;
  }
  if (!v || !v.migrations || !Array.isArray(v.tables)) throw new Error('input is not a schema fingerprint (run docs/backend/sql/schema-fingerprint.sql)');
  return v;
}

function loadFingerprintInput(file) {
  const text = read(file).trim();
  try { return normalizeFingerprint(JSON.parse(text)); } catch (e) {
    // Tolerate text around the JSON (e.g. a pasted MCP result): take the outermost JSON value.
    const start = text.search(/[[{]/), end = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
    if (start < 0 || end <= start) throw e;
    return normalizeFingerprint(JSON.parse(text.slice(start, end + 1)));
  }
}

/** Differences between the recorded snapshot fingerprint and a freshly collected one. */
function compareFingerprint(recorded, current) {
  const results = [];
  const add = (level, message) => results.push({ level, area: 'remote', skill: 'classtime-database', message });
  if (recorded.fingerprintVersion !== current.fingerprintVersion) {
    add('fail', `fingerprintVersion ${current.fingerprintVersion} != snapshot ${recorded.fingerprintVersion}; use docs/backend/sql/schema-fingerprint.sql from this repository`);
    return results;
  }
  const diff = (a, b) => ({ added: b.filter(x => !a.includes(x)), removed: a.filter(x => !b.includes(x)) });
  const m = diff(recorded.migrations.versions, current.migrations.versions);
  if (m.added.length) add('fail', `new migrations since the snapshot: ${m.added.join(', ')} — re-survey the changed areas and update docs/backend, survey.json and skills`);
  if (m.removed.length) add('fail', `migrations missing remotely: ${m.removed.join(', ')}`);
  for (const k of FINGERPRINT_LISTS) {
    const d = diff(recorded[k] || [], current[k] || []);
    if (d.added.length || d.removed.length) add('fail', `${k}: +[${d.added.join(', ')}] -[${d.removed.join(', ')}]`);
  }
  if ((current.rlsDisabled || []).length) add('fail', `tables with RLS disabled: ${current.rlsDisabled.join(', ')}`);
  for (const [k, v] of Object.entries(recorded.counts || {})) {
    if ((current.counts || {})[k] !== v) add('fail', `counts.${k}: ${(current.counts || {})[k]} (snapshot ${v})`);
  }
  for (const [k, v] of Object.entries(recorded.hashes || {})) {
    if ((current.hashes || {})[k] !== v) add('fail', `hashes.${k} changed: ${k} definitions differ from the snapshot; query them again (classtime-database/references/supabase-verification.md §4)`);
  }
  if (!results.length) add('ok', `remote schema matches snapshot (latest ${current.migrations.latest.version}, collected ${current.collectedAt})`);
  return results;
}

function remote(inputFile) {
  if (!inputFile) return [{ level: 'fail', area: 'remote', skill: 'classtime-database', message: 'remote needs --input <fingerprint.json> (see docs/backend/DATABASE_MIGRATIONS.md §3.2)' }];
  if (!exists(SNAPSHOT)) return [{ level: 'fail', area: 'remote', skill: 'classtime-database', message: `${rel(SNAPSHOT)} missing` }];
  let current;
  try { current = loadFingerprintInput(path.resolve(inputFile)); }
  catch (e) { return [{ level: 'fail', area: 'remote', skill: 'classtime-database', message: `cannot read ${inputFile}: ${e.message}` }]; }
  return compareFingerprint(JSON.parse(read(SNAPSHOT)).fingerprint, current);
}

function print(results, asJson) {
  if (asJson) { console.log(JSON.stringify(results, null, 2)); return; }
  const icon = { ok: '[ OK ]', warn: '[WARN]', fail: '[FAIL]' };
  let area = '';
  for (const r of results) {
    if (r.area !== area) { area = r.area; console.log(`\n== ${area}`); }
    console.log(`${icon[r.level]} ${r.skill && r.skill !== '*' && r.skill !== '-' && (r.area === 'validate' || r.area === 'docs') ? r.skill + ': ' : ''}${r.message}`);
  }
  const n = l => results.filter(r => r.level === l).length;
  console.log(`\n${n('ok')} ok, ${n('warn')} warnings, ${n('fail')} failures`);
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const inputAt = args.indexOf('--input');
  const input = inputAt >= 0 ? args[inputAt + 1] : undefined;
  const cmd = args.find((a, i) => !a.startsWith('--') && i !== inputAt + 1) || 'all';
  let results;
  if (cmd === 'validate') results = validate();
  else if (cmd === 'drift') results = drift();
  else if (cmd === 'docs') results = docs();
  else if (cmd === 'remote') results = remote(input);
  else if (cmd === 'all') results = [...validate(), ...drift(), ...docs()];
  else { console.error('Use: validate | drift | docs | remote --input <file>'); process.exit(2); }
  print(results, args.includes('--json'));
  process.exitCode = results.some(r => r.level === 'fail') || (args.includes('--strict') && results.some(r => r.level === 'warn')) ? 1 : 0;
}

module.exports = {
  EXPECTED, REQUIRED_SECTIONS, validate, drift, docs, remote, parseFrontmatter,
  compareFingerprint, normalizeFingerprint, loadFingerprintInput, dbReferences, snapshotObjects, SNAPSHOT,
};

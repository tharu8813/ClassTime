'use strict';
// Restored-backup Auth/API verification (docs/backend/OFFLINE_RESTORE_EVIDENCE.md, "serve mode").
//
//   node scripts/offline-restore/serve-run.cjs --mode A|B --kit <dir> --seal <sha256> --backup X:\CT-... --out <file>
//
// A: the backup's own schema. B: a separate restore of the same backup with the repository migrations that
// postdate it, then the reviewed multi-teacher SQL. Each mode boots its own VM from the read-only backup.
// Everything uses synthetic accounts and keys generated here for this run only; the keys never touch disk
// outside the encrypted R: work volume (inside the boot image host.py deletes). Email is not configured
// anywhere (no Resend key, Auth autoconfirm), and every Supabase URL is the VM on 127.0.0.1.
// Output is aggregate: pass/fail per check and test counts. Full test logs stay on R:.
const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { Readable } = require('node:stream');
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');
const { bridge } = require('./db-shim.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const API = path.join(ROOT, 'workers', 'api');
const REMOTE_LAST = '20261209140000'; // last migration in the backed-up project (supabase/migration-manifest.json)
// Same order as .github/workflows/worker-db-integration.yml (review candidates, not main migrations).
const REVIEW = ['student_progress_history_conflict_fix', 'multi_teacher_foundation', 'multi_teacher_approval_lifecycle',
  'multi_teacher_course_collaboration', 'admin_email_challenge_lifecycle', 'admin_email_challenge_bridge', 'multi_teacher_bridge',
  'multi_teacher_workspace_cutover', 'multi_teacher_storage_cutover', 'multi_teacher_worker_gate', 'multi_teacher_mixed_access',
  'shared_email_budget', 'shared_email_outbox_lifecycle', 'shared_email_outbox_recovery', 'shared_email_outbox_webhook',
  'admin_email_bounce', 'shared_email_provider_integrity', 'multi_teacher_legacy_owner_bootstrap', 'multi_teacher_legacy_status',
  'multi_teacher_manual_grade_replay', 'multi_teacher_backup_catalog', 'multi_teacher_backup_draft_source',
  'multi_teacher_backup_learning_source', 'multi_teacher_backup_closure_source', 'multi_teacher_publication_private_pins',
  'multi_teacher_workspace_version_source', 'multi_teacher_restore_target_evidence', 'multi_teacher_backup_archive_catalog',
  'multi_teacher_backup_archive_storage', 'multi_teacher_backup_archive_cleanup', 'multi_teacher_restore_empty_archive',
  'multi_teacher_restore_reservations', 'multi_teacher_restore_operations'];

const b64u = (b) => Buffer.from(b).toString('base64url');

function runKeys() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const kid = crypto.randomUUID();
  return {
    privateKey,
    kid,
    privateJwk: { ...privateKey.export({ format: 'jwk' }), kid, alg: 'ES256', key_ops: ['sign', 'verify'] },
    publicJwk: { ...publicKey.export({ format: 'jwk' }), kid, alg: 'ES256', key_ops: ['verify'] },
  };
}

function sign(keys, payload) {
  const head = b64u(JSON.stringify({ alg: 'ES256', typ: 'JWT', kid: keys.kid }));
  const body = b64u(JSON.stringify(payload));
  const sig = crypto.sign('sha256', Buffer.from(head + '.' + body), { key: keys.privateKey, dsaEncoding: 'ieee-p1363' });
  return head + '.' + body + '.' + b64u(sig);
}

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--')) throw Error('Bad arguments');
    out[argv[i].slice(2)] = argv[i + 1];
  }
  if (!['A', 'B', 'F'].includes(out.mode) || (out.mode === 'F' && !out.api) || !out.kit || !/^[0-9a-f]{64}$/.test(out.seal || '') || !out.backup || !out.out) {
    throw Error('Usage: --mode A|B --kit <dir> --seal <sha256> --backup X:\\CT-... --out <file>');
  }
  return out;
}

function makeContext(ports, keys, token) {
  const now = Math.floor(Date.now() / 1000);
  const base = `http://127.0.0.1:${ports.api}`;
  const role = (r) => sign(keys, { role: r, iss: 'classtime-restored-vm', iat: now, exp: now + 4 * 3600 });
  const ctx = { base, anon: role('anon'), service: role('service_role'), port: ports.bridge, token, results: [] };
  ctx.psql = async (sql) => {
    const out = [];
    const err = [];
    const code = await bridge(['psql', '-X', '-At', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1'], {
      port: ports.bridge, token, stdin: Readable.from([Buffer.from(sql)]),
      stdout: { write: (b) => out.push(b) }, stderr: { write: (b) => err.push(b) },
    });
    // First error line only, for the runner's own synthetic statements (never row data).
    const firstError = (Buffer.concat(err).toString().match(/^(?:ERROR|FATAL):[^\n]{0,160}/m) || [''])[0];
    return { code, out: Buffer.concat(out).toString().trim(), errBytes: Buffer.concat(err).length, firstError };
  };
  ctx.check = (name, ok, detail) => { ctx.results.push({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) }); return ok; };
  return ctx;
}

const env = (ctx) => ({
  ...process.env,
  CLASSTIME_INTEGRATION: '1',
  SUPABASE_URL: ctx.base,
  SUPABASE_PUBLISHABLE_KEY: ctx.anon,
  SUPABASE_SECRET_KEY: ctx.service,
  CLASSTIME_DB_SHIM: path.join(__dirname, 'db-shim.cjs'),
  CLASSTIME_DB_BRIDGE: String(ctx.port),
  CLASSTIME_DB_BRIDGE_TOKEN: ctx.token,
  WRANGLER_SEND_METRICS: 'false',
  RESEND_API_KEY: '',
});

function vitest(ctx, file, logDir, extraEnv = {}) {
  const r = spawnSync(process.execPath, [path.join(API, 'node_modules', 'vitest', 'vitest.mjs'), 'run', '--project', 'integration', file], {
    cwd: API, env: { ...env(ctx), ...extraEnv }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 20 * 60 * 1000,
  });
  const text = (r.stdout || '') + (r.stderr || '');
  fs.writeFileSync(path.join(logDir, file.replace(/\W+/g, '_') + '.log'), text);
  const plain = text.replace(/\x1b\[[0-9;]*m/g, '');
  const counts = Object.fromEntries([...plain.matchAll(/Tests\s+(.*)$/gm)].flatMap((m) => [...m[1].matchAll(/(\d+) (passed|failed|skipped)/g)].map((x) => [x[2], Number(x[1])])));
  const failed = [...new Set([...plain.matchAll(/^\s*(?:FAIL|×)\s+(.+?)(?:\s+\d+ms)?$/gm)].map((m) => m[1].trim()))].slice(0, 40);
  ctx.check('vitest ' + file, r.status === 0 && counts.passed > 0 && !counts.failed, { exit: r.status, ...counts, failed });
}

/** Row identity of every public/auth table with id and created_at, restricted to rows older than t0. */
async function preservation(ctx, t0) {
  const tables = (await ctx.psql(`select format('%I.%I', c.table_schema, c.table_name) from information_schema.columns c
    join information_schema.tables t using (table_schema, table_name)
    where t.table_type = 'BASE TABLE' and c.table_schema in ('public', 'auth') and c.column_name = 'created_at'
      and exists (select 1 from information_schema.columns k where k.table_schema = c.table_schema and k.table_name = c.table_name and k.column_name = 'id')
    order by 1;`)).out.split('\n').filter(Boolean);
  const out = {};
  for (const t of tables) {
    if (!/^[a-z_]+\.[a-z_0-9]+$/.test(t)) continue;
    const r = await ctx.psql(`select count(*) || ':' || coalesce(md5(string_agg(id::text, ',' order by id::text)), '') from ${t} where created_at < '${t0}';`);
    out[t] = r.code === 0 ? r.out : 'error';
  }
  return out;
}

// Each file runs the way the Supabase CLI applies a migration: in its own transaction, or as written when the
// file controls its transaction itself (wrapping such a file would let its COMMIT end the rehearsal early).
const ownTransaction = (sql) => /^\s*(begin|commit|rollback)\s*;/im.test(sql);
async function applyFiles(ctx, label, files) {
  let ok = true;
  for (const f of files) {
    const sql = fs.readFileSync(f, 'utf8');
    const name = label + ' ' + path.basename(f);
    if (!ownTransaction(sql)) {
      const rehearsal = await ctx.psql('begin;\n' + sql + '\nrollback;');
      ctx.check(name + ' rollback rehearsal', rehearsal.code === 0, rehearsal.firstError || undefined);
      if (rehearsal.code !== 0) { ok = false; break; }
    }
    const r = await ctx.psql(ownTransaction(sql) ? sql : 'begin;\n' + sql + '\ncommit;');
    ctx.check(name, r.code === 0, r.firstError || undefined);
    if (r.code !== 0) { ok = false; break; }
  }
  await ctx.psql("notify pgrst, 'reload schema';");
  await new Promise((r) => setTimeout(r, 3000));
  return ok;
}

async function api(ctx, method, url, { token, apikey = ctx.anon, body } = {}) {
  const res = await fetch(url, {
    method, redirect: 'error', signal: AbortSignal.timeout(30000),
    headers: { apikey, ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(method === 'POST' ? { 'Idempotency-Key': crypto.randomUUID() } : {}), 'ClassTime-Client': 'editor/2.0.1 (win32-x64)' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  let json = null;
  try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, json };
}

async function syntheticUser(ctx, label) {
  const email = `ct-vm-${label}-${crypto.randomUUID()}@example.test`;
  const password = 'Vm-' + crypto.randomBytes(18).toString('base64url');
  const created = await api(ctx, 'POST', ctx.base + '/auth/v1/admin/users', {
    token: ctx.service, apikey: ctx.service, body: { email, password, email_confirm: true } });
  const login = await api(ctx, 'POST', ctx.base + '/auth/v1/token?grant_type=password', { body: { email, password } });
  ctx.check('auth create+login ' + label, created.status < 300 && login.status === 200, { created: created.status, login: login.status });
  return { id: login.json?.user?.id, token: login.json?.access_token, refresh: login.json?.refresh_token };
}

/** The production Worker entry in local workerd (wrangler unstable_dev, forceLocal, no persistence). */
async function workerd(ctx) {
  const { unstable_dev } = await import(pathToFileURL(createRequire(path.join(API, 'package.json')).resolve('wrangler')).href);
  const teacher = await syntheticUser(ctx, 'teacher');
  const student = await syntheticUser(ctx, 'student');
  const other = await syntheticUser(ctx, 'other');
  const grant = await ctx.psql(`insert into public.user_roles(user_id, role) values ('${teacher.id}', 'teacher') on conflict do nothing;`);
  ctx.check('grant synthetic teacher role', grant.code === 0, grant.firstError || undefined);
  // Schema B has the private classroom owner table: make the synthetic teacher the owner of this isolated replica.
  const owner = await ctx.psql(`do $o$ begin if to_regclass('private.classroom_owner') is not null then
    delete from private.classroom_owner; insert into private.classroom_owner(owner_id) values ('${teacher.id}'); end if; end $o$;`);
  ctx.check('synthetic classroom owner (schema permitting)', owner.code === 0, owner.firstError || undefined);
  const teacherOwner = teacher.id;
  // wrangler resolves the config's relative alias (./node_modules/zod) from the working directory.
  process.chdir(API);
  const start = (extra) => unstable_dev(path.join(API, 'src', 'index.ts'), {
    config: path.join(API, 'wrangler.jsonc'), local: true, ip: '127.0.0.1', port: 0, persist: false, inspect: false, logLevel: 'error',
    vars: { SUPABASE_URL: ctx.base, SUPABASE_PUBLISHABLE_KEY: ctx.anon, SUPABASE_SECRET_KEY: ctx.service, BUILD_COMMIT: 'restored-vm',
      PRIVATE_CLASSROOM_OWNER_ID: teacherOwner || '', MAINTENANCE_MODE: 'false', ...extra },
    experimental: { disableExperimentalWarning: true, forceLocal: true, disableDevRegistry: true },
  });
  const worker = await start({});
  const frozen = await start({ WRITE_FREEZE: 'true' });
  try {
    const origin = `http://127.0.0.1:${worker.port}`;
    const call = (m, p, o) => api(ctx, m, origin + p, o);
    ctx.check('workerd health', (await call('GET', '/v1/health')).status === 200);
    const me = await call('GET', '/v1/me', { token: student.token });
    ctx.check('workerd JWT (JWKS from restored Auth) + /v1/me', me.status === 200 && JSON.stringify(me.json?.data?.roles) === '["student"]', { status: me.status });
    ctx.check('workerd /v1/me/entitlements', (await call('GET', '/v1/me/entitlements', { token: student.token })).status === 200);
    const forged = sign({ ...runKeys(), kid: 'forged' }, { sub: student.id, role: 'authenticated', aud: 'authenticated', iss: ctx.base + '/auth/v1',
      session_id: crypto.randomUUID(), exp: Math.floor(Date.now() / 1000) + 600 });
    ctx.check('workerd rejects foreign-key token', (await call('GET', '/v1/me', { token: forged })).status === 401);
    const sBlock = await call('POST', '/v1/workspaces', { token: student.token, body: { title: 'No' } });
    ctx.check('workerd student cannot create workspace', sBlock.status === 403, { status: sBlock.status });
    const ws = await call('POST', '/v1/workspaces', { token: teacher.token, body: { title: 'Restored VM synthetic' } });
    ctx.check('workerd teacher creates workspace', ws.status === 201, { status: ws.status, code: ws.json?.error?.code });
    if (ws.status === 201) {
      const id = ws.json.data.id;
      const cross = await call('GET', `/v1/workspaces/${id}`, { token: other.token });
      ctx.check('workerd cross-user workspace read blocked', [403, 404].includes(cross.status), { status: cross.status });
      const own = await call('GET', `/v1/workspaces/${id}`, { token: teacher.token });
      ctx.check('workerd owner reads workspace', own.status === 200, { status: own.status });
    }
    const fz = await api(ctx, 'POST', `http://127.0.0.1:${frozen.port}/v1/workspaces`, { token: teacher.token, body: { title: 'Frozen' } });
    ctx.check('workerd WRITE_FREEZE blocks write', fz.status === 503 && fz.json?.error?.details?.[0]?.issue === 'write_freeze', { status: fz.status });
    ctx.check('workerd WRITE_FREEZE keeps reads', (await api(ctx, 'GET', `http://127.0.0.1:${frozen.port}/v1/me`, { token: teacher.token })).status === 200);
    const ban = await api(ctx, 'PUT', ctx.base + `/auth/v1/admin/users/${student.id}`, { token: ctx.service, apikey: ctx.service, body: { ban_duration: '876000h' } });
    const banned = await call('GET', '/v1/me', { token: student.token });
    ctx.check('workerd banned synthetic account refused', ban.status === 200 && banned.status === 401 && banned.json?.error?.code === 'session_revoked', { status: banned.status });
    const out = await api(ctx, 'POST', ctx.base + '/auth/v1/logout?scope=global', { token: other.token });
    const after = await call('GET', '/v1/me', { token: other.token });
    ctx.check('workerd signed-out session refused', out.status === 204 && after.status === 401, { logout: out.status, status: after.status });
    const healthy = await call('GET', '/v1/me', { token: teacher.token });
    ctx.check('workerd other accounts unaffected', healthy.status === 200);
  } finally {
    await worker.stop();
    await frozen.stop();
  }
}

/**
 * Mode F: the deployed Worker source with the minimal freeze port (--api <workers/api of that source>) against the
 * backup schema, with the operator freeze.sql/release.sql applied over the bridge exactly as written.
 */
async function freezeRehearsal(ctx, apiDir, logDir) {
  const { unstable_dev } = await import(pathToFileURL(createRequire(path.join(apiDir, 'package.json')).resolve('wrangler')).href);
  const persistTo = fs.mkdtempSync(path.join(logDir, 'r2-'));
  process.chdir(apiDir);
  const start = (extra) => unstable_dev(path.join(apiDir, 'src', 'index.ts'), {
    config: path.join(apiDir, 'wrangler.jsonc'), local: true, ip: '127.0.0.1', port: 0, persist: true, persistTo, inspect: false, logLevel: 'error',
    vars: { SUPABASE_URL: ctx.base, SUPABASE_PUBLISHABLE_KEY: ctx.anon, SUPABASE_SECRET_KEY: ctx.service, MAINTENANCE_MODE: 'false', ...extra },
    experimental: { disableExperimentalWarning: true, forceLocal: true, disableDevRegistry: true },
  });
  const sql = (name) => fs.readFileSync(path.join(ROOT, 'scripts', 'backup-write-freeze', name), 'utf8');
  const raw = async (origin, method, p, token, body) => {
    const res = await fetch(origin + p, { method, redirect: 'error', signal: AbortSignal.timeout(30000), headers: { Authorization: 'Bearer ' + token,
      'Content-Type': 'application/octet-stream', 'ClassTime-Client': 'editor/2.0.1 (win32-x64)' }, body });
    let json = null; try { json = await res.json(); } catch { /* empty */ }
    return { status: res.status, json };
  };
  const open = await start({});
  let frozen = null;
  let released = false;
  try {
    const o = `http://127.0.0.1:${open.port}`;
    const call = (m, p, opt) => api(ctx, m, o + p, opt);
    const teacher = await syntheticUser(ctx, 'teacher');
    const student = await syntheticUser(ctx, 'student');
    ctx.check('grant synthetic teacher role', (await ctx.psql(`insert into public.user_roles(user_id, role) values ('${teacher.id}', 'teacher') on conflict do nothing;`)).code === 0);
    // Unfrozen: the port must behave like the deployed version.
    ctx.check('open health', (await call('GET', '/v1/health')).status === 200);
    ctx.check('open /v1/me', (await call('GET', '/v1/me', { token: teacher.token })).status === 200);
    const ws = await call('POST', '/v1/workspaces', { token: teacher.token, body: { title: 'Freeze rehearsal' } });
    ctx.check('open teacher creates workspace', ws.status === 201, { status: ws.status, code: ws.json?.error?.code });
    const wsId = ws.json?.data?.id;
    const bytes = Buffer.from('freeze rehearsal object');
    const sha = crypto.createHash('sha256').update(bytes).digest('hex');
    const reserve = (b) => call('POST', '/v1/storage/uploads', { token: teacher.token, body: { purpose: 'workspace_file', sizeBytes: b.length, sha256: crypto.createHash('sha256').update(b).digest('hex'), scope: { workspaceId: wsId } } });
    const r1 = await reserve(bytes);
    const put1 = r1.status === 201 ? await raw(o, 'PUT', '/v1/storage/uploads/' + r1.json.data.uploadId, teacher.token, bytes) : { status: 0 };
    ctx.check('open upload reserve+put', r1.status === 201 && put1.status < 300, { reserve: r1.status, put: put1.status, sha: sha.slice(0, 8) });
    const objectId = put1.json?.data?.objectId;
    const pendingBytes = Buffer.from('reserved before freeze, never completed');
    const r2 = await reserve(pendingBytes); // in-flight upload at freeze time
    ctx.check('open second reservation (in flight)', r2.status === 201, { status: r2.status });
    const counts = async () => (await ctx.psql("select (select count(*) from public.workspaces) || ':' || (select count(*) from public.storage_objects) || ':' || (select count(*) from auth.users) || ':' || (select count(*) from auth.refresh_tokens);")).out;
    const before = await counts();
    // Freeze: operator SQL first, then the frozen Worker version.
    const f = await ctx.psql(sql('freeze.sql'));
    ctx.check('freeze.sql applied', f.code === 0, f.firstError || undefined);
    frozen = await start({ WRITE_FREEZE: 'true' });
    const z = `http://127.0.0.1:${frozen.port}`;
    const fcall = (m, p, opt) => api(ctx, m, z + p, opt);
    await new Promise((r) => setTimeout(r, 3000));
    const is503 = (r) => r.status === 503 && r.json?.error?.details?.[0]?.issue === 'write_freeze';
    ctx.check('frozen Worker POST workspace 503', is503(await fcall('POST', '/v1/workspaces', { token: teacher.token, body: { title: 'x' } })));
    ctx.check('frozen Worker PATCH workspace 503', is503(await fcall('PATCH', '/v1/workspaces/' + wsId, { token: teacher.token, body: { title: 'x' } })));
    ctx.check('frozen Worker in-flight upload PUT 503', r2.status === 201 && is503(await raw(z, 'PUT', '/v1/storage/uploads/' + r2.json.data.uploadId, teacher.token, pendingBytes)));
    ctx.check('frozen Worker storage DELETE 503', objectId ? is503(await fcall('DELETE', '/v1/storage/objects/' + objectId, { token: teacher.token })) : false);
    ctx.check('frozen Worker new upload reserve 503', is503(await fcall('POST', '/v1/storage/uploads', { token: teacher.token, body: { purpose: 'workspace_file', sizeBytes: 1, sha256: sha, scope: { workspaceId: wsId } } })));
    // Reads that must stay up, and the read impact list (not pass/fail: reported).
    ctx.check('frozen /v1/me 200', (await fcall('GET', '/v1/me', { token: teacher.token })).status === 200);
    const reads = {};
    for (const p of ['/v1/me/entitlements', '/v1/me/sessions', '/v1/workspaces', '/v1/workspaces/' + wsId, '/v1/workspaces/' + wsId + '/draft', '/v1/storage/usage', '/v1/storage/objects/' + objectId, '/v1/enrollments', '/v1/catalog/plans', '/v1/client-compat']) {
      const r = await fcall('GET', p, { token: p.startsWith('/v1/enrollments') ? student.token : teacher.token });
      reads[p.replace(wsId, ':ws').replace(objectId, ':obj')] = r.status;
    }
    ctx.check('frozen reads (status per path)', reads['/v1/workspaces'] === 200 && reads['/v1/storage/objects/:obj'] === 200, reads);
    // Old version (no gate) during the DB freeze: its writes must fail in the database.
    const old = await call('POST', '/v1/workspaces', { token: teacher.token, body: { title: 'old version bypass' } });
    ctx.check('unfrozen old Worker write refused by DB freeze', old.status >= 400, { status: old.status, code: old.json?.error?.code });
    const oldPut = await raw(o, 'PUT', '/v1/storage/uploads/' + r2.json?.data?.uploadId, teacher.token, pendingBytes);
    ctx.check('unfrozen old Worker in-flight upload not completed', oldPut.status >= 400, { status: oldPut.status });
    // Direct Supabase API and DB.
    const direct = await fetch(`${ctx.base}/rest/v1/profiles?id=eq.${teacher.id}`, { method: 'PATCH', headers: { apikey: ctx.anon, Authorization: 'Bearer ' + teacher.token, 'Content-Type': 'application/json', Prefer: 'return=minimal' }, body: JSON.stringify({ display_name: 'frozen' }) });
    ctx.check('direct PostgREST user write 405', direct.status === 405, { status: direct.status });
    const svc = await fetch(`${ctx.base}/rest/v1/workspaces?id=eq.${wsId}`, { method: 'PATCH', headers: { apikey: ctx.service, Authorization: 'Bearer ' + ctx.service, 'Content-Type': 'application/json', Prefer: 'return=minimal' }, body: JSON.stringify({ title: 'frozen' }) });
    ctx.check('direct PostgREST service_role write 405', svc.status === 405, { status: svc.status });
    const login = await api(ctx, 'POST', ctx.base + '/auth/v1/token?grant_type=password', { body: { email: 'nobody@example.test', password: 'x' } });
    const refresh = await api(ctx, 'POST', ctx.base + '/auth/v1/token?grant_type=refresh_token', { body: { refresh_token: teacher.refresh } });
    const adminCreate = await api(ctx, 'POST', ctx.base + '/auth/v1/admin/users', { token: ctx.service, apikey: ctx.service, body: { email: `ct-vm-frozen-${crypto.randomUUID()}@example.test`, password: 'Vm-' + crypto.randomUUID(), email_confirm: true } });
    ctx.check('direct Auth refresh and admin create refused', refresh.status >= 400 && adminCreate.status >= 400, { refresh: refresh.status, adminCreate: adminCreate.status, unknownLogin: login.status });
    const db = await ctx.psql("update public.workspaces set title = title where false;");
    ctx.check('direct DB session (postgres) write refused by default', db.code !== 0 && /read-only/.test(db.firstError), db.firstError);
    ctx.check('no rows changed during freeze', (await counts()) === before, { before });
    // Release.
    const rel = await ctx.psql(sql('release.sql'));
    released = rel.code === 0;
    ctx.check('release.sql applied', released, rel.firstError || undefined);
    await new Promise((r) => setTimeout(r, 3000));
    const again = await call('POST', '/v1/workspaces', { token: teacher.token, body: { title: 'after release' } });
    ctx.check('after release Worker write 201', again.status === 201, { status: again.status });
    const relog = await syntheticUser(ctx, 'after-release');
    ctx.check('after release login works', Boolean(relog.token));
    const settings = await ctx.psql("select count(*) from pg_db_role_setting s left join pg_roles r on r.oid = s.setrole where (s.setrole = 0 or r.rolname = 'authenticator') and array_to_string(s.setconfig, ',') ~ 'default_transaction_read_only|db_pre_request';");
    ctx.check('after release no freeze settings remain', settings.out === '0', { remaining: settings.out });
  } finally {
    if (!released) await ctx.psql(sql('release.sql'));
    await open.stop();
    if (frozen) await frozen.stop();
  }
}

async function plan(ctx, mode, logDir) {
  const t0 = (await ctx.psql("select to_char(now() at time zone 'utc', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"');")).out;
  const before = await preservation(ctx, t0);
  ctx.check('preservation baseline tables', Object.keys(before).length > 10, { tables: Object.keys(before).length });
  // A backup taken under the write freeze carries it (guard function, authenticator setting): the documented
  // post-restore step is the operator release.sql, applied exactly as written.
  const frozen = (await ctx.psql("select to_regprocedure('public.classtime_write_freeze_guard()') is not null;")).out === 't';
  if (frozen && mode !== 'F') {
    const rel = await ctx.psql(fs.readFileSync(path.join(ROOT, 'scripts', 'backup-write-freeze', 'release.sql'), 'utf8'));
    ctx.check('post-restore release.sql lifts the captured freeze', rel.code === 0, rel.firstError || undefined);
    await new Promise((r) => setTimeout(r, 3000));
  }
  if (mode === 'F') {
    await freezeRehearsal(ctx, path.resolve(ctx.api), logDir);
  } else if (mode === 'A') {
    vitest(ctx, 'account-api.integration.test.ts', logDir);
    await workerd(ctx);
  } else {
    const dir = path.join(ROOT, 'supabase', 'migrations');
    const pending = fs.readdirSync(dir).filter((f) => f.endsWith('.sql') && f.split('_')[0] > REMOTE_LAST).sort().map((f) => path.join(dir, f));
    ctx.check('latest main migrations pending', pending.length > 0, { count: pending.length, versions: pending.map((f) => path.basename(f).split('_')[0]) });
    const migrated = await applyFiles(ctx, 'migration', pending);
    const mid = await preservation(ctx, t0);
    ctx.check('rows preserved by migrations', JSON.stringify(mid) === JSON.stringify(before), { changed: Object.keys(before).filter((k) => mid[k] !== before[k]) });
    if (migrated) {
      vitest(ctx, 'workspace-storage.integration.test.ts', logDir);
      vitest(ctx, 'account-api.integration.test.ts', logDir);
      await workerd(ctx);
      const reviewed = await applyFiles(ctx, 'review SQL', REVIEW.map((n) => path.join(ROOT, 'supabase', 'review', n + '.sql')));
      ctx.check('review SQL applies on restored data', reviewed);
    }
  }
  const after = await preservation(ctx, t0);
  ctx.check('rows created before the run preserved', JSON.stringify(after) === JSON.stringify(before),
    { changed: Object.keys(before).filter((k) => after[k] !== before[k]) });
}

async function main() {
  const a = args(process.argv.slice(2));
  const ports = { api: await freePort(), bridge: await freePort() };
  const keys = runKeys();
  const token = crypto.randomBytes(32).toString('hex');
  const ctx = makeContext(ports, keys, token);
  ctx.api = a.api;
  const config = JSON.stringify({ external: ctx.base, privateJwk: keys.privateJwk, publicJwk: keys.publicJwk,
    legacySecret: crypto.randomBytes(32).toString('hex'), bridgeToken: token, maxSeconds: 3000 });
  const logDir = fs.mkdtempSync(path.join('R:\\', `ct-serve-${a.mode}-`));
  const host = spawn('py', ['-IB', path.join(__dirname, 'host.py'), '--serve', a.kit, a.seal, a.backup, String(ports.api), String(ports.bridge)],
    { stdio: ['pipe', 'pipe', 'ignore'] });
  host.stdin.end(config);
  const lines = [];
  let ran = false;
  let planError = null;
  const done = new Promise((resolve) => host.on('close', resolve));
  let buffered = '';
  host.stdout.on('data', async (chunk) => {
    buffered += chunk.toString();
    let i;
    while ((i = buffered.indexOf('\n')) >= 0) {
      const line = buffered.slice(0, i).replace(/\r$/, '');
      buffered = buffered.slice(i + 1);
      lines.push(line);
      if (line === 'VM-SERVING' && !ran) {
        ran = true;
        try { await plan(ctx, a.mode, logDir); } catch (e) { planError = e.name; }
        finally {
          try { await bridge(['__poweroff__'], { port: ports.bridge, token, stdin: null, stdout: { write() {} }, stderr: { write() {} } }); }
          catch { host.kill(); }
        }
      }
    }
  });
  const code = await done;
  const json = lines.filter((l) => l.startsWith('{')).pop();
  const report = {
    mode: a.mode, subject: 'backup', hostExit: code, served: ran, planError,
    guest: lines.filter((l) => l.startsWith('CT ') || l.startsWith('VM-')),
    host: json ? JSON.parse(json) : null,
    checks: ctx.results,
    passed: ran && !planError && ctx.results.length > 0 && ctx.results.every((r) => r.ok) && code === 2,
    logs: logDir,
  };
  fs.writeFileSync(a.out, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ mode: a.mode, passed: report.passed, checks: ctx.results.length,
    failed: ctx.results.filter((r) => !r.ok).map((r) => r.name), hostExit: code, planError }));
  process.exitCode = report.passed ? 0 : 2;
}

if (require.main === module) main().catch((e) => { console.error(e.message); process.exitCode = 1; });

module.exports = { runKeys, sign, REVIEW, REMOTE_LAST };

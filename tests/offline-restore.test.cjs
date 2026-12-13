'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');

const folder = path.join(__dirname, '..', 'scripts', 'offline-restore');
const python = process.platform === 'win32' ? 'py.exe' : 'python3';
const run = (args, cwd) => spawnSync(python, ['-I', '-B', ...args], { cwd, encoding: 'utf8' });

test('launcher refuses implicit real mode and never echoes the input', () => {
  const result = run([path.join(folder, 'host.py'), 'private-marker'], folder);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), {
    WriteFreezeVerified: false, RestoreVerified: false, CanRestore: false,
    DeploymentAuthorized: false, BackupStatus: 'PRELIMINARY_ONLY', result: 'BLOCKED',
  });
});

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-proof-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (key, data) => fs.writeFileSync(path.join(root, key), data);
  const payload = 'safe';
  const key = 'private-marker';
  const hash = data => createHash('sha256').update(data).digest('hex');
  const listing = [{ Path: key, Size: 4, IsDir: false, Hashes: { sha256: hash(payload) } }];
  fs.mkdirSync(path.join(root, 'database'));
  fs.mkdirSync(path.join(root, 'r2'));
  const files = {
    ['r2/' + key]: payload, 'database/roles-no-passwords.sql': '-- fixture',
    'r2-inventory-before.json': JSON.stringify(listing), 'r2-inventory-after.json': JSON.stringify(listing),
  };
  for (const [k, v] of Object.entries(files)) write(k, v);
  const seal = () => write('sha256-manifest.json', JSON.stringify(Object.entries(files)
    .map(([Path, data]) => ({ Path, Bytes: Buffer.byteLength(data), SHA256: hash(data) }))));
  seal();
  write('summary.json', JSON.stringify({ R2DownloadCheck: 'PASS', R2ListingStable: true, R2Objects: 1, R2Bytes: 4 }));
  const check = () => {
    const result = run(['-c', 'import runpy,sys; runpy.run_path(sys.argv[1])["verify_files"]()',
      path.join(folder, 'guest.py')], root);
    assert.doesNotMatch(result.stdout, /private-marker/);
    return result.status;
  };
  return { root, write, files, seal, check, listing };
}

test('manifest rejects same-size damage, missing files and extra files', t => {
  const { root, write, check } = fixture(t);
  assert.equal(check(), 0);
  write('r2/private-marker', 'bad!');
  assert.equal(check(), 1);
  write('r2/private-marker', 'safe');
  write('extra', 'x');
  assert.equal(check(), 1);
  fs.unlinkSync(path.join(root, 'extra'));
  fs.unlinkSync(path.join(root, 'r2/private-marker'));
  assert.equal(check(), 1);
});

test('R2 changes fail even with recomputed manifest hashes', t => {
  const { files, write, listing, seal, check } = fixture(t);
  assert.equal(check(), 0);
  listing[0].Hashes.sha256 = '0'.repeat(64);
  for (const phase of ['after', 'before']) {
    const key = 'r2-inventory-' + phase + '.json';
    files[key] = JSON.stringify(listing);
    write(key, files[key]);
    seal();
    assert.equal(check(), 1);
  }
});

// pg_stat_statements ACL provenance. The real VM run reported 3 original-only and 7 restored-only
// grant statements. Reproduce that exact drift and prove the guest.py alignment removes it.
const IMAGE = 'supabase/postgres@sha256:1fe65f6411963e7aee04b9bbf4dbec784879cf179e447ca54b040454bb01e6a7';
function alignSql() {
  const source = fs.readFileSync(path.join(folder, 'guest.py'), 'utf8').replace(/\r/g, '');
  const block = /# BEGIN ALIGN_INIT_PRIVS\nALIGN_INIT_PRIVS = """\n([\s\S]+?)"""\n# END ALIGN_INIT_PRIVS/.exec(source);
  assert.ok(block, 'alignment block');
  return block[1].replace(/\\\\/g, '\\');
}

test('guest audit requires exact grant equality and keeps statistics reset closed', () => {
  const source = fs.readFileSync(path.join(folder, 'guest.py'), 'utf8');
  assert.match(source, /require\(a == b\)/);
  assert.doesNotMatch(source, /for delta in \(a - b, b - a\)/);
  assert.match(source, /ALIGN_INIT_PRIVS \+ "COMMIT;"/);
  assert.match(alignSql(), /o\.rolname <> b\.rolname/);
});

function pinnedImage() {
  if (process.platform !== 'win32') return false;
  const cli = path.join(process.env.LOCALAPPDATA || '', 'Programs/DockerDesktop/resources/bin/docker.exe');
  if (!fs.existsSync(cli)) return false;
  const r = spawnSync(cli, ['--host', 'npipe:////./pipe/dockerDesktopLinuxEngine', 'image', 'inspect', IMAGE],
    { windowsHide: true, timeout: 20000 });
  return r.status === 0;
}

test('init privilege alignment reproduces source pg_stat_statements grants exactly',
  { skip: !pinnedImage() && 'pinned Supabase image unavailable', timeout: 300000 }, () => {
    const { disposableSupabase } = require('../scripts/synthetic-supabase-container.cjs');
    const members = ['view extensions.pg_stat_statements', 'view extensions.pg_stat_statements_info',
      'function extensions.pg_stat_statements(boolean)', 'function extensions.pg_stat_statements_info()',
      'function extensions.pg_stat_statements_reset(oid,oid,bigint,boolean)']
      .map(m => `alter ${m} owner to postgres;`).join('\n');
    const effective = `select string_agg(x, ',' order by x) from (select format('%s|%s|%s|%s', o.n, coalesce(nullif(a.grantee,0)::regrole::text,'PUBLIC'),
      a.privilege_type, a.is_grantable) x from (
      select c.relname n, c.relacl acl from pg_class c where c.relnamespace='extensions'::regnamespace and c.relname like 'pg_stat_statements%' and c.relkind='v'
      union all select p.proname, coalesce(p.proacl, acldefault('f', p.proowner)) from pg_proc p
      where p.pronamespace='extensions'::regnamespace and p.proname like 'pg_stat_statements%') o cross join lateral aclexplode(o.acl) a) e`;
    const report = {};
    const out = {};
    disposableSupabase(report, 'acl', (sql, exec) => {
      const as = (user, db, input) => exec('psql', ['-U', user, '-w', '-d', db, '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], input).toString().trim();
      const grants = db => exec('pg_dump', ['-U', 'supabase_admin', '-w', '-d', db, '-s']).toString()
        .split('\n').filter(l => /^(GRANT|REVOKE) /.test(l) && /pg_stat_statements/.test(l));
      sql('create database src owner postgres; create database drift owner postgres; create database fixed owner postgres;');
      for (const db of ['src', 'drift', 'fixed']) {
        // Same bootstrap shape as the image and as pg_restore under the bootstrap superuser.
        as('supabase_admin', db, `create schema extensions authorization postgres; grant usage on schema extensions to public;
create extension pg_stat_statements with schema extensions;
grant all on extensions.pg_stat_statements, extensions.pg_stat_statements_info to postgres with grant option;
grant execute on all functions in schema extensions to postgres with grant option;`);
      }
      // Managed source: owned by postgres, init privileges recorded for postgres, dashboard grants by postgres.
      as('supabase_admin', 'src', 'begin;' + members + alignSql() + 'commit;');
      as('postgres', 'src', `grant all on extensions.pg_stat_statements, extensions.pg_stat_statements_info to dashboard_user;
grant execute on function extensions.pg_stat_statements(boolean), extensions.pg_stat_statements_info(),
 extensions.pg_stat_statements_reset(oid,oid,bigint,boolean) to dashboard_user;`);
      const source = grants('src');
      // Previous guest.py: ownership replay only. Fixed guest.py: ownership replay plus alignment.
      as('supabase_admin', 'drift', 'begin;' + members + 'commit;');
      as('supabase_admin', 'fixed', 'begin;' + members + alignSql() + 'commit;');
      for (const db of ['drift', 'fixed']) as('postgres', db, source.join('\n'));
      const diff = (x, y) => x.filter(l => !y.includes(l)).length;
      for (const db of ['drift', 'fixed']) {
        const g = grants(db);
        out[db] = { sourceOnly: diff(source, g), restoredOnly: diff(g, source),
          effective: as('supabase_admin', db, effective) === as('supabase_admin', 'src', effective) };
      }
      out.sourceGrants = source.length;
      out.appReset = as('supabase_admin', 'fixed', `select count(*) from pg_roles r where r.rolname in ('anon','authenticated','service_role')
        and has_function_privilege(r.oid,'extensions.pg_stat_statements_reset(oid,oid,bigint,boolean)','EXECUTE')`);
    });
    assert.equal(report.containerCleaned, true);
    assert.ok(out.sourceGrants > 0);
    assert.deepEqual(out.drift, { sourceOnly: 3, restoredOnly: 7, effective: true });
    assert.deepEqual(out.fixed, { sourceOnly: 0, restoredOnly: 0, effective: true });
    assert.equal(out.appReset, '0');
  });

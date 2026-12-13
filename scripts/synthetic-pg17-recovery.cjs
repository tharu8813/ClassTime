'use strict';
// No input paths, DSNs or inherited libpq settings. Only fresh synthetic clusters.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes, randomInt } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { objectFile, verifyCustomBundle } = require('./backup-rehearsal.cjs');
const { digest, scan, registry, compare, checkArchive } = require('./synthetic-recovery-checks.cjs');

const report = {
  syntheticOnly: true, stage: 'arguments', completed: false, cleaned: false,
  writeFreezeVerified: false, restoreVerified: false, canRestore: false,
  deploymentAuthorized: false, backupStatus: 'PRELIMINARY_ONLY',
};
const fixture = path.join(__dirname, '../tests/fixtures/backup-db');
const read = name => fs.readFileSync(path.join(fixture, name), 'utf8');
const win = process.platform === 'win32';
const bin = win ? path.join(process.env.SystemDrive + '/', 'ClassTime-Tools/PostgreSQL/bin') : '/usr/lib/postgresql/17/bin';

function run() {
  const docker = process.argv.length === 3 && process.argv[2] === '--supabase';
  if (!docker && process.argv.length !== 2) throw Error();
  report.backend = docker ? 'supabase' : 'native';
  report.stage = 'temporary-directory';
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-synthetic-pg17-'));
  const bundle = path.join(root, 'bundle');
  const dump = path.join(bundle, 'fixture.dump');
  const roles = path.join(bundle, 'roles.sql');
  const backup = path.join(root, 'copy');
  const keys = ['fixture/1', 'fixture/2'];
  let safe = true;
  let snapshot;

  function cluster(name, work) {
    if (docker) return require('./synthetic-supabase-container.cjs').disposableSupabase(report, name, work);
    const data = path.join(root, name);
    const port = String(randomInt(49152, 65536));
    const secret = randomBytes(32).toString('hex');
    const pass = path.join(root, name + '.pw');
    const env = { PATH: bin, LC_ALL: 'C', HOME: root, TEMP: root, TMP: root, APPDATA: root };
    if (win) {
      env.SystemRoot = process.env.SystemRoot;
      env.PATH += ';' + path.join(env.SystemRoot, 'System32');
    }
    function exec(tool, args, input, client = false) {
      const result = spawnSync(path.join(bin, tool + (win ? '.exe' : '')), args, {
        stdio: tool === 'pg_ctl' ? 'ignore' : 'pipe', cwd: root, input, windowsHide: true, timeout: 60000,
        env: client ? { ...env, PGPASSWORD: secret, PGREQUIREAUTH: 'scram-sha-256' } : env,
      });
      if (result.status !== 0 || result.error) throw Error(tool);
      return result.stdout;
    }
    const connection = ['-h', '127.0.0.1', '-p', port, '-U', 'fixture_admin', '-w', '-d', 'postgres'];
    const sql = input => exec('psql', [...connection, '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], input, true).toString().trim();
    report.stage = name + '-init';
    if (!/PostgreSQL\) 17\./.test(exec('postgres', ['--version']))) throw Error();
    fs.writeFileSync(pass, secret + '\n', { flag: 'wx', mode: 0o600 });
    exec('initdb', ['-D', data, '-U', 'fixture_admin', '--pwfile=' + pass,
      '--auth=scram-sha-256', '--locale=C', '--encoding=UTF8', '--no-sync']);
    fs.unlinkSync(pass);
    fs.appendFileSync(path.join(data, 'postgresql.conf'), "\nunix_socket_directories = ''\n");
    report.stage = name + '-start';
    safe = false;
    try {
      exec('pg_ctl', ['-D', data, '-l', path.join(root, name + '.log'), '-w', '-t', '30',
        '-o', '-h 127.0.0.1 -p ' + port, 'start']);
      report.stage = name + '-identity';
      if (fs.realpathSync.native(sql('SHOW data_directory')) !== fs.realpathSync.native(data)) throw Error();
      work(sql, exec, connection);
    } finally {
      if (fs.existsSync(path.join(data, 'postmaster.pid'))) {
        exec('pg_ctl', ['-D', data, '-m', 'fast', '-w', '-t', '30', 'stop']);
        safe = !fs.existsSync(path.join(data, 'postmaster.pid'));
      }
      if (!safe) throw Error('Shutdown unconfirmed');
    }
  }

  try {
    fs.mkdirSync(bundle);
    fs.mkdirSync(path.join(bundle, 'objects'));
    fs.copyFileSync(path.join(fixture, 'roles.sql'), roles);
    keys.forEach((key, i) => fs.writeFileSync(path.join(bundle, objectFile(key)), ['synthetic A', 'synthetic B'][i]));
    const before = scan(bundle, keys);
    cluster('source', (sql, exec, connection) => {
      report.stage = 'source-fixtures';
      sql(fs.readFileSync(roles));
      sql(read('source.sql'));
      sql(read('verify.sql'));
      snapshot = sql(read('snapshot.sql'));
      compare(before, registry(JSON.parse(snapshot)));
      report.stage = 'dump';
      // Supabase already provisions its internal schemas in each fresh cluster.
      const scope = docker ? ['--schema=rehearsal'] : [];
      const archive = exec('pg_dump', [...connection, '-Fc', ...scope], undefined, true);
      fs.writeFileSync(dump, archive, { flag: 'wx' });
      report.stage = 'archive';
      checkArchive(exec('pg_restore', ['--list'], archive).toString());
      exec('pg_restore', ['--file', docker ? '/dev/null' : os.devNull], archive);
    });
    report.stage = 'manifest';
    compare(before, scan(bundle, keys));
    const manifest = { version: 1, objects: before, registry: registry(JSON.parse(snapshot)),
      files: ['roles.sql', 'fixture.dump'].map(name => ({ name, ...digest(fs.readFileSync(path.join(bundle, name))) })) };
    report.files = verifyCustomBundle(bundle, manifest);
    fs.cpSync(bundle, backup, { recursive: true, force: false, errorOnExist: true });
    verifyCustomBundle(backup, manifest);
    cluster('target', (sql, exec, connection) => {
      report.stage = 'target-restore';
      verifyCustomBundle(backup, manifest);
      sql(fs.readFileSync(path.join(backup, 'roles.sql')));
      exec('pg_restore', [...connection, '--exit-on-error', '--single-transaction'],
        fs.readFileSync(path.join(backup, 'fixture.dump')), true);
      report.stage = 'target-verify';
      const restored = sql(read('snapshot.sql'));
      if (restored !== snapshot) throw Error();
      compare(scan(backup, keys), registry(JSON.parse(restored)));
      sql(read('verify.sql'));
      sql(read('target-write.sql'));
      report.stage = 'supabase-probe';
      report.supabase = JSON.parse(sql(read('compatibility.sql')));
      report.supabasePrerequisites = report.supabase.pg17 && report.supabase.availableExtensions === 4 &&
        report.supabase.installedExtensions === 4 && report.supabase.vaultInstalled &&
        report.supabase.vaultObjects && report.supabase.roles === 6 &&
        report.supabase.auth && report.supabase.storage && report.supabase.ledger;
    });
    report.stage = 'cleanup';
  } finally {
    if (safe) {
      fs.rmSync(root, { recursive: true, maxRetries: 3 });
      report.cleaned = !docker || report.containerCleaned === true;
    }
  }
  report.stage = 'synthetic-complete';
  report.completed = true;
}

try { run(); } catch { process.exitCode = 1; }
console.log(JSON.stringify(report));

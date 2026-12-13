'use strict';
// Fixed local Docker Desktop pipe. No remote contexts, bind mounts, published ports or pulls.
const { spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const path = require('node:path');
const image = 'supabase/postgres@sha256:1fe65f6411963e7aee04b9bbf4dbec784879cf179e447ca54b040454bb01e6a7';

function disposableSupabase(report, name, work) {
  if (process.platform !== 'win32') throw Error();
  const cli = path.join(process.env.LOCALAPPDATA, 'Programs/DockerDesktop/resources/bin/docker.exe');
  const label = 'ct-rehearsal-' + randomBytes(16).toString('hex');
  function docker(args, input, create = false) {
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (/^(DOCKER_|POSTGRES_|PG)/i.test(key)) delete env[key];
    if (create) env.POSTGRES_PASSWORD = randomBytes(32).toString('hex');
    const result = spawnSync(cli, ['--host', 'npipe:////./pipe/dockerDesktopLinuxEngine', ...args],
      { input, env, windowsHide: true, timeout: 90000, maxBuffer: 8 * 1024 * 1024 });
    if (result.error || result.status !== 0) throw Error('Docker operation failed');
    return result.stdout;
  }

  report.stage = name + '-docker-create';
  report.containerCleaned = false;
  const id = docker(['create', '--pull=never', '--name', label, '--network=none', '--log-driver=none',
    '--tmpfs', '/var/lib/postgresql/data:rw,size=512m', '--tmpfs', '/tmp:rw,size=128m',
    '--ulimit', 'core=0', '-e', 'POSTGRES_PASSWORD', image], undefined, true).toString().trim();
  if (!/^[a-f0-9]{64}$/.test(id)) throw Error();
  const inspect = format => docker(['inspect', '--format', format, id]).toString().trim();
  try {
    report.stage = name + '-docker-start';
    docker(['start', id]);
    if (inspect('{{.HostConfig.NetworkMode}} {{.HostConfig.LogConfig.Type}} {{len .HostConfig.Binds}}') !== 'none none 0') throw Error();
    docker(['exec', id, 'sh', '-ec', `
      for n in $(seq 1 60); do
        if [ "$(head -1 "$PGDATA/postmaster.pid" 2>/dev/null)" = 1 ] && pg_isready -q -U supabase_admin -d postgres; then
          test "$(stat -f -c %T "$PGDATA/pg_wal")" = tmpfs
          exit 0
        fi
        sleep 1
      done
      exit 1`]);
    const exec = (tool, args, input) => docker(['exec', '-i', id, tool, ...args], input);
    const connection = ['-U', 'supabase_admin', '-w', '-d', 'postgres'];
    const sql = input => exec('psql', [...connection, '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], input).toString().trim();
    report.stage = name + '-vault';
    if (sql('SELECT count(*) FROM vault.secrets') !== '0') throw Error();
    sql(`BEGIN;
DO $$
DECLARE
  marker text := gen_random_uuid()::text;
  item uuid;
BEGIN
  item := vault.create_secret(marker);
  IF NOT EXISTS (SELECT FROM vault.decrypted_secrets WHERE id=item AND decrypted_secret=marker)
    OR EXISTS (SELECT FROM vault.secrets WHERE id=item AND secret=marker) THEN
    RAISE EXCEPTION 'Synthetic Vault mismatch';
  END IF;
END $$;
ROLLBACK;`);
    if (sql('SELECT count(*) FROM vault.secrets') !== '0') throw Error();
    report[name + 'VaultRoundTrip'] = true;
    work(sql, exec, connection);
  } finally {
    if (inspect('{{.State.Running}}') === 'true') docker(['stop', '--time', '30', id]);
    const status = inspect('{{.State.ExitCode}}');
    docker(['rm', id]);
    report.containerCleaned = true;
    if (status !== '0') throw Error('Abnormal container shutdown');
  }
}

module.exports = { disposableSupabase };

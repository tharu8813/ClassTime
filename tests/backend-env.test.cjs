'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const backend = require('../scripts/backend-env.cjs');

const root = path.resolve(__dirname, '..');

test('백엔드 CLI 3종이 package.json devDependencies에 정확한 버전으로 고정되어 있다', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  for (const name of ['supabase', 'wrangler', 'resend-cli']) {
    assert.match(pkg.devDependencies[name] || '', /^\d+\.\d+\.\d+$/, name);
  }
  for (const name of ['backend:check', 'backend:status', 'backend:auth', 'backend:migrations']) {
    assert.match(pkg.scripts[name] || '', /^node scripts\/backend-env\.cjs /, name);
  }
});

test('supabase migration list 표 출력에서 로컬·원격 버전을 읽는다', () => {
  const rows = backend.parseMigrationList([
    '',
    '   Local          | Remote         | Time (UTC)',
    '  ----------------|----------------|---------------------',
    '   20261207144638 |                | 2026-12-07 14:46:38',
    '   20261207144639 | 20261207144639 | 2026-12-07 14:46:39',
    '                  | 20261207999999 | 2026-12-07 99:99:99',
  ].join('\n'));
  assert.deepEqual(rows, [
    { local: '20261207144638', remote: null },
    { local: '20261207144639', remote: '20261207144639' },
    { local: null, remote: '20261207999999' },
  ]);
});

test('CLI 2.x가 백틱으로 감싼 표와 JSON 출력을 모두 읽는다', () => {
  const text = [
    '   Local            | Remote           | Time (UTC)',
    '  ------------------|------------------|-----------------------',
    '   `20261207144638` | ` `              | `2026-12-07 14:46:38`',
    '   `20261207144639` | `20261207144639` | `2026-12-07 14:46:39`',
  ].join('\n');
  const expected = [
    { local: '20261207144638', remote: null },
    { local: '20261207144639', remote: '20261207144639' },
  ];
  assert.deepEqual(backend.parseMigrationList(text), expected);
  const json = JSON.stringify({ migrations: [
    { local: '20261207144638', remote: '', time: '2026-12-07 14:46:38' },
    { local: '20261207144639', remote: '20261207144639', time: '2026-12-07 14:46:39' },
  ] });
  assert.deepEqual(backend.parseMigrationList(json), expected);
  assert.deepEqual(backend.parseMigrationList('알 수 없는 출력'), []);
});

function migrationFixture() {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'supabase', 'migration-manifest.json'), 'utf8'));
  const versions = manifest.remote_migrations.map(m => m.version);
  const baseline = manifest.reconstructed_baseline;
  const baselineV = path.basename(baseline).slice(0, 14);
  const rows = [{ local: baselineV, remote: null }, ...versions.map(v => ({ local: v, remote: v }))];
  return { manifest, versions, baseline, baselineV, rows };
}
const levels = out => out.map(r => r.level);

test('원격 50개·manifest 원본·복원 baseline을 구분해 일치할 때만 통과한다', () => {
  const { manifest, versions, baseline, baselineV, rows } = migrationFixture();
  assert.equal(versions.length, 50);
  const out = backend.compareMigrationHistory(rows, manifest, baseline);
  assert.deepEqual(levels(out), ['ok'], JSON.stringify(out));
  assert.match(out[0].message, /50 remote = 50 manifest originals/);
  assert.match(out[0].message, new RegExp(baselineV + ' is local-only by design'));
});

test('비교 대상이 없거나 일부만 비교되면 성공으로 처리하지 않는다', () => {
  const { manifest, versions, baseline, baselineV, rows } = migrationFixture();
  assert.deepEqual(levels(backend.compareMigrationHistory([], manifest, baseline)), ['fail']);
  // CLI가 로컬 열만 돌려준 경우(원격 0개)
  const localOnly = rows.map(r => ({ local: r.local, remote: null }));
  assert.ok(levels(backend.compareMigrationHistory(localOnly, manifest, baseline)).includes('fail'));
  // 원격에 있으나 manifest·저장소에 없는 마이그레이션
  const extraRemote = [...rows, { local: null, remote: '20261208000000' }];
  assert.ok(levels(backend.compareMigrationHistory(extraRemote, manifest, baseline)).includes('fail'));
  // manifest에 있으나 원격 이력에서 빠진 마이그레이션
  const missing = rows.filter(r => r.remote !== versions[5]).concat({ local: versions[5], remote: null });
  assert.ok(levels(backend.compareMigrationHistory(missing, manifest, baseline)).includes('fail'));
  // 복원 baseline이 원격에 적용된 경우
  const pushedBaseline = rows.map(r => (r.local === baselineV ? { local: baselineV, remote: baselineV } : r));
  assert.ok(levels(backend.compareMigrationHistory(pushedBaseline, manifest, baseline)).includes('fail'));
  // 새 로컬 마이그레이션은 경고(검토 대기)
  const pending = [...rows, { local: '20261208000000', remote: null }];
  assert.deepEqual(levels(backend.compareMigrationHistory(pending, manifest, baseline)), ['warn', 'ok']);
});

test('출력에서 토큰·키 형태 문자열을 가린다', () => {
  const out = backend.scrub('key re_abcdefghijklmnop token sbp_0123456789abcdefghij Bearer abc.def eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZSJ9.sig');
  assert.doesNotMatch(out, /re_abcdefghijklmnop|sbp_0123456789|abc\.def|eyJhbGci/);
});

test('저장소 마이그레이션 원본이 manifest와 일치하고 복원 baseline만 원격 이력 밖에 있다', () => {
  backend.results.length = 0;
  const off = backend.checkMigrationsOffline();
  assert.ok(off);
  assert.deepEqual(backend.results.filter(r => r.level === 'fail').map(r => r.message), []);
  assert.deepEqual(backend.results.filter(r => r.level === 'warn').map(r => r.message), []);
  assert.equal(off.files.length, off.manifest.remote_migrations.length + (off.manifest.pending_migrations || []).length + 1);
});

test('검토된 원격 미적용 마이그레이션은 원본과 겹치지 않고 원본보다 뒤 버전이다', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'supabase', 'migration-manifest.json'), 'utf8'));
  const applied = manifest.remote_migrations.map(m => m.version);
  const last = applied.slice().sort().at(-1);
  for (const m of manifest.pending_migrations || []) {
    assert.ok(!applied.includes(m.version), `${m.version} is already applied`);
    assert.ok(m.version > last, `${m.version} must sort after the last applied migration ${last}`);
    assert.match(path.basename(m.path), new RegExp(`^${m.version}_${m.name}\.sql$`));
  }
});

test('자동화 스크립트는 원격 변경 명령을 실행하지 않는다', () => {
  const src = fs.readFileSync(path.join(root, 'scripts', 'backend-env.cjs'), 'utf8');
  const calls = [...src.matchAll(/runCli\('(\w+)',\s*\[([^\]]*)\]/g)].map(m => `${m[1]} ${m[2]}`);
  assert.ok(calls.length >= 5);
  const forbidden = /'(deploy|push|reset|repair|up|down|delete|put|send|create|login|logout|secret|unset|set|link|init|start|stop|pull)'/;
  for (const c of calls) assert.doesNotMatch(c, forbidden, c);
});

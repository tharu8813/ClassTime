'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {
  EXPECTED, validate, drift, docs, remote, parseFrontmatter,
  compareFingerprint, normalizeFingerprint, dbReferences, SNAPSHOT,
} = require('../scripts/classtime-skills.cjs');

const root = path.resolve(__dirname, '..');

test('ClassTime 전용 Skills 13개가 구조·Frontmatter·링크·경로 검사를 통과한다', () => {
  assert.equal(EXPECTED.length, 13);
  const failures = validate().filter(r => r.level === 'fail');
  assert.deepEqual(failures.map(r => `${r.skill}: ${r.message}`), []);
});

test('ClassTime 전용 Skills는 manifest에 local 출처로 등록되고 lock 파일에는 없다', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, '.agents', 'manifest.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'skills-lock.json'), 'utf8'));
  for (const name of EXPECTED) {
    assert.equal(manifest.skills[name]?.source, 'local', name);
    assert.equal(lock.skills[name], undefined, name);
  }
});

test('조사 기록과 저장소 상태 비교에 실패 항목이 없다', () => {
  assert.deepEqual(drift().filter(r => r.level === 'fail').map(r => r.message), []);
});

test('Frontmatter 파서는 중첩 metadata를 읽고 잘못된 줄을 알린다', () => {
  const ok = parseFrontmatter('---\nname: a-b\ndescription: "x"\nmetadata:\n  owner: classtime\n---\n# t\n');
  assert.equal(ok.data.name, 'a-b');
  assert.equal(ok.data.description, 'x');
  assert.equal(ok.data.metadata.owner, 'classtime');
  assert.ok(parseFrontmatter('---\n- list\n---\n').__error);
  assert.equal(parseFrontmatter('# no frontmatter'), null);
});

const snapshot = () => JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8'));

test('Supabase 문서·스냅샷·survey.json·Skills의 DB 이름이 서로 맞다 (오프라인)', () => {
  assert.deepEqual(docs().filter(r => r.level === 'fail').map(r => `${r.skill}: ${r.message}`), []);
});

test('기록된 스냅샷은 자기 자신과 비교하면 차이가 없다', () => {
  const fp = snapshot().fingerprint;
  const results = compareFingerprint(fp, structuredClone(fp));
  assert.deepEqual(results.map(r => r.level), ['ok']);
});

test('원격 비교는 새 마이그레이션·표·권한·정의 변경과 RLS 꺼짐을 실패로 알린다', () => {
  const fp = snapshot().fingerprint;
  const changed = structuredClone(fp);
  changed.migrations.versions.push('29991231000000_new_feature');
  changed.migrations.count += 1;
  changed.migrations.latest = { version: '29991231000000', name: 'new_feature' };
  changed.tables.push('new_table');
  changed.rlsDisabled = ['new_table'];
  changed.clientGrants.push('new_table:anon:SELECT');
  changed.hashes.columns = 'x';
  changed.counts.columns += 3;
  const messages = compareFingerprint(fp, changed).filter(r => r.level === 'fail').map(r => r.message).join('\n');
  for (const want of ['29991231000000_new_feature', 'tables: +[new_table]', 'RLS disabled: new_table', 'new_table:anon:SELECT', 'hashes.columns', 'counts.columns']) {
    assert.ok(messages.includes(want), `missing "${want}" in:\n${messages}`);
  }
});

test('remote 명령은 MCP 결과 형태의 입력 파일을 읽고, 입력이 없으면 실패한다', () => {
  const fp = snapshot().fingerprint;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'classtime-fp-'));
  try {
    const file = path.join(dir, 'fp.json');
    fs.writeFileSync(file, 'result:\n' + JSON.stringify([{ fingerprint: fp }]) + '\n');
    assert.deepEqual(remote(file).map(r => r.level), ['ok']);
    assert.equal(remote(undefined)[0].level, 'fail');
    fs.writeFileSync(file, '{"nope":1}');
    assert.equal(remote(file)[0].level, 'fail');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  assert.equal(normalizeFingerprint(JSON.stringify({ fingerprint: JSON.stringify(fp) })).migrations.count, fp.migrations.count);
});

test('DB 이름 추출은 백틱 안의 public·private 이름만 읽는다', () => {
  const refs = dbReferences('`public.profiles(id)` and `private.current_session_is_live()` but not public.plans or `auth.users`').map(r => r.name);
  assert.deepEqual(refs, ['public.profiles', 'private.current_session_is_live']);
});

const { guides, sync, globToRegExp } = require('../scripts/classtime-skills.cjs');

test('에이전트 지침: AGENTS.md 단일 기준, Skill 선택표, 링크·경로·비밀값·동기화 규칙 검사를 통과한다', () => {
  assert.deepEqual(guides().filter(r => r.level !== 'ok').map(r => `${r.skill}: ${r.message}`), []);
});

test('CLAUDE.md는 첫 줄에서 AGENTS.md를 불러온다', () => {
  const claude = fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8');
  assert.equal(claude.split(/\r?\n/)[0].trim(), '@AGENTS.md');
});

test('글롭 변환은 ** 는 폴더를 넘고 * 는 한 폴더 안에서만 맞춘다', () => {
  assert.ok(globToRegExp('supabase/migrations/**').test('supabase/migrations/a/b.sql'));
  assert.ok(globToRegExp('**/wrangler.toml').test('wrangler.toml'));
  assert.ok(globToRegExp('**/wrangler.toml').test('workers/api/wrangler.toml'));
  assert.ok(globToRegExp('supabase/migrations/*payment*').test('supabase/migrations/2026_payment_x.sql'));
  assert.ok(!globToRegExp('supabase/migrations/*payment*').test('supabase/migrations/x/payment.sql'));
  assert.ok(!globToRegExp('core/learning.cjs').test('core/learningXcjs'));
});

test('sync는 변경 파일에 맞는 규칙을 찾고, 검토 대상이 함께 바뀌지 않으면 경고한다', () => {
  const r1 = sync({ files: ['supabase/migrations/29991231000000_new_payment_table.sql'] });
  const ids = r1.map(r => r.skill);
  assert.ok(ids.includes('database-schema') && ids.includes('billing'), ids.join(','));
  assert.ok(r1.filter(r => r.skill === 'database-schema').every(r => r.level === 'warn'));

  const r2 = sync({ files: ['core/runtime/problem-execution.cjs', '.agents/skills/classtime-grading/SKILL.md'] });
  assert.deepEqual(r2.map(r => [r.skill, r.level]), [['grading-engine', 'ok']]);

  const r3 = sync({ files: ['README.md'] });
  assert.deepEqual(r3.map(r => r.level), ['ok']);
  assert.match(r3[0].message, /no sync rule applies/);
});

test('sync 규칙은 STEP 6의 변경 종류 10가지를 모두 다룬다', () => {
  const rules = JSON.parse(fs.readFileSync(path.join(root, '.agents', 'sync-rules.json'), 'utf8')).rules.map(r => r.id);
  for (const id of ['database-schema', 'api', 'external-service', 'env-bindings', 'permissions', 'billing', 'file-format', 'grading-engine', 'security-policy', 'deployment']) {
    assert.ok(rules.includes(id), id);
  }
});

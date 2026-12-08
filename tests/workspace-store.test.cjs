'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { WorkspaceStore, openWorkspace, updateWorkspace } = require('../core/workspace-store.cjs');
const { createWorkspace } = require('../core/workspace.cjs');
const { workspaceBackupDirectory } = require('../core/workspace-files.cjs');

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'classtime-workspace-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filename = path.join(dir, '학교.classworkspace');
  const store = new WorkspaceStore(filename, { create: true });
  const state = store.save(createWorkspace('처음'), 0, 'create'); store.close();
  return { filename, state };
}
test('생성·저장·재열기, 무변경 저장은 새 백업을 만들지 않음', t => {
  const { filename, state } = setup(t);
  assert.deepEqual(openWorkspace(filename), state);
  const next = structuredClone(state.workspace); next.title = '수정';
  const saved = updateWorkspace(filename, s => s.save(next, state.revision));
  assert.equal(saved.revision, 2);
  assert.deepEqual(openWorkspace(filename).workspace, next);
  updateWorkspace(filename, s => {
    assert.equal(s.save(next, 2).revision, 2);
    assert.equal(s.history().length, 2);
  });
});
test('자동 저장은 매 변경마다 충돌 검사용 리비전을 새로 발급한다', t => {
  const { filename, state } = setup(t);
  updateWorkspace(filename, s => {
    const first = s.save({ ...state.workspace, title: '자동 1' }, state.revision, 'autosave');
    const stale = s.load();
    const next = s.save({ ...first.workspace, title: '자동 2' }, first.revision, 'autosave');
    assert.notEqual(next.revision, stale.revision);
    assert.throws(() => s.save({ ...stale.workspace, title: '덮어쓰기' }, stale.revision, 'autosave'), /다른 창/);
    assert.equal(s.load().workspace.title, '자동 2');
    assert.equal(s.save(next.workspace, next.revision, 'autosave').revision, next.revision);
  });
});
test('저장 이력과 소스 사본은 최근 80개만 남긴다', t => {
  const { filename, state } = setup(t);
  updateWorkspace(filename, s => {
    let rev = state.revision;
    for (let i = 0; i < 85; i++) rev = s.save({ ...state.workspace, title: `수동 ${i}` }, rev, 'manual').revision;
    assert.equal(s.history().length, 80);
    assert.equal(s.load().workspace.title, '수동 84');
    assert.equal(s.load().revision, rev);
    assert.equal(fs.existsSync(`${filename}.files`), false, '소스는 워크스페이스 DB 안에만 저장');
  });
});
test('복원 전 현재 작업 보존 및 복원 되돌리기', t => {
  const { filename, state } = setup(t);
  updateWorkspace(filename, s => {
    s.save({ ...state.workspace, title: '새 작업' }, 1);
    const restored = s.restore(1, 2);
    assert.equal(restored.workspace.title, '처음'); assert.equal(restored.revision, 3);
    assert.equal(s.restore(2, 3).workspace.title, '새 작업');
    assert.equal(s.history().length, 4);
  });
});
test('동시 수정, 잘못된 데이터, ID 변경은 기존 저장본 유지', t => {
  const { filename, state } = setup(t);
  updateWorkspace(filename, s => {
    assert.throws(() => s.save({ ...state.workspace, title: 'stale' }, 0), /다른 창/);
    assert.throws(() => s.save({ ...state.workspace, title: '' }, 1), /제목/);
    assert.throws(() => s.save(createWorkspace(), 1), /ID/);
    assert.throws(() => s.restore(999, 1), /손상/);
    assert.deepEqual(s.load(), state);
    assert.equal(s.history().length, 1);
  });
});
test('저장 이력은 수업·문제 이름만 남기고 소스 원문은 돌려주지 않는다', t => {
  const { filename, state } = setup(t);
  const next = structuredClone(state.workspace);
  next.title = '수업 파일';
  next.lessons.push({ id: 'lesson1', title: '1교시', settings: {}, problems: [{
    id: 'problem1', title: '출력', description: '', type: 'console', points: 10, tests: [], settings: { language: 'java' },
    files: [{ id: 'file1', path: 'Main.java', content: 'SECRET_SOURCE', readOnly: false }]
  }] });
  updateWorkspace(filename, store => {
    store.save(next, state.revision, 'manual');
    const history = store.history();
    assert.equal(history[0].reason, 'manual');
    assert.equal(history[0].outline.title, '수업 파일');
    assert.deepEqual(history[0].outline.lessons, [{ title: '1교시', problems: ['출력'] }]);
    assert.equal(JSON.stringify(history).includes('SECRET_SOURCE'), false);
  });
});
test('요약 열이 없는 이전 저장본도 수업 이름을 보여 주고, 다음 저장 때 채운다', t => {
  const { filename, state } = setup(t);
  const db = new DatabaseSync(filename);
  db.exec('ALTER TABLE revisions DROP COLUMN outline');
  db.close();
  const read = new WorkspaceStore(filename);
  try { assert.equal(read.history()[0].outline.title, '처음'); }
  finally { read.close(); }
  updateWorkspace(filename, store => {
    assert.equal(store.history()[0].outline.title, '처음');
    const saved = store.save({ ...state.workspace, title: '이후' }, state.revision, 'manual');
    assert.equal(saved.revision, 2);
    assert.equal(store.history()[0].reason, 'manual');
    assert.equal(store.history()[0].outline.title, '이후');
  });
});
test('다른 DB와 미래 스키마는 변경하지 않고 거부', t => {
  const { filename } = setup(t);
  const db = new DatabaseSync(filename); db.exec('PRAGMA user_version = 99'); db.close();
  const before = fs.readFileSync(filename);
  assert.throws(() => openWorkspace(filename), /버전/);
  assert.throws(() => new WorkspaceStore(filename, { create: true }), /존재/);
  assert.deepEqual(fs.readFileSync(filename), before);
});
test('해시 불일치 저장본은 열기와 저장을 차단', t => {
  const { filename, state } = setup(t);
  const db = new DatabaseSync(filename); db.exec("UPDATE revisions SET document = '{}' WHERE revision = 1"); db.close();
  const before = fs.readFileSync(filename);
  assert.throws(() => openWorkspace(filename), /손상/);
  assert.throws(() => updateWorkspace(filename, s => s.save(state.workspace, 1)), /손상/);
  assert.deepEqual(fs.readFileSync(filename), before);
});
test('저장 트랜잭션 도중 프로세스 종료 후 마지막 완료 저장본 복구', t => {
  const { filename, state } = setup(t);
  const child = spawnSync(process.execPath, ['-e', `
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(process.argv[1]);
    db.exec("BEGIN IMMEDIATE; UPDATE revisions SET document = '{}' WHERE revision = 1;");
    process.exit(23);
  `, filename], { windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  assert.equal(child.status, 23, child.stderr?.toString());
  assert.deepEqual(openWorkspace(filename), state);
});
test('소스 파일은 워크스페이스 DB에 저장되고 별도 DB 백업은 원본 DB를 잃어도 복원 가능', t => {
  const { filename, state } = setup(t);
  const workspace = structuredClone(state.workspace);
  workspace.lessons.push({ id: 'l', title: '수업', settings: {}, problems: [{ id: 'p', title: '문제', description: '', type: 'console', points: 10,
    settings: {}, files: [{ id: 'f', path: '학교/Main.java', content: 'class Main {}', readOnly: false }] }] });
  const saved = updateWorkspace(filename, s => s.save(workspace, 1));
  assert.equal(openWorkspace(filename).workspace.lessons[0].problems[0].files[0].content, 'class Main {}');
  assert.equal(fs.existsSync(`${filename}.files`), false);
  const store = new WorkspaceStore(filename);
  const backup = store.backup(workspaceBackupDirectory(filename, path.join(path.dirname(filename), 'app-data')));
  store.close();
  fs.unlinkSync(filename);
  assert.deepEqual(openWorkspace(backup), saved);
});

test('AI 복원 지점은 자동 저장을 고정하고 각 변경 직전 상태를 유지한다', t => {
  const { filename, state } = setup(t);
  updateWorkspace(filename, store => {
    let saved = store.save({ ...state.workspace, title: '직접 수정' }, state.revision, 'autosave');
    const first = store.save(saved.workspace, saved.revision, 'ai-checkpoint');
    assert.equal(first.revision, saved.revision);
    assert.equal(store.history()[0].reason, 'ai-checkpoint');
    saved = store.save({ ...first.workspace, title: 'AI 추가' }, first.revision, 'ai-change');
    const second = store.save(saved.workspace, saved.revision, 'ai-checkpoint');
    saved = store.save({ ...second.workspace, title: 'AI 수정' }, second.revision, 'ai-change');
    saved = store.save({ ...saved.workspace, title: '이후 직접 수정' }, saved.revision, 'autosave');
    assert.notEqual(first.revision, second.revision);
    const restored = store.restore(second.revision, saved.revision);
    assert.equal(restored.workspace.title, 'AI 추가');
    const restoredFirst = store.restore(first.revision, restored.revision);
    assert.equal(restoredFirst.workspace.title, '직접 수정');
    assert.equal(store.restore(saved.revision, restoredFirst.revision).workspace.title, '이후 직접 수정');
  });
});

test('손상된 과거 리비전은 검증된 백업으로 공개하지 않는다', t => {
  const { filename, state } = setup(t);
  const dir = path.join(path.dirname(filename), 'backups');
  updateWorkspace(filename, s => s.save({ ...state.workspace, title: '새 작업' }, state.revision));
  const db = new DatabaseSync(filename);
  db.exec("UPDATE revisions SET document = '{}' WHERE revision = 1"); db.close();
  const store = new WorkspaceStore(filename);
  try { assert.throws(() => store.backup(dir), /손상/); } finally { store.close(); }
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal(openWorkspace(filename).workspace.title, '새 작업');
});

test('자동 저장 폭주 후에도 직접 저장 및 AI 복원 지점을 80개 한도에서 보존한다', t => {
  const { filename, state } = setup(t);
  updateWorkspace(filename, store => {
    let saved = store.save({ ...state.workspace, title: '수동 지점' }, state.revision, 'manual');
    const manual = saved.revision;
    saved = store.save({ ...saved.workspace, title: 'AI 이전' }, saved.revision, 'autosave');
    const checkpoint = store.save(saved.workspace, saved.revision, 'ai-checkpoint').revision;
    for (let i = 0; i < 100; i++) saved = store.save({ ...saved.workspace, title: '자동 ' + i }, saved.revision, 'autosave');
    const history = store.history();
    assert.equal(history.length, 80);
    assert.ok(history.some(entry => entry.revision === manual));
    assert.ok(history.some(entry => entry.revision === checkpoint));
    assert.equal(store.restore(checkpoint, saved.revision).workspace.title, 'AI 이전');
  });
});
test('변경 없는 직접 저장은 자동 저장본을 중요한 복원 지점으로 고정한다', t => {
  const { filename, state } = setup(t);
  updateWorkspace(filename, store => {
    const saved = store.save({ ...state.workspace, title: '자동' }, state.revision, 'autosave');
    assert.equal(store.save(saved.workspace, saved.revision, 'manual').revision, saved.revision);
    assert.equal(store.history()[0].reason, 'manual');
  });
});
test('자동 백업은 중복 사본을 재사용하고 수동 백업과 다른 워크스페이스를 정리하지 않는다', t => {
  const { filename, state } = setup(t);
  const dir = path.join(path.dirname(filename), 'backups');
  let store = new WorkspaceStore(filename);
  const manual = store.backup(dir), first = store.backup(dir, { automatic: true });
  const second = store.backup(dir, { automatic: true }); store.close();
  assert.equal(first, second, '동일한 검증된 전체 스냅샷은 재사용');
  const other = path.join(path.dirname(filename), 'other.classworkspace');
  store = new WorkspaceStore(other, { create: true });
  store.save(createWorkspace('다른 수업'), 0);
  const unrelated = store.backup(dir, { automatic: true }); store.close();
  let revision = state.revision;
  for (let i = 0; i < 20; i++) {
    revision = updateWorkspace(filename, s => s.save({ ...state.workspace, title: '변경 ' + i }, revision)).revision;
    const read = new WorkspaceStore(filename);
    try { read.backup(dir, { automatic: true }); } finally { read.close(); }
  }
  assert.ok(fs.existsSync(manual));
  assert.ok(fs.existsSync(unrelated));
  const names = fs.readdirSync(dir);
  assert.ok(names.filter(name => name.startsWith('auto-')).length <= 17);
  for (const name of names) {
    const read = new WorkspaceStore(path.join(dir, name));
    try { assert.equal(read.validateIntegrity(), true); } finally { read.close(); }
  }
});

test('버전 1/2/3/4 스키마를 읽기 전용으로 열고 원본 이력을 유지한 채 5로 갱신한다', t => {
  for (const version of [1, 2, 3, 4]) {
    const { filename, state } = setup(t);
    const db = new DatabaseSync(filename);
    if (version < 5) db.exec('DROP TABLE IF EXISTS cloud_link');
    if (version < 4) db.exec('ALTER TABLE revisions DROP COLUMN outline');
    if (version < 3) db.exec('DROP TABLE students; DROP TABLE submissions; DROP TABLE verifications; DROP TABLE approvals; DROP TABLE imports');
    if (version < 2) db.exec('DROP TABLE deployments');
    db.exec('PRAGMA user_version = ' + version); db.close();
    const before = fs.readFileSync(filename);
    assert.deepEqual(openWorkspace(filename), state);
    assert.deepEqual(fs.readFileSync(filename), before);
    updateWorkspace(filename, s => {
      assert.equal(s.db.prepare('PRAGMA user_version').get().user_version, 5);
      assert.deepEqual(s.load(), state);
      assert.equal(s.history()[0].outline.title, state.workspace.title);
      assert.ok(s.validateIntegrity());
    });
  }
});
test('이관 실패 시 스키마 변경과 이미 복사한 성적 기록을 전부 롤백한다', t => {
  const { filename, state } = setup(t);
  const db = new DatabaseSync(filename);
  db.exec('ALTER TABLE revisions DROP COLUMN outline; DROP TABLE students; DROP TABLE submissions; DROP TABLE verifications; DROP TABLE approvals; DROP TABLE imports; DROP TABLE deployments; PRAGMA user_version = 1');
  db.close();
  const { Gradebook } = require('../core/gradebook.cjs');
  const legacyPath = filename + '.grades.sqlite', legacy = new Gradebook(legacyPath);
  legacy.db.prepare('INSERT INTO students VALUES (?, ?, ?)').run('s', '{"id":"s"}', 'approved');
  legacy.db.prepare('INSERT INTO submissions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('bad', 's', 's', state.workspace.id, 'broken-json', '{}', '2026-01-01', 5, 'verified');
  legacy.close();
  const before = fs.readFileSync(legacyPath);
  const read = new WorkspaceStore(filename);
  try { assert.throws(() => read.backup(), /이관/); } finally { read.close(); }
  assert.throws(() => updateWorkspace(filename, () => {}));
  const after = new DatabaseSync(filename, { readOnly: true });
  try {
    assert.equal(after.prepare('PRAGMA user_version').get().user_version, 1);
    assert.equal(after.prepare("SELECT name FROM sqlite_master WHERE name = 'students'").get(), undefined);
    assert.equal(after.prepare("SELECT name FROM pragma_table_info('revisions') WHERE name = 'outline'").get(), undefined);
  } finally { after.close(); }
  assert.deepEqual(openWorkspace(filename), state);
  assert.deepEqual(fs.readFileSync(legacyPath), before);
});

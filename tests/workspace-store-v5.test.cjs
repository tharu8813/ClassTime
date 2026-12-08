'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { WorkspaceStore, openWorkspace, updateWorkspace } = require('../core/workspace-store.cjs');
const { createWorkspace } = require('../core/workspace.cjs');

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-ws-v5-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filename = path.join(dir, 'sample.classworkspace');
  const store = new WorkspaceStore(filename, { create: true });
  const state = store.save(createWorkspace('클라우드 테스트'), 0, 'create');
  store.close();
  return { dir, filename, state };
}

test('v4 워크스페이스를 읽기 전용으로 열면 파일 바이트가 변하지 않고, 쓰기 열기 시 v5 cloud_link로 마이그레이션된다', t => {
  const { filename, state } = setup(t);
  const db = new DatabaseSync(filename);
  db.exec('DROP TABLE IF EXISTS cloud_link; PRAGMA user_version = 4;');
  db.close();

  const before = fs.readFileSync(filename);
  const loaded = openWorkspace(filename);
  assert.deepEqual(loaded, state);
  assert.deepEqual(fs.readFileSync(filename), before, 'read-only open must not mutate v4 file');

  updateWorkspace(filename, store => {
    assert.equal(store.db.prepare('PRAGMA user_version').get().user_version, 5);
    assert.equal(store.hasTable('cloud_link'), true);
    assert.equal(store.getCloudLink(), null);
    assert.ok(store.validateIntegrity());
  });
});

test('cloud_link 저장·조회·해제 및 무결성 검증', t => {
  const { filename } = setup(t);
  const cloudWorkspaceId = crypto.randomUUID();
  const accountIdHash = crypto.createHash('sha256').update('user-1').digest('hex');
  const digest = crypto.createHash('sha256').update('doc').digest('hex');

  updateWorkspace(filename, store => {
    const saved = store.setCloudLink({
      cloudWorkspaceId,
      accountIdHash,
      lastSyncedRevision: 3,
      lastSyncedDigest: digest,
      lastSyncedAt: '2026-12-08T10:00:00.000Z',
      remoteEtag: '"3"',
      meta: { title: '클라우드 테스트' }
    });
    assert.equal(saved.cloudWorkspaceId, cloudWorkspaceId);
    assert.equal(saved.accountIdHash, accountIdHash);
    assert.equal(saved.lastSyncedRevision, 3);
    assert.equal(saved.remoteEtag, '"3"');
    assert.deepEqual(saved.meta, { title: '클라우드 테스트' });
    assert.ok(store.validateIntegrity());

    assert.throws(() => store.setCloudLink({ cloudWorkspaceId: 'not-a-uuid', accountIdHash, lastSyncedRevision: 1, lastSyncedDigest: digest, lastSyncedAt: '2026-12-08T10:00:00.000Z' }), /ID/);
    assert.throws(() => store.setCloudLink({ cloudWorkspaceId, accountIdHash: 'short', lastSyncedRevision: 1, lastSyncedDigest: digest, lastSyncedAt: '2026-12-08T10:00:00.000Z' }), /해시/);

    assert.equal(store.clearCloudLink(), true);
    assert.equal(store.getCloudLink(), null);
    assert.equal(store.clearCloudLink(), false);
  });
});

test('손상된 cloud_link 행은 무결성 검사에서 거부된다', t => {
  const { filename } = setup(t);
  const db = new DatabaseSync(filename);
  db.prepare(`INSERT INTO cloud_link(singleton, cloud_workspace_id, account_id_hash, last_synced_revision, last_synced_digest, last_synced_at, meta)
    VALUES (1, 'bad', 'bad', 1, 'bad', '2026-12-08T00:00:00Z', '{}')`).run();
  db.close();

  const store = new WorkspaceStore(filename, { readOnly: true });
  try {
    assert.throws(() => store.validateIntegrity(), /클라우드 연결 정보/);
  } finally { store.close(); }
});

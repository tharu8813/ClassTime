'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { WorkspaceStore } = require('../core/workspace-store.cjs');
const { createWorkspace } = require('../core/workspace.cjs');
const { registerWorkspaceHandlers } = require('../electron/workspace-ipc.cjs');
const classtimeFile = require('../core/classtime-file.cjs');

// A stand-in for Electron safeStorage: reversible, and it reports itself unavailable when asked to.
function fakeKeyring(available = true) {
  return { available: () => available,
    encrypt: buffer => Buffer.from(`protected:${buffer.toString('base64')}`),
    decrypt: buffer => Buffer.from(buffer.toString('utf8').replace(/^protected:/, ''), 'base64') };
}
function makeWorkspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-recovery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filename = path.join(dir, 'teacher.classworkspace');
  const store = new WorkspaceStore(filename, { create: true });
  store.save(createWorkspace(), 0); store.close();
  return filename;
}
function storedSecret(filename) {
  const db = new DatabaseSync(filename, { readOnly: true });
  try { return JSON.parse(db.prepare("SELECT document FROM secrets WHERE name = 'recovery'").get().document); }
  finally { db.close(); }
}

test('복구 개인 키는 보호 저장소에 암호화해 두고, 같은 저장소로만 다시 읽음', t => {
  const filename = makeWorkspace(t), keyring = fakeKeyring();
  const store = new WorkspaceStore(filename, { keyring, readOnly: false });
  const pair = store.recoveryKey(); store.close();
  const stored = storedSecret(filename);
  assert.equal(stored.protected, true);
  assert.equal(stored.publicKey, pair.publicKey);
  assert.notEqual(stored.privateKey, pair.privateKey, 'DB에는 평문 개인 키가 남지 않음');
  const reopened = new WorkspaceStore(filename, { keyring });
  try { assert.equal(reopened.existingRecoveryKey().privateKey, pair.privateKey); } finally { reopened.close(); }
});

test('복구 키를 만든 보호 저장소가 없으면 복호화하지 않고 알림', t => {
  const filename = makeWorkspace(t);
  const store = new WorkspaceStore(filename, { keyring: fakeKeyring(), readOnly: false });
  store.recoveryKey(); store.close();
  const stranger = new WorkspaceStore(filename);
  try { assert.throws(() => stranger.existingRecoveryKey(), /보호 저장소/); } finally { stranger.close(); }
  const unavailable = new WorkspaceStore(filename, { keyring: fakeKeyring(false) });
  try { assert.throws(() => unavailable.existingRecoveryKey(), /보호 저장소/); } finally { unavailable.close(); }
});

test('다른 Windows 계정의 보호 저장소로는 복구 키를 풀지 않음', t => {
  const filename = makeWorkspace(t);
  const created = new WorkspaceStore(filename, { keyring: fakeKeyring(), readOnly: false });
  created.recoveryKey(); created.close();
  const wrong = { available: () => true, encrypt: fakeKeyring().encrypt, decrypt: () => { throw new Error('DPAPI failure'); } };
  const store = new WorkspaceStore(filename, { keyring: wrong });
  try { assert.throws(() => store.existingRecoveryKey(), /보호 저장소/); } finally { store.close(); }
});

test('복구 개인 키를 읽을 수 없는 PC에서도 공개 키로 배포 정보는 읽음', t => {
  const filename = makeWorkspace(t);
  const created = new WorkspaceStore(filename, { keyring: fakeKeyring(), readOnly: false });
  const pair = created.recoveryKey(); created.close();
  const moved = new WorkspaceStore(filename); // another PC, or a different Windows account
  try {
    assert.equal(moved.recoveryPublicKey().publicKey, pair.publicKey);
    assert.equal(moved.recoveryPublicKey().protected, true);
    assert.throws(() => moved.recoveryKey(), /보호 저장소/);
  } finally { moved.close(); }
});

test('이전 평문 복구 키는 다음에 열 때 보호 저장소로 옮김', t => {
  const filename = makeWorkspace(t);
  const legacy = new WorkspaceStore(filename, { readOnly: false });
  const pair = legacy.recoveryKey(); legacy.close();
  // An older build wrote the pair with no protection marker at all.
  const raw = new DatabaseSync(filename, { readOnly: false });
  const stored = JSON.parse(raw.prepare("SELECT document FROM secrets WHERE name = 'recovery'").get().document);
  delete stored.protected;
  raw.prepare("UPDATE secrets SET document = ? WHERE name = 'recovery'").run(JSON.stringify(stored));
  raw.close();
  assert.equal(storedSecret(filename).protected, undefined, '이전 저장본은 평문');
  const keyring = fakeKeyring();
  const opened = new WorkspaceStore(filename, { keyring, readOnly: false });
  try {
    assert.equal(opened.protectRecoveryKey(), true);
    assert.equal(storedSecret(filename).protected, true);
    assert.equal(opened.existingRecoveryKey().privateKey, pair.privateKey);
  } finally { opened.close(); }
});

test('교사 배포는 복구 공개 키를 넣고 개인 키는 보호 저장소에만 둠', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-recovery-publish-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filename = path.join(dir, 'teacher.classworkspace'), target = path.join(dir, 'lesson.classtime');
  let selected = filename;
  const handlers = new Map();
  registerWorkspaceHandlers({ handle: (name, handler) => handlers.set(name, handler) }, {
    showSaveDialog: async () => ({ canceled: false, filePath: selected })
  }, () => ({}), dir, undefined, null, null, null, fakeKeyring());
  const created = await handlers.get('workspace:create')();
  created.workspace.lessons = [{ id: 'lesson', title: '수업', settings: {}, problems: [{
    id: 'problem', title: '출력', description: '', type: 'console', points: 10, settings: {},
    files: [{ id: 'source', path: 'Main.java', content: 'class Main {}', readOnly: false }],
    tests: [{ id: 'test', type: 'console', input: '', expectedOutput: '', weight: 1, required: true }]
  }] }];
  handlers.get('workspace:save')(null, created);
  selected = target;
  await handlers.get('workspace:publish')();
  const published = classtimeFile.parse(fs.readFileSync(target)), stored = storedSecret(filename);
  const backups = require('../core/workspace-files.cjs').workspaceBackupDirectory(filename, dir);
  const candidates = fs.readdirSync(backups).filter(name => name.startsWith('auto-'));
  let found = false;
  for (const name of candidates) {
    const copy = new WorkspaceStore(path.join(backups, name), { keyring: fakeKeyring() });
    try {
      if (copy.existingRecoveryKey()?.publicKey === published.header.recoveryKey && copy.db.prepare('SELECT count(*) AS n FROM deployments').get().n > 0) found = true;
    } finally { copy.close(); }
  }
  assert.equal(found, true);

  assert.equal(published.header.recoveryKey, stored.publicKey, '배포 파일에는 공개 키만 들어감');
  assert.equal(stored.protected, true);
  assert.notEqual(stored.privateKey, stored.publicKey);
});

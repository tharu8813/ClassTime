'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createApiClient } = require('../electron/cloud/api-client.cjs');
const { createPublishClient } = require('../electron/cloud/publish/client.cjs');
const { validateWorkspaceForPublish } = require('../electron/cloud/publish/validate.cjs');
const { createWorkspace, normalizeWorkspace } = require('../core/workspace.cjs');
const { startFakePublishCloud, TEACHER_USER } = require('./helpers/cloud-publish-fake-server.cjs');

test('createPublishClient 12개 엔드포인트, Idempotency-Key/If-Match 헤더 및 PII 비노출', async t => {
  const fake = await startFakePublishCloud();
  t.after(() => fake.close());

  const tokens = fake.issue(TEACHER_USER);
  const api = createApiClient({
    baseUrl: fake.base,
    fetch: globalThis.fetch,
    auth: {
      getAccessToken: async () => tokens.access_token,
      handleUnauthorized: async () => null
    }
  });
  const client = createPublishClient({ api });
  const ws = fake.createWorkspaceRecord();
  const enrollmentId = crypto.randomUUID();
  const problemId = crypto.randomUUID();
  ws.enrollments.push({
    id: enrollmentId,
    workspaceId: ws.id,
    userId: 'secret-user-id-must-not-leak',
    email: 'student@secret.test',
    displayName: '홍길동',
    status: 'pending',
    requestedAt: new Date().toISOString()
  });

  const snap = await client.createSnapshot({ workspaceId: ws.id, ifMatch: String(ws.draftRevision) });
  assert.equal(snap.snapshot.versionNumber, 1);

  const snaps = await client.listSnapshots({ workspaceId: ws.id });
  assert.equal(snaps.items.length, 1);

  const pub = await client.publishWorkspace({ workspaceId: ws.id, snapshotId: snap.snapshot.id });
  assert.equal(pub.publication.isLive, true);
  assert.ok(pub.etag);

  const patched = await client.patchPublication({
    workspaceId: ws.id,
    approvalRequired: true,
    joinEnabled: true,
    ifMatch: pub.etag
  });
  assert.equal(patched.publication.approvalRequired, true);

  const code = await client.issueJoinCode({ workspaceId: ws.id, revokeExisting: true });
  assert.match(code.joinCode.code, /^\d{6}$/);

  const statusAfterCode = await client.getPublication({ workspaceId: ws.id });
  assert.equal(statusAfterCode.publication.activeJoinCode.hasActiveCode, true);
  assert.equal('code' in statusAfterCode.publication.activeJoinCode, false);

  const list = await client.listEnrollments({ workspaceId: ws.id, status: 'pending' });
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].displayName, '홍길동');
  assert.equal('userId' in list.items[0], false);
  assert.equal('email' in list.items[0], false);

  const approved = await client.updateEnrollment({ workspaceId: ws.id, enrollmentId, status: 'active' });
  assert.equal(approved.enrollment.status, 'active');

  const vis = await client.setProblemVisibility({ workspaceId: ws.id, enrollmentId, problemId, visible: false });
  assert.equal(vis.visibility.visible, false);

  const due = await client.setProblemDeadline({ workspaceId: ws.id, problemId, dueAt: '2026-12-31T12:00:00Z' });
  assert.equal(due.deadline.dueAt, '2026-12-31T12:00:00.000Z');

  const revoked = await client.revokeJoinCode({ workspaceId: ws.id, joinCodeId: code.joinCode.id });
  assert.equal(revoked.revoked, true);

  const unpub = await client.unpublishWorkspace({ workspaceId: ws.id });
  assert.equal(unpub.publication.isLive, false);

  const snapPost = fake.state.calls.find(c => c.method === 'POST' && c.path.endsWith('/snapshots'));
  assert.ok(snapPost.headers['idempotency-key']);
  const patchCall = fake.state.calls.find(c => c.method === 'PATCH' && c.path.endsWith('/publication'));
  assert.equal(patchCall.headers['if-match'], pub.etag);
});

test('createPublishClient 플랜 제한 오류 코드 및 issue 파싱', async t => {
  const fake = await startFakePublishCloud();
  t.after(() => fake.close());
  const tokens = fake.issue(TEACHER_USER);
  const api = createApiClient({
    baseUrl: fake.base,
    fetch: globalThis.fetch,
    auth: { getAccessToken: async () => tokens.access_token, handleUnauthorized: async () => null }
  });
  const client = createPublishClient({ api });
  const ws = fake.createWorkspaceRecord();

  fake.state.faults.nextError = { status: 422, code: 'limit_exceeded', issue: 'published_workspace_limit' };
  await assert.rejects(
    () => client.publishWorkspace({ workspaceId: ws.id }),
    err => err.code === 'limit_exceeded' && err.details?.[0]?.issue === 'published_workspace_limit'
  );
});

test('validateWorkspaceForPublish 빈 워크스페이스, 평가 모드 충돌 및 비공개 테스트 수 검사', () => {
  const empty = validateWorkspaceForPublish({ title: '빈 수업', lessons: [] });
  assert.equal(empty.valid, false);
  assert.ok(empty.issues.some(i => i.level === 'error'));

  const ws = normalizeWorkspace({
    ...createWorkspace('테스트'),
    lessons: [{
      id: crypto.randomUUID(),
      title: '1교시',
      problems: [{
        id: crypto.randomUUID(),
        title: '문제 1',
        type: 'console',
        points: 100,
        description: '',
        files: [{ id: crypto.randomUUID(), path: 'Main.java', content: 'class Main {}', readOnly: false }],
        tests: [{ id: 't1', type: 'console', officialOnly: true, weight: 1, required: true, input: '', expectedOutput: '' }]
      }]
    }]
  });
  const p = ws.lessons[0].problems[0];
  p.assessmentMode = 'assessment';
  p.deferredGrading = true;
  const invalid = validateWorkspaceForPublish(ws);
  assert.equal(invalid.valid, false);
  assert.equal(invalid.summary.hiddenTestsCount, 1);
  assert.ok(invalid.issues.some(i => i.level === 'error' && i.message.includes('추후 채점')));

  p.deferredGrading = false;
  p.description = '문제 설명';
  const valid = validateWorkspaceForPublish(ws);
  assert.equal(valid.valid, true);
  assert.equal(valid.summary.lessonsCount, 1);
  assert.equal(valid.summary.problemsCount, 1);
  assert.equal(valid.summary.hiddenTestsCount, 1);
});

test('publication uses the exact post-sync revision and rejects an unknown revision', async () => {
  const { createCloudPublishService } = require('../electron/cloud/publish/service.cjs');
  const workspaceId = crypto.randomUUID();
  const snapshotId = crypto.randomUUID();
  const calls = [];
  let syncedRevision = 8;
  let remoteRevision = 9;
  const api = { request: async (method, url, opts) => {
    calls.push({ method, url, opts });
    if (method === 'GET') return { data: { workspaceId, currentDraftRevision: remoteRevision, publishedDraftRevision: null } };
    if (url.endsWith('/snapshots')) return { data: { id: snapshotId, workspaceId, sourceDraftRevision: Number(opts.ifMatch) } };
    if (url.endsWith('/publication:publish')) return { data: { workspaceId, snapshotId, currentDraftRevision: 8, publishedDraftRevision: 8, isLive: true } };
    throw new Error('Unexpected request');
  } };
  const auth = { getAccountId: () => 'synthetic-account' };
  const linked = createCloudPublishService({
    api, auth,
    workspaceApi: { hasOpenWorkspace: () => true, getFilename: () => 'synthetic.classworkspace' },
    syncEngine: {
      getStatus: () => ({ linked: true, cloudWorkspaceId: workspaceId, lastSyncedRevision: 7, hasLocalChanges: true }),
      syncWorkspace: async () => ({ status: 'synced', draftRevision: syncedRevision })
    }
  });
  await linked.publish({ cloudWorkspaceId: workspaceId });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].opts.ifMatch, '8');
  assert.equal(calls[1].opts.body.snapshotId, snapshotId);

  calls.length = 0;
  syncedRevision = null;
  await assert.rejects(linked.publish({ cloudWorkspaceId: workspaceId }), { code: 'precondition_failed' });
  assert.equal(calls.length, 0);

  const remote = createCloudPublishService({ api, auth });
  await remote.publish({ cloudWorkspaceId: workspaceId });
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[1].opts.ifMatch, '9');

  calls.length = 0;
  remoteRevision = null;
  await assert.rejects(remote.publish({ cloudWorkspaceId: workspaceId }), { code: 'precondition_failed' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'GET');
  const status = await remote.getStatus({ cloudWorkspaceId: workspaceId });
  assert.equal(status.publication.currentDraftRevision, null);
  assert.equal(status.publication.publishedDraftRevision, null);
});

test('selected publication requires matching sealed lesson IDs and revision before changing the pointer', async () => {
  const { createCloudPublishService } = require('../electron/cloud/publish/service.cjs');
  const workspaceId = crypto.randomUUID();
  const snapshotId = crypto.randomUUID();
  const first = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const second = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const calls = [];
  const base = { id: snapshotId, sourceDraftRevision: 8 };
  let response = { ...base, lessonIds: [second, first.toUpperCase()] };
  const api = { request: async (method, url, opts) => {
    calls.push({ method, url, opts });
    if (url.endsWith('/snapshots')) return { data: response };
    if (url.endsWith('/publication:publish')) return { data: { workspaceId, snapshotId, currentDraftRevision: 8, publishedDraftRevision: 8, isLive: true } };
    throw new Error('Unexpected request');
  } };
  let syncs = 0;
  const service = createCloudPublishService({
    api, auth: { getAccountId: () => 'synthetic-account' },
    workspaceApi: { hasOpenWorkspace: () => true, getFilename: () => 'synthetic.classworkspace' },
    syncEngine: {
      getStatus: () => ({ linked: true, cloudWorkspaceId: workspaceId, lastSyncedRevision: 7, hasLocalChanges: true }),
      syncWorkspace: async () => { syncs++; return { status: 'synced', draftRevision: 8 }; }
    }
  });
  const selection = { cloudWorkspaceId: workspaceId, lessonIds: [second, first.toUpperCase()], expectedSettingsRevision: 4 };
  const success = await service.publish(selection);
  assert.deepEqual(calls[0].opts.body, { lessonIds: [first, second] });
  assert.equal(calls[0].opts.ifMatch, '8');
  assert.equal(calls[1].opts.body.snapshotId, snapshotId);
  assert.equal(calls[1].opts.body.expectedSettingsRevision, 4);
  assert.deepEqual(success.snapshot.lessonIds, [first, second]);
  assert.equal(syncs, 1);

  for (const [value, code] of [
    [base, 'client_upgrade_required'],
    [{ ...base, lessonIds: null }, 'invalid_response'],
    [{ ...base, lessonIds: [first] }, 'invalid_response'],
    [{ ...base, lessonIds: [first, second, crypto.randomUUID()] }, 'invalid_response'],
    [{ ...base, lessonIds: [first, first.toUpperCase()] }, 'invalid_response'],
    [{ ...base, lessonIds: [first, second], sourceDraftRevision: 7 }, 'invalid_response'],
    [{ ...base, lessonIds: [first, second], id: null }, 'invalid_response'],
    [{ ...base, lessonIds: [first, second], workspaceId: crypto.randomUUID() }, 'invalid_response'],
    [{ ...base, lessonIds: [first, second], workspaceId: 42 }, 'invalid_response']
  ]) {
    calls.length = 0;
    response = value;
    await assert.rejects(service.publish(selection), { code });
    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.endsWith('/snapshots'));
  }

  calls.length = 0;
  const before = syncs;
  for (const invalid of [
    { lessonIds: [] }, { lessonIds: null }, { lessonIds: 'local-id' },
    { lessonIds: ['local-id'] }, { lessonIds: [first, first.toUpperCase()] },
    { lessonIds: Array(1) }, { lessonIds: Array.from({ length: 501 }, () => crypto.randomUUID()) },
    { createSnapshot: false }, { createSnapshot: null }, { snapshotId },
    { expectedSettingsRevision: null }, { expectedSettingsRevision: 0 }, { expectedSettingsRevision: 1.5 }, { expectedSettingsRevision: '4' }
  ]) {
    await assert.rejects(service.publish({ ...selection, ...invalid }), { code: 'invalid_request' });
  }
  assert.equal(calls.length, 0);
  assert.equal(syncs, before);
  await assert.rejects(service.publish({ ...selection, expectedSettingsRevision: undefined }), { code: 'precondition_failed' });
  assert.equal(calls.length, 0);
  assert.equal(syncs, before);

  // Old callers continue sending an empty body; acknowledgement is not required.
  response = base;
  await service.publish({ cloudWorkspaceId: workspaceId });
  assert.deepEqual(calls[0].opts.body, {});
  assert.ok(calls[1].url.endsWith('/publication:publish'));
});

test('restores only verified published lessons against the clean linked draft, preserving missing IDs', async () => {
  const { createCloudPublishService } = require('../electron/cloud/publish/service.cjs');
  const workspaceId = crypto.randomUUID(), snapshotId = crypto.randomUUID();
  const first = crypto.randomUUID(), missing = crypto.randomUUID();
  const calls = [];
  let accountId = 'synthetic-account', filename = 'synthetic.classworkspace';
  let link = { linked: true, cloudWorkspaceId: workspaceId, lastSyncedRevision: 7, localRevision: 3, hasLocalChanges: false };
  const base = { workspaceId, snapshotId, sourceDraftRevision: 3, settingsRevision: 4, lessonIds: [first, missing] };
  let selected = { ...base, privateMaterials: ['must-not-leak'] };
  let publication = { workspaceId, snapshotId, currentDraftRevision: 7, publishedDraftRevision: 3, settingsRevision: 4 };
  let draftRevision = 7, afterRead = () => {};
  const api = { request: async (method, url) => {
    calls.push({ method, url });
    if (url.endsWith('/publication/lessons')) return { data: selected };
    if (url.endsWith('/draft')) return { data: { workspace: { id: workspaceId, draftRevision }, lessons: [{ id: first, legacyId: 'lesson_1' }] } };
    if (url.endsWith('/publication')) { afterRead(); return { data: publication }; }
    throw new Error('Unexpected request');
  } };
  const service = createCloudPublishService({ api, auth: { getAccountId: () => accountId },
    workspaceApi: { hasOpenWorkspace: () => true, getFilename: () => filename },
    syncEngine: { getStatus: () => link } });
  const restore = () => service.getLessonSelection({ cloudWorkspaceId: workspaceId });
  const result = await restore();
  assert.deepEqual(result.selection, { ...base, draftRevision: 7, localRevision: 3, localIds: ['lesson_1'], missingCloudIds: [missing], complete: false });
  assert.equal(calls.length, 3);
  assert.ok(calls.every(c => c.method === 'GET'));
  for (const invalid of [
    { ...base, workspaceId: crypto.randomUUID() }, { ...base, snapshotId: null }, { ...base, settingsRevision: '4' },
    { ...base, lessonIds: [] }, { ...base, lessonIds: [first, first.toUpperCase()] }, { ...base, sourceDraftRevision: null },
    { ...base, lessonIds: ['local_1'] }, { ...base, lessonIds: Array(1) }
  ]) {
    selected = invalid;
    await assert.rejects(restore(), { code: 'invalid_response' });
  }
  selected = base;
  publication = { ...publication, settingsRevision: 5 };
  await assert.rejects(restore(), { code: 'revision_conflict' });
  publication = { ...publication, settingsRevision: 4 };
  draftRevision = 8;
  await assert.rejects(restore(), { code: 'revision_conflict' });
  draftRevision = 7;
  afterRead = () => { filename = 'other.classworkspace'; };
  await assert.rejects(restore(), { code: 'conflict_unresolved' });
  afterRead = () => { accountId = 'other-account'; };
  filename = 'synthetic.classworkspace';
  await assert.rejects(restore(), { code: 'conflict_unresolved' });
  afterRead = () => {};
  const before = calls.length;
  for (const [change, code] of [
    [{ hasLocalChanges: true }, 'precondition_failed'], [{ accountMismatch: true }, 'account_mismatch'],
    [{ hasConflict: true }, 'conflict_unresolved'], [{ linked: false }, 'workspace_not_linked']
  ]) {
    const saved = link; link = { ...link, ...change };
    await assert.rejects(restore(), { code });
    link = saved;
  }
  assert.equal(calls.length, before);
  selected = { workspaceId, snapshotId: null, sourceDraftRevision: null, settingsRevision: 4, lessonIds: [] };
  publication = { ...publication, snapshotId: null, publishedDraftRevision: null };
  assert.deepEqual((await restore()).selection.localIds, []);
  assert.equal((await restore()).selection.complete, true);
});

test('local selected publish keeps observed revisions and rejects stale or incomplete selections', async t => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { WorkspaceStore } = require('../core/workspace-store.cjs');
  const { createCloudPublishService } = require('../electron/cloud/publish/service.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-local-selected-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filename = path.join(dir, 'selection.classworkspace');
  const workspaceId = crypto.randomUUID(), snapshotId = crypto.randomUUID(), next = crypto.randomUUID();
  const first = crypto.randomUUID(), second = crypto.randomUUID(), removed = crypto.randomUUID();
  const ws = normalizeWorkspace({
    ...createWorkspace('선택 게시'),
    lessons: [{ id: 'lesson_1', title: '게시 가능한 수업', problems: [{
      id: 'problem_1', title: '문제', type: 'console', points: 100, description: '설명',
      files: [{ id: 'file_1', path: 'Main.java', content: 'class Main {}', readOnly: false }],
      tests: [{ id: 't1', type: 'console', weight: 1, required: true, input: '', expectedOutput: '' }]
    }] }, { id: 'lesson_2', title: '아직 준비되지 않은 수업', problems: [] }]
  });
  const store = new WorkspaceStore(filename, { create: true });
  store.save(ws, 0, 'init');
  store.close();
  assert.equal(validateWorkspaceForPublish(ws, { lessonIds: ['lesson_1'] }).valid, true);
  assert.equal(validateWorkspaceForPublish(ws, { lessonIds: ['lesson_2'] }).valid, false);
  assert.equal(validateWorkspaceForPublish(ws, { lessonIds: ['absent'] }).valid, false);
  const calls = [];
  let link = { linked: true, cloudWorkspaceId: workspaceId, lastSyncedRevision: 7, localRevision: 1, hasLocalChanges: false };
  let selected = { workspaceId, snapshotId, sourceDraftRevision: 3, settingsRevision: 4, lessonIds: [first] };
  let pub = { workspaceId, snapshotId, currentDraftRevision: 7, publishedDraftRevision: 3, settingsRevision: 4, status: 'published' };
  let afterSeal = () => {}, failPublish = false;
  const api = { request: async (method, url, opts) => {
    calls.push({ method, url, opts });
    if (url.endsWith('/publication/lessons')) return { data: selected };
    if (url.endsWith('/draft')) return { data: { workspace: { id: workspaceId, draftRevision: 7 }, lessons: [
      { id: first, legacyId: 'lesson_1' }, { id: second, legacyId: 'lesson_2' }
    ] } };
    if (url.endsWith('/publication')) return { data: pub };
    if (url.endsWith('/snapshots')) {
      afterSeal();
      return { data: { id: next, sourceDraftRevision: 7, lessonIds: [first] } };
    }
    if (url.endsWith('/publication:publish')) {
      if (failPublish) throw new (require('../electron/cloud/errors.cjs').CloudError)('revision_conflict');
      return { data: { ...pub, snapshotId: next, settingsRevision: 5, publishedDraftRevision: 7 } };
    }
    throw new Error('unexpected request');
  } };
  const service = createCloudPublishService({ api, auth: { getAccountId: () => 'synthetic' },
    workspaceApi: { hasOpenWorkspace: () => true, getFilename: () => filename },
    syncEngine: { getStatus: () => link, syncWorkspace: async () => { throw Error('unexpected implicit sync'); } } });
  const args = { cloudWorkspaceId: workspaceId, localLessonIds: ['lesson_1'],
    expectedDraftRevision: 7, expectedLocalRevision: 1, expectedSettingsRevision: 4 };
  const write = change => service.publishLocalSelection({ ...args, ...change });
  const posts = () => calls.filter(c => c.method === 'POST');
  const success = await write();
  assert.equal(success.publication.snapshotId, next);
  assert.equal(posts().length, 2);
  assert.deepEqual(posts()[0].opts.body, { lessonIds: [first] });
  assert.equal(posts()[0].opts.ifMatch, '7');
  assert.equal(posts()[1].opts.body.expectedSettingsRevision, 4);
  calls.length = 0;
  for (const [change, code] of [
    [{ expectedSettingsRevision: 3 }, 'revision_conflict'],
    [{ expectedDraftRevision: 6 }, 'revision_conflict'],
    [{ expectedLocalRevision: 2 }, 'revision_conflict'],
    [{ expectedSettingsRevision: undefined }, 'precondition_failed'],
    [{ localLessonIds: [] }, 'invalid_request'],
    [{ localLessonIds: [first] }, 'invalid_request'],
    [{ localLessonIds: ['lesson_2'] }, 'invalid_request']
  ]) await assert.rejects(write(change), { code });
  assert.equal(posts().length, 0);
  selected = { ...selected, lessonIds: [first, removed] };
  await assert.rejects(write(), { code: 'state_conflict' });
  selected = { ...selected, lessonIds: [first] };
  pub = { ...pub, status: 'scheduled' };
  await assert.rejects(write(), { code: 'state_conflict' });
  pub = { ...pub, status: 'published' };
  link = { ...link, hasLocalChanges: true };
  await assert.rejects(write(), { code: 'precondition_failed' });
  assert.equal(posts().length, 0);
  link = { ...link, hasLocalChanges: false };
  afterSeal = () => { link = { ...link, localRevision: 2 }; };
  await assert.rejects(write(), { code: 'revision_conflict' });
  assert.equal(posts().length, 1);
  link = { ...link, localRevision: 1 };
  afterSeal = () => {};
  calls.length = 0;
  failPublish = true;
  await assert.rejects(write(), { code: 'revision_conflict' });
  assert.equal(posts().length, 2);
});

'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { guardTeacherIpc } = require('../electron/ipc-security.cjs');
const { createCloudServices, registerCloudHandlers } = require('../electron/cloud/ipc.cjs');
const { registerCloudPublishHandlers, PUBLISH_CLOUD_CHANNELS } = require('../electron/cloud/publish/ipc.cjs');
const { WorkspaceStore } = require('../core/workspace-store.cjs');
const { createWorkspace, normalizeWorkspace } = require('../core/workspace.cjs');
const { startFakePublishCloud, TEACHER_USER, PUBLISHABLE_KEY } = require('./helpers/cloud-publish-fake-server.cjs');
const { fakeSafeStorage } = require('./helpers/cloud-fake-server.cjs');

async function harness(t, { role = 'teacher', fakeServer = null, syncStatus = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-cloud-pub-ipc-'));
  const fake = fakeServer || await startFakePublishCloud();
  const env = {
    CLASSTIME_API_URL: fake.base,
    CLASSTIME_SUPABASE_URL: fake.base,
    CLASSTIME_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY
  };

  const handlers = new Map();
  const events = [];
  const logs = [];
  const ipc = { handle: (name, handler) => handlers.set(name, handler) };
  const contents = page => ({ mainFrame: { url: `classtime://app/src/${page}.html` } });
  const main = contents(role), preview = contents('student'), tutor = contents('student');
  const pages = new WeakMap([[main, role], [preview, 'preview']]);
  const guarded = guardTeacherIpc(ipc, role, new WeakSet(role === 'teacher' ? [main] : []), pages);

  const services = createCloudServices({
    role, version: '2.0.1', packaged: false, userData: dir, safeStorage: fakeSafeStorage(),
    fetch: globalThis.fetch, isOnline: () => true, env, log: line => logs.push(line)
  });
  registerCloudHandlers(guarded, { services, shell: { openExternal: async () => {} } });

  let openFile = null;
  const workspaceApi = {
    hasOpenWorkspace: () => Boolean(openFile),
    getFilename: () => { if (!openFile) throw new Error('워크스페이스를 먼저 열어 주세요.'); return openFile; }
  };
  const syncEngine = syncStatus ? {
    getStatus: () => syncStatus,
    syncWorkspace: async () => ({ status: 'synced' })
  } : null;

  t.after(async () => {
    if (!fakeServer) await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  registerCloudPublishHandlers(guarded, {
    api: services.api,
    auth: services.auth,
    syncEngine,
    workspaceApi,
    log: line => logs.push(line),
    onEvent: ev => events.push(ev)
  });

  const invoke = (name, payload, sender = main) => handlers.get(name)({ sender, senderFrame: sender.mainFrame }, payload);
  return { dir, fake, handlers, invoke, main, preview, tutor, services, events, logs, setOpenFile: f => { openFile = f; } };
}

test('cloud:publish-* IPC는 교사 메인 창에서만 허용되고 학생·미리보기·튜터 창에서는 거부된다', async t => {
  const teacher = await harness(t, { role: 'teacher' });
  for (const ch of PUBLISH_CLOUD_CHANNELS) {
    assert.ok(teacher.handlers.has(ch), `missing handler for ${ch}`);
    await assert.rejects(async () => teacher.invoke(ch, {}, teacher.preview), /미리보기/);
    await assert.rejects(async () => teacher.invoke(ch, {}, teacher.tutor), /승인된 최상위/);
  }

  const student = await harness(t, { role: 'student', fakeServer: teacher.fake });
  for (const ch of PUBLISH_CLOUD_CHANNELS) {
    await assert.rejects(async () => student.invoke(ch, {}, student.main), /교사 프로그램/);
  }
});

test('preload.cjs에 12개 cloud:publish-* 채널과 onCloudPublishEvent가 노출된다', () => {
  const preloadText = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.cjs'), 'utf8');
  for (const ch of PUBLISH_CLOUD_CHANNELS) {
    assert.ok(preloadText.includes(`'${ch}'`), `preload allow Set missing ${ch}`);
  }
  assert.ok(preloadText.includes('onCloudPublishEvent('), 'preload missing onCloudPublishEvent');
  assert.ok(preloadText.includes("'cloud:publish-event'"), 'preload missing cloud:publish-event listener');
});

test('온라인 게시 전체 흐름, 미게시 변경 감지, 플랜 제한 issue 전달 및 토큰·PII 비노출', async t => {
  const wsId = crypto.randomUUID();
  const h = await harness(t, {
    role: 'teacher',
    syncStatus: { linked: true, cloudWorkspaceId: wsId, lastSyncedRevision: 2, hasLocalChanges: false, hasConflict: false }
  });
  const signIn = await h.invoke('cloud:auth-sign-in', { email: TEACHER_USER.email, password: TEACHER_USER.password });
  assert.equal(signIn.ok, true);

  const wsFile = path.join(h.dir, 'lesson.classworkspace');
  const wsData = normalizeWorkspace({
    ...createWorkspace('게시 테스트'),
    lessons: [{
      id: crypto.randomUUID(),
      title: '1교시',
      problems: [{
        id: crypto.randomUUID(),
        title: '문제 1',
        type: 'console',
        points: 100,
        description: '설명',
        files: [{ id: crypto.randomUUID(), path: 'Main.java', content: 'class Main {}', readOnly: false }],
        tests: [{ id: 't1', type: 'console', officialOnly: false, weight: 1, required: true, input: '', expectedOutput: '' }]
      }]
    }]
  });
  const store = new WorkspaceStore(wsFile, { create: true });
  store.save(wsData, 0, 'init');
  store.close();
  h.setOpenFile(wsFile);

  const wsRecord = h.fake.createWorkspaceRecord({ id: wsId, draftRevision: 2 });
  const enrId = crypto.randomUUID();
  wsRecord.enrollments.push({
    id: enrId,
    workspaceId: wsId,
    userId: 'private-student-uuid',
    email: 'hidden@student.test',
    displayName: '김학생',
    status: 'pending',
    requestedAt: new Date().toISOString()
  });

  const valRes = await h.invoke('cloud:publish-validate', { cloudWorkspaceId: wsId });
  assert.equal(valRes.ok, true);
  assert.equal(valRes.valid, true);

  const pubRes = await h.invoke('cloud:publish-publish', { cloudWorkspaceId: wsId, createSnapshot: true });
  assert.equal(pubRes.ok, true);
  assert.equal(pubRes.publication.isLive, true);
  assert.equal(pubRes.publication.hasUnpublishedChanges, false);

  // Draft advances -> hasUnpublishedChanges becomes true
  wsRecord.draftRevision = 3;
  const statusRes = await h.invoke('cloud:publish-status', { cloudWorkspaceId: wsId });
  assert.equal(statusRes.ok, true);
  assert.equal(statusRes.publication.hasUnpublishedChanges, true);

  const setRes = await h.invoke('cloud:publish-settings', { cloudWorkspaceId: wsId, approvalRequired: true, joinEnabled: true });
  assert.equal(setRes.ok, true);
  assert.equal(setRes.publication.approvalRequired, true);

  const codeRes = await h.invoke('cloud:publish-join-code-issue', { cloudWorkspaceId: wsId, revokeExisting: true });
  assert.equal(codeRes.ok, true);
  assert.match(codeRes.joinCode.code, /^\d{6}$/);

  const enrList = await h.invoke('cloud:publish-enrollments', { cloudWorkspaceId: wsId });
  assert.equal(enrList.ok, true);
  assert.equal(enrList.items[0].displayName, '김학생');
  assert.equal('userId' in enrList.items[0], false);
  assert.equal('email' in enrList.items[0], false);

  const enrApprove = await h.invoke('cloud:publish-enrollment-update', {
    cloudWorkspaceId: wsId,
    enrollmentId: enrId,
    status: 'active'
  });
  assert.equal(enrApprove.ok, true);
  assert.equal(enrApprove.enrollment.status, 'active');

  const probId = crypto.randomUUID();
  const visRes = await h.invoke('cloud:publish-visibility-set', {
    cloudWorkspaceId: wsId,
    enrollmentId: enrId,
    problemId: probId,
    visible: false
  });
  assert.equal(visRes.ok, true);

  const dueRes = await h.invoke('cloud:publish-deadline-set', {
    cloudWorkspaceId: wsId,
    problemId: probId,
    dueAt: '2026-12-30T10:00:00Z'
  });
  assert.equal(dueRes.ok, true);

  const snapsRes = await h.invoke('cloud:publish-snapshots', { cloudWorkspaceId: wsId });
  assert.equal(snapsRes.ok, true);
  assert.equal(snapsRes.items.length, 1);

  const revokeRes = await h.invoke('cloud:publish-join-code-revoke', {
    cloudWorkspaceId: wsId,
    joinCodeId: codeRes.joinCode.id
  });
  assert.equal(revokeRes.ok, true);

  const unpubRes = await h.invoke('cloud:publish-unpublish', { cloudWorkspaceId: wsId });
  assert.equal(unpubRes.ok, true);
  assert.equal(unpubRes.publication.isLive, false);

  // Plan limit error propagates issue field
  h.fake.state.faults.nextError = { status: 422, code: 'limit_exceeded', issue: 'published_workspace_limit' };
  const limitRes = await h.invoke('cloud:publish-publish', { cloudWorkspaceId: wsId });
  assert.equal(limitRes.ok, false);
  assert.equal(limitRes.error.code, 'limit_exceeded');
  assert.equal(limitRes.error.issue, 'published_workspace_limit');

  // Verify join code plain text, tokens, userId, email never leak in events or logs
  const serialized = JSON.stringify({ events: h.events, logs: h.logs });
  assert.equal(serialized.includes(codeRes.joinCode.code), false);
  assert.equal(serialized.includes('private-student-uuid'), false);
  assert.equal(serialized.includes('hidden@student.test'), false);
  assert.equal(serialized.includes('Bearer '), false);
});

test('teacher publish IPC validates and forwards complete cloud lesson selection', async () => {
  const handlers = new Map();
  const calls = [];
  registerCloudPublishHandlers({ handle: (name, handler) => handlers.set(name, handler) }, {
    service: { publish: async payload => { calls.push(payload); return { publication: {} }; } }
  });
  const invoke = payload => handlers.get('cloud:publish-publish')({}, payload);
  const cloudWorkspaceId = crypto.randomUUID();
  const first = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const second = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  assert.equal((await invoke({ cloudWorkspaceId, lessonIds: [second, first.toUpperCase()], expectedSettingsRevision: 4 })).ok, true);
  assert.deepEqual(calls[0].lessonIds, [first, second]);
  assert.equal(calls[0].expectedSettingsRevision, 4);
  const missing = await invoke({ cloudWorkspaceId, lessonIds: [first] });
  assert.equal(missing.error.code, 'precondition_failed');
  for (const invalid of [
    { lessonIds: [] }, { lessonIds: null }, { lessonIds: 'local-id' },
    { lessonIds: [first, first.toUpperCase()] }, { lessonIds: Array(1) },
    { lessonIds: [first], createSnapshot: false }, { lessonIds: [first], snapshotId: crypto.randomUUID() },
    { lessonIds: [first], expectedSettingsRevision: 0 }, { lessonIds: [first], expectedSettingsRevision: '4' }
  ]) {
    const result = await invoke({ cloudWorkspaceId, expectedSettingsRevision: 4, ...invalid });
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'invalid_request');
  }
  assert.equal(calls.length, 1);
  assert.equal((await invoke({ cloudWorkspaceId })).ok, true);
  assert.equal(Object.hasOwn(calls[1], 'lessonIds'), false);
});

test('published selection IPC is read-only, validates workspace scope and forwards only the ID', async () => {
  const handlers = new Map(), calls = [];
  registerCloudPublishHandlers({ handle: (name, handler) => handlers.set(name, handler) }, {
    service: { getLessonSelection: async payload => { calls.push(payload); return { selection: { complete: true } }; } }
  });
  const workspaceId = crypto.randomUUID();
  const invoke = payload => handlers.get('cloud:publish-lesson-selection')({}, payload);
  assert.equal((await invoke({ cloudWorkspaceId: workspaceId })).ok, true);
  assert.deepEqual(calls, [{ cloudWorkspaceId: workspaceId }]);
  for (const payload of [null, [], { cloudWorkspaceId: 'invalid' }, { cloudWorkspaceId: workspaceId, actorId: crypto.randomUUID() }]) {
    assert.equal((await invoke(payload)).error.code, 'invalid_request');
  }
  assert.equal(calls.length, 1);
});

test('local selection write IPC forwards only explicit local IDs and observed revisions', async () => {
  const handlers = new Map(), calls = [];
  registerCloudPublishHandlers({ handle: (name, handler) => handlers.set(name, handler) }, {
    service: { publishLocalSelection: async payload => { calls.push(payload); return { publication: {} }; } }
  });
  const invoke = payload => handlers.get('cloud:publish-local-selection')({}, payload);
  const payload = { cloudWorkspaceId: crypto.randomUUID(), localLessonIds: ['lesson_1'],
    expectedDraftRevision: 7, expectedLocalRevision: 1, expectedSettingsRevision: 4 };
  assert.equal((await invoke(payload)).ok, true);
  assert.deepEqual(calls, [payload]);
  for (const change of [{ localLessonIds: [] }, { localLessonIds: ['lesson_1','LESSON_1'] },
    { localLessonIds: Array(1) }, { localLessonIds: [null] }, { lessonIds: [crypto.randomUUID()] },
    { snapshotId: crypto.randomUUID() }, { approvalRequired: false }]) {
    assert.equal((await invoke({ ...payload, ...change })).error.code, 'invalid_request');
  }
  for (const change of [{ expectedDraftRevision: undefined }, { expectedLocalRevision: 0 }, { expectedSettingsRevision: '4' }]) {
    assert.equal((await invoke({ ...payload, ...change })).error.code, 'precondition_failed');
  }
  assert.equal(calls.length, 1);
});

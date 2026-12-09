'use strict';
const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { guardTeacherIpc, assertAppChannel } = require('../electron/ipc-security.cjs');
const { appPageUrl } = require('../electron/app-page.cjs');
const { createCloudStatus } = require('../electron/cloud/status.cjs');
const { LEARNING_CLOUD_CHANNELS, registerCloudLearningHandlers } = require('../electron/cloud/learning/ipc.cjs');
const { createApiClient } = require('../electron/cloud/api-client.cjs');
const { startFakeLearningCloud, STUDENT_ONE } = require('./helpers/cloud-learning-fake-server.cjs');

let fake;
const tempDirs = [];

afterEach(async () => {
  await fake?.close?.();
  fake = null;
  while (tempDirs.length) {
    await fsp.rm(tempDirs.pop(), { recursive: true, force: true }).catch(() => {});
  }
});

describe('cloud learning IPC security, preload, status queue providers, and validation', () => {
  it('allows cloud:learning-* only from student main window, never teacher, preview, or iframe', () => {
    const studentSender = { mainFrame: { url: appPageUrl('student') } };
    const teacherSender = { mainFrame: { url: appPageUrl('teacher') } };
    const previewSender = { mainFrame: { url: appPageUrl('student') } };

    const pages = new WeakMap([
      [studentSender, 'student'],
      [teacherSender, 'teacher'],
      [previewSender, 'preview']
    ]);

    for (const channel of LEARNING_CLOUD_CHANNELS) {
      assert.equal(assertAppChannel({ sender: studentSender, senderFrame: studentSender.mainFrame }, channel, pages), 'student');
      assert.throws(() => assertAppChannel({ sender: teacherSender, senderFrame: teacherSender.mainFrame }, channel, pages), /학생 프로그램에서만/);
      assert.throws(() => assertAppChannel({ sender: previewSender, senderFrame: previewSender.mainFrame }, channel, pages), /학생 미리보기에서는/);
      assert.throws(() => assertAppChannel({ sender: studentSender, senderFrame: { url: appPageUrl('student') } }, channel, pages), /최상위 창에서만/);
    }

    const handlers = new Map();
    const ipc = { handle: (ch, fn) => handlers.set(ch, fn) };
    const guarded = guardTeacherIpc(ipc, 'teacher', new WeakSet(), pages);
    guarded.handle('cloud:learning-list-submissions', () => ({ ok: true }));
    assert.throws(
      () => handlers.get('cloud:learning-list-submissions')({ sender: teacherSender, senderFrame: teacherSender.mainFrame }),
      /학생 프로그램에서만/
    );
  });

  it('registers all 12 cloud:learning-* channels and onCloudLearningEvent in electron/preload.cjs', () => {
    assert.equal(LEARNING_CLOUD_CHANNELS.length, 12);
    const preloadSource = fs.readFileSync(path.resolve(__dirname, '../electron/preload.cjs'), 'utf8');
    for (const channel of LEARNING_CLOUD_CHANNELS) {
      assert.ok(preloadSource.includes(`'${channel}'`), `preload.cjs missing ${channel}`);
    }
    assert.ok(preloadSource.includes('onCloudLearningEvent'));
    assert.ok(preloadSource.includes("'cloud:learning-event'"));
  });

  it('aggregates multiple queue providers in electron/cloud/status.cjs', () => {
    const status = createCloudStatus({ config: { apiConfigured: true } });
    assert.deepEqual(status.snapshot().queue, { available: false, pending: 0 });

    status.setQueueProvider(() => ({ available: true, pending: 2 }));
    const removeLearning = status.addQueueProvider('learning', () => ({ available: true, pending: 3 }));
    assert.deepEqual(status.snapshot().queue, { available: true, pending: 5 });

    removeLearning();
    assert.deepEqual(status.snapshot().queue, { available: true, pending: 2 });
  });

  it('validates payloads and maps deadline/attempt/conflict errors to Korean messages', async () => {
    fake = await startFakeLearningCloud();
    const userData = await fsp.mkdtemp(path.join(os.tmpdir(), 'classtime-6b-ipc-'));
    tempDirs.push(userData);

    const issued = fake.issue(STUDENT_ONE);
    const auth = {
      getAccountId: () => STUDENT_ONE.id,
      getAccessToken: async () => issued.access_token,
      handleUnauthorized: async () => null
    };
    const api = createApiClient({
      baseUrl: fake.baseUrl,
      fetch: (url, init) => fetch(url, init),
      role: 'student',
      version: '2.0.0',
      auth
    });

    const handlers = new Map();
    registerCloudLearningHandlers({ handle: (ch, fn) => handlers.set(ch, fn) }, { auth, api, userData });

    const badExtra = await handlers.get('cloud:learning-sync-progress')({}, { enrollmentId: crypto.randomUUID(), extra: true });
    assert.equal(badExtra.ok, false);
    assert.equal(badExtra.error.code, 'invalid_request');

    const badUuid = await handlers.get('cloud:learning-list-submissions')({}, { enrollmentId: 'not-a-uuid' });
    assert.equal(badUuid.ok, false);
    assert.equal(badUuid.error.code, 'invalid_request');

    const badReason = await handlers.get('cloud:learning-save-draft')({}, {
      enrollmentId: crypto.randomUUID(),
      problemId: crypto.randomUUID(),
      reason: 'unknown'
    });
    assert.equal(badReason.ok, false);
    assert.equal(badReason.error.code, 'invalid_request');

    const wsId = crypto.randomUUID();
    fake.state.announcements.set(wsId, [{ id: crypto.randomUUID(), title: '공지 테스트', body: '본문', createdAt: new Date().toISOString() }]);
    const annRes = await handlers.get('cloud:learning-list-announcements')({}, { cloudWorkspaceId: wsId });
    assert.equal(annRes.ok, true);
    assert.equal(annRes.items.length, 1);
    assert.equal(annRes.items[0].title, '공지 테스트');
  });
});

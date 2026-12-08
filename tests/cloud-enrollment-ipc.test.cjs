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
const { ENROLLMENT_CLOUD_CHANNELS, registerCloudEnrollmentHandlers } = require('../electron/cloud/enrollment/ipc.cjs');
const { createApiClient } = require('../electron/cloud/api-client.cjs');
const { startFakeEnrollmentCloud, STUDENT_ONE } = require('./helpers/cloud-enrollment-fake-server.cjs');

let fake;
const tempDirs = [];

afterEach(async () => {
  await fake?.close?.();
  fake = null;
  while (tempDirs.length) {
    await fsp.rm(tempDirs.pop(), { recursive: true, force: true }).catch(() => {});
  }
});

describe('cloud enrollment IPC security and handlers', () => {
  it('allows cloud:enrollment-* only from student window, never teacher or preview', () => {
    const studentSender = { mainFrame: { url: appPageUrl('student') } };
    studentSender.mainFrame = { url: appPageUrl('student') };
    const teacherSender = { mainFrame: { url: appPageUrl('teacher') } };
    const previewSender = { mainFrame: { url: appPageUrl('student') } };

    const pages = new WeakMap([
      [studentSender, 'student'],
      [teacherSender, 'teacher'],
      [previewSender, 'preview']
    ]);

    for (const channel of ENROLLMENT_CLOUD_CHANNELS) {
      assert.equal(assertAppChannel({ sender: studentSender, senderFrame: studentSender.mainFrame }, channel, pages), 'student');
      assert.throws(() => assertAppChannel({ sender: teacherSender, senderFrame: teacherSender.mainFrame }, channel, pages), /학생 프로그램에서만/);
      assert.throws(() => assertAppChannel({ sender: previewSender, senderFrame: previewSender.mainFrame }, channel, pages), /학생 미리보기에서는/);
    }

    const handlers = new Map();
    const ipc = { handle: (ch, fn) => handlers.set(ch, fn) };
    const guarded = guardTeacherIpc(ipc, 'teacher', new WeakSet(), pages);
    guarded.handle('cloud:enrollment-list', () => ({ ok: true }));
    assert.throws(
      () => handlers.get('cloud:enrollment-list')({ sender: teacherSender, senderFrame: teacherSender.mainFrame }),
      /학생 프로그램에서만/
    );
  });

  it('registers all cloud:enrollment-* channels and onCloudEnrollmentEvent in electron/preload.cjs', () => {
    const preloadSource = fs.readFileSync(path.resolve(__dirname, '../electron/preload.cjs'), 'utf8');
    for (const channel of ENROLLMENT_CLOUD_CHANNELS) {
      assert.ok(preloadSource.includes(`'${channel}'`), `preload.cjs missing ${channel}`);
    }
    assert.ok(preloadSource.includes('onCloudEnrollmentEvent'));
    assert.ok(preloadSource.includes("'cloud:enrollment-event'"));
  });

  it('validates payloads and maps server errors to safe Korean messages', async () => {
    fake = await startFakeEnrollmentCloud();
    const userData = await fsp.mkdtemp(path.join(os.tmpdir(), 'classtime-5c-ipc-'));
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
    registerCloudEnrollmentHandlers({ handle: (ch, fn) => handlers.set(ch, fn) }, { auth, api, userData });

    const badPayload = await handlers.get('cloud:enrollment-join')({}, { code: '123456', extra: true });
    assert.equal(badPayload.ok, false);
    assert.equal(badPayload.error.code, 'invalid_request');

    const notFound = await handlers.get('cloud:enrollment-join')({}, { code: '000000' });
    assert.equal(notFound.ok, false);
    assert.equal(notFound.error.code, 'not_found');
    assert.equal(notFound.error.issue, 'join_code_not_found');
    assert.ok(notFound.error.message.includes('입장 코드'));

    fake.seedPublication({ code: '123123', lessonTitle: 'IPC 검증 수업' });
    const joined = await handlers.get('cloud:enrollment-join')({}, { code: '123123' });
    assert.equal(joined.ok, true);
    assert.equal(joined.enrollment.lessonTitle, 'IPC 검증 수업');

    const statusBefore = await handlers.get('cloud:enrollment-status')({}, {});
    assert.equal(statusBefore.ok, true);
    assert.equal(statusBefore.activeEnrollment, null);

    const opened = await handlers.get('cloud:enrollment-open')({}, { enrollmentId: joined.enrollment.id });
    assert.equal(opened.ok, true);
    assert.equal(opened.cloud.enrollmentId, joined.enrollment.id);

    const statusAfter = await handlers.get('cloud:enrollment-status')({}, {});
    assert.equal(statusAfter.ok, true);
    assert.equal(statusAfter.activeEnrollment.enrollmentId, joined.enrollment.id);

    const badUuid = await handlers.get('cloud:enrollment-withdraw')({}, { enrollmentId: 'not-a-uuid' });
    assert.equal(badUuid.ok, false);
    assert.equal(badUuid.error.code, 'invalid_request');
    assert.ok(crypto.randomUUID());
  });
});

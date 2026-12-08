'use strict';
const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { createApiClient } = require('../electron/cloud/api-client.cjs');
const { createEnrollmentClient, normalizeJoinCode } = require('../electron/cloud/enrollment/client.cjs');
const { startFakeEnrollmentCloud, STUDENT_ONE } = require('./helpers/cloud-enrollment-fake-server.cjs');

let fake;
afterEach(async () => {
  await fake?.close?.();
  fake = null;
});

function makeApi(server, user = STUDENT_ONE) {
  const issued = server.issue(user);
  return createApiClient({
    baseUrl: server.baseUrl,
    fetch: (url, init) => fetch(url, init),
    role: 'student',
    version: '2.0.0',
    auth: {
      getAccessToken: async () => issued.access_token,
      handleUnauthorized: async () => null
    }
  });
}

describe('cloud enrollment HTTP client', () => {
  it('validates 6-digit numeric join codes before sending', async () => {
    fake = await startFakeEnrollmentCloud();
    const client = createEnrollmentClient({ api: makeApi(fake) });

    assert.equal(normalizeJoinCode(' 123456 '), '123456');
    await assert.rejects(() => client.joinByCode({ code: '12ab' }), err => err.code === 'invalid_request');
    assert.equal(fake.state.calls.length, 0);
  });

  it('joins with a valid code, lists enrollments, and fetches lesson manifest', async () => {
    fake = await startFakeEnrollmentCloud();
    const pub = fake.seedPublication({ code: '654321', lessonTitle: '알고리즘 입문' });
    const client = createEnrollmentClient({ api: makeApi(fake) });

    const joined = await client.joinByCode({ code: '654321' });
    assert.equal(joined.workspaceId, pub.workspaceId);
    assert.equal(joined.status, 'active');
    assert.equal(joined.lessonTitle, '알고리즘 입문');

    const listed = await client.listMyEnrollments();
    assert.equal(listed.items.length, 1);
    assert.equal(listed.items[0].id, joined.id);

    const { lesson } = await client.getStudentLesson({ enrollmentId: joined.id });
    assert.equal(lesson.enrollmentId, joined.id);
    assert.equal(lesson.snapshotId, pub.currentSnapshotId);

    const manifestObj = await client.downloadObject({
      objectId: lesson.manifestObjectId,
      expectedSha256: lesson.manifestSha256
    });
    assert.equal(manifestObj.sha256, lesson.manifestSha256);
  });

  it('rejects corrupted binary downloads with integrity_mismatch', async () => {
    fake = await startFakeEnrollmentCloud();
    const pub = fake.seedPublication({ code: '111222' });
    const client = createEnrollmentClient({ api: makeApi(fake) });
    const joined = await client.joinByCode({ code: '111222' });
    const { lesson } = await client.getStudentLesson({ enrollmentId: joined.id });

    fake.state.faults.corruptNextObjectId = lesson.manifestObjectId;
    await assert.rejects(
      () => client.downloadObject({ objectId: lesson.manifestObjectId, expectedSha256: lesson.manifestSha256 }),
      err => err.code === 'integrity_mismatch'
    );
    assert.equal(pub.workspaceId, joined.workspaceId);
  });

  it('enforces brute-force lockout (429) after 10 failed join attempts', async () => {
    fake = await startFakeEnrollmentCloud();
    const client = createEnrollmentClient({ api: makeApi(fake) });

    for (let i = 0; i < 10; i++) {
      await assert.rejects(
        () => client.joinByCode({ code: '999999' }),
        err => err.status === 404 && err.details?.[0]?.issue === 'join_code_not_found'
      );
    }

    await assert.rejects(
      () => client.joinByCode({ code: '999999' }),
      err => err.status === 429 && err.code === 'rate_limited' && err.details?.[0]?.issue === 'join_code_locked'
    );
  });
});

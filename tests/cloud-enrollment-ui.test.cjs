'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function loadClientModule() {
  return import(pathToFileURL(path.resolve(__dirname, '../src/shared/cloud-enrollment-client.mjs')).href);
}

describe('cloud enrollment renderer helpers', () => {
  it('normalizes 6-digit join codes and rejects invalid inputs', async () => {
    const { normalizeJoinCode } = await loadClientModule();
    assert.equal(normalizeJoinCode('123456'), '123456');
    assert.equal(normalizeJoinCode(' 004 219 '), '004219');
    assert.equal(normalizeJoinCode('12345'), null);
    assert.equal(normalizeJoinCode('12ab56'), null);
  });

  it('describes enrollment statuses and offline cache availability', async () => {
    const { describeEnrollmentStatus } = await loadClientModule();
    assert.deepEqual(describeEnrollmentStatus({ status: 'active', isLive: true }), {
      label: '참여 중', tone: 'success', canOpen: true, canWithdraw: true
    });
    assert.deepEqual(describeEnrollmentStatus({ status: 'pending', isLive: true }), {
      label: '승인 대기', tone: 'warn', canOpen: false, canWithdraw: true
    });
    assert.deepEqual(describeEnrollmentStatus({ status: 'rejected' }), {
      label: '거절됨', tone: 'err', canOpen: false, canWithdraw: false
    });
    assert.deepEqual(describeEnrollmentStatus({ status: 'blocked' }), {
      label: '차단됨', tone: 'err', canOpen: false, canWithdraw: false
    });
    assert.deepEqual(describeEnrollmentStatus({ status: 'active', isLive: false, offlineCached: true }), {
      label: '게시 종료 · 캐시됨', tone: 'warn', canOpen: true, canWithdraw: true
    });
  });

  it('formats server issues and sorts active enrollments first', async () => {
    const { formatEnrollmentError, sortEnrollments } = await loadClientModule();
    assert.ok(formatEnrollmentError({ code: 'not_found', issue: 'join_code_not_found' }).includes('입장 코드'));
    assert.ok(formatEnrollmentError({ code: 'rate_limited', issue: 'join_code_locked' }).includes('시도'));
    assert.ok(formatEnrollmentError({ code: 'forbidden', issue: 'enrollment_blocked' }).includes('차단'));

    const sorted = sortEnrollments([
      { id: '1', status: 'withdrawn' },
      { id: '2', status: 'pending', requestedAt: '2026-12-09T01:00:00Z' },
      { id: '3', status: 'active', lastOpenedAt: '2026-12-09T02:00:00Z' },
      { id: '4', status: 'rejected' }
    ]);
    assert.deepEqual(sorted.map(x => x.id), ['3', '2', '4']);
  });
});

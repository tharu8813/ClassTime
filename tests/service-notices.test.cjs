'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServiceNotices, pickNotices } = require('../electron/cloud/service-notices.cjs');

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const D = '44444444-4444-4444-8444-444444444444';
const NOW = Date.parse('2026-12-15T00:00:00Z');
const status = announcements => ({ status: 200, data: { overallStatus: 'operational', maintenanceMode: false, announcements } });
const notice = (id, audience, extra = {}) => ({ id, title: `공지 ${id.slice(0, 1)}`, body: '내용', audience, kind: 'general', startsAt: '2026-12-14T00:00:00Z', endsAt: null, ...extra });

test('only notices for this program and still running are kept, in a fixed shape', () => {
  const picked = pickNotices(status([
    notice(A, 'all'), notice(B, 'teacher'), notice(C, 'student'),
    notice(D, 'all', { endsAt: '2026-12-14T12:00:00Z' }),
    { id: 'not-a-uuid', title: 'x', audience: 'all' },
    notice('55555555-5555-4555-8555-555555555555', 'all', { title: '   ' })
  ]).data, 'student', NOW);
  assert.deepEqual(picked.notices.map(n => n.id), [A, C]);
  assert.deepEqual(Object.keys(picked.notices[0]).sort(), ['body', 'endsAt', 'id', 'kind', 'startsAt', 'title']);
  assert.equal(pickNotices(status([notice(B, 'teacher')]).data, 'teacher', NOW).notices.length, 1);
});

// Notices posted from the operator console reached nobody: the programs never read /v1/service-status.
test('a new notice raises one alert, is not alerted again, and survives a restart', async t => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-notices-'));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true }));
  let list = [notice(A, 'all')];
  const calls = [];
  const api = { request: async (method, url, opts) => { calls.push([method, url, opts.auth]); return status(list); } };
  const alerts = [];
  let clock = NOW;
  const make = () => createServiceNotices({ api, role: 'teacher', userData, notify: (n, count) => alerts.push([n.id, count]), now: () => clock });

  const first = make();
  assert.deepEqual((await first.list({ force: true })).notices.map(n => n.id), [A]);
  assert.deepEqual(calls[0], ['GET', '/v1/service-status', false], 'public endpoint, no sign-in needed');
  assert.deepEqual(alerts, [[A, 1]]);

  // Within a minute the cached list is returned without a request.
  await first.list();
  assert.equal(calls.length, 1);

  // Seen notices are not alerted again; a newer one is.
  clock += 61_000;
  list = [notice(B, 'all', { startsAt: '2026-12-14T06:00:00Z' }), notice(A, 'all')];
  assert.deepEqual((await first.list()).notices.map(n => n.id), [B, A]);
  assert.deepEqual(alerts, [[A, 1], [B, 1]]);

  // After a restart the history on disk prevents a repeat alert.
  const second = make();
  await second.list({ force: true });
  assert.equal(alerts.length, 2);
});

test('a failed request keeps the previous list and does not throw', async () => {
  let fail = false;
  const api = { request: async () => { if (fail) throw Object.assign(new Error('offline'), { code: 'network_unavailable' }); return status([notice(A, 'all')]); } };
  const notices = createServiceNotices({ api, role: 'student', userData: null, now: () => NOW });
  await notices.list({ force: true });
  fail = true;
  assert.deepEqual((await notices.list({ force: true })).notices.map(n => n.id), [A]);
  assert.deepEqual((await createServiceNotices({ api: null, role: 'student' }).list({ force: true })).notices, []);
});

test('the notice card skips notices the user already confirmed', async () => {
  const { pendingNotices } = await import('../src/shared/service-notices.mjs');
  assert.deepEqual(pendingNotices([{ id: A }, { id: B }], new Set([A])).map(n => n.id), [B]);
  assert.deepEqual(pendingNotices(null, new Set()), []);
});

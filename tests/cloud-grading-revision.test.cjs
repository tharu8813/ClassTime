'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createGradingClient, sanitizeDetail } = require('../electron/cloud/grading/client.cjs');
const ws = '11111111-1111-4111-8111-111111111111';
const submissionId = '22222222-2222-4222-8222-222222222222';
const other = '33333333-3333-4333-8333-333333333333';

test('review detail retains the exact bigint revision and allowlisted official cell summary', () => {
  const raw = { id: submissionId, gradeRevision: '9007199254740993',
    gradeCellOfficial: { submissionId: other, score: 8, maxPoints: 10, passed: true, unexpected: 'private' } };
  const detail = sanitizeDetail(raw);
  assert.equal(detail.gradeRevision, raw.gradeRevision);
  assert.deepEqual(detail.gradeCellOfficial, { submissionId: other, score: 8, maxPoints: 10, passed: true });
  assert.equal(sanitizeDetail({ id: submissionId, gradeRevision: '0', gradeCellOfficial: null }).gradeRevision, '0');
  assert.equal('gradeRevision' in sanitizeDetail({ id: submissionId }), false);
  for (const invalid of [null, 0, '00', 'abc', '9223372036854775808']) {
    assert.throws(() => sanitizeDetail({ ...raw, gradeRevision: invalid }), { code: 'invalid_response' });
  }
  assert.throws(() => sanitizeDetail({ id: submissionId, gradeRevision: '1' }), { code: 'invalid_response' });
});

test('manual save forwards the displayed revision without reading or replacing it; legacy body unchanged', async () => {
  const calls = [];
  const api = { async request(method, path, options) {
    calls.push({ method, path, options });
    return { data: { id: 7, submissionId, source: 'manual', score: 8, maxPoints: 10, passed: true } };
  } };
  const client = createGradingClient({ api });
  const args = { workspaceId: ws, submissionId, score: 8, passed: true, reason: 'fixture', idempotencyKey: other };
  await client.recordManualGrade({ ...args, expectedRevision: '9007199254740993' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(calls[0].options.body, { score: 8, passed: true, reason: 'fixture', expectedRevision: '9007199254740993' });
  assert.equal(calls[0].options.idempotencyKey, other);
  await client.recordManualGrade(args);
  assert.deepEqual(calls[1].options.body, { score: 8, passed: true, reason: 'fixture' });
  await assert.rejects(client.recordManualGrade({ ...args, expectedRevision: 0 }), { code: 'invalid_request' });
  assert.equal(calls.length, 2);
});

'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLessonIndex, loadLessonIndex } = require('../electron/cloud/publish/lesson-index.cjs');
const workspaceId = '11111111-1111-4111-8111-111111111111';
const first = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const second = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const missing = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const scope = { workspaceId, expectedDraftRevision: 7 };
const draft = (lessons = [{ id: first, legacyId: 'local_1' }, { id: second, legacyId: null }], workspace = { id: workspaceId, draftRevision: 7 }) => ({ workspace, lessons });

test('maps exact local lesson identities and restores sealed IDs in snapshot order', () => {
  const index = createLessonIndex(draft(), scope);
  assert.deepEqual(index.resolveLocalSelection([second, 'local_1']), [first, second]);
  assert.deepEqual(index.restorePublishedSelection([second.toUpperCase(), first]), { localIds: [second, 'local_1'], missingCloudIds: [], complete: true });
  assert.deepEqual(index.restorePublishedSelection([]), { localIds: [], missingCloudIds: [], complete: true });
  assert.deepEqual(index.restorePublishedSelection([first, missing]), { localIds: ['local_1'], missingCloudIds: [missing], complete: false });
});

test('does not guess from cloud UUIDs, casing or duplicate local selection', () => {
  const index = createLessonIndex(draft(), scope);
  for (const ids of [[], null, [first], ['LOCAL_1'], ['local_1', 'local_1'], Array(1), Array(501).fill('local_1')]) {
    assert.throws(() => index.resolveLocalSelection(ids), { code: 'invalid_request' });
  }
  for (const ids of [null, ['local_1'], [first, first.toUpperCase()], Array(1)]) {
    assert.throws(() => index.restorePublishedSelection(ids), { code: 'invalid_response' });
  }
  // A local ID may itself look like a different cloud UUID.
  const alias = createLessonIndex(draft([{ id: first, legacyId: second }, { id: second, legacyId: 'other' }]), scope);
  assert.deepEqual(alias.resolveLocalSelection([second]), [first]);
});

test('rejects stale revisions, cross-workspace data and ambiguous identities', () => {
  assert.throws(() => createLessonIndex(draft(undefined, { id: workspaceId, draftRevision: 8 }), scope), { code: 'revision_conflict' });
  assert.throws(() => createLessonIndex(draft(undefined, { id: missing, draftRevision: 7 }), scope), { code: 'invalid_response' });
  assert.throws(() => createLessonIndex(draft(), { workspaceId }), { code: 'precondition_failed' });
  for (const lessons of [null, [{ id: first, legacyId: '' }], [{ id: first }, { id: first, legacyId: 'different' }], [{ id: first, legacyId: 'local' }, { id: second, legacyId: 'LOCAL' }], [{ id: first, legacyId: second }, { id: second }]]) {
    assert.throws(() => createLessonIndex(draft(lessons), scope), { code: 'invalid_response' });
  }
});

test('loads only the matching authenticated workspace draft', async () => {
  const calls = [];
  const api = { request: async (...args) => { calls.push(args); return { data: draft() }; } };
  const index = await loadLessonIndex(api, scope);
  assert.equal(index.draftRevision, 7);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'GET');
  assert.equal(calls[0][1], `/v1/workspaces/${workspaceId}/draft`);
  await assert.rejects(loadLessonIndex(api, { ...scope, expectedDraftRevision: 6 }), { code: 'revision_conflict' });
});

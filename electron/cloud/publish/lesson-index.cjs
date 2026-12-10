'use strict';
// Local workspace lesson IDs and cloud UUIDs are separate namespaces.
// Use the same identity convention as reconstructWorkspaceFromDraft: legacyId || id.
const { CloudError } = require('../errors.cjs');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LEGACY_ID = /^[A-Za-z0-9_-]{1,100}$/;

function uuid(value, code = 'invalid_response') {
  if (typeof value !== 'string' || !UUID.test(value)) throw new CloudError(code);
  return value.toLowerCase();
}

function revision(value, code) {
  if (!Number.isSafeInteger(value) || value < 1) throw new CloudError(code);
  return value;
}

function normalizeLocalLessonIds(ids) {
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 500) throw new CloudError('invalid_request');
  const result = Array.from(ids, id => {
    if (typeof id !== 'string' || !LEGACY_ID.test(id)) throw new CloudError('invalid_request');
    return id;
  });
  if (new Set(result.map(id => id.toLowerCase())).size !== result.length) throw new CloudError('invalid_request');
  return result;
}

function createLessonIndex(draft, { workspaceId, expectedDraftRevision } = {}) {
  const wsId = uuid(workspaceId, 'invalid_request');
  const expected = revision(expectedDraftRevision, 'precondition_failed');
  if (uuid(draft?.workspace?.id) !== wsId || !Array.isArray(draft?.lessons)) throw new CloudError('invalid_response');
  const actual = revision(draft.workspace.draftRevision, 'invalid_response');
  if (actual !== expected) throw new CloudError('revision_conflict');
  const localToCloud = new Map();
  const cloudToLocal = new Map();
  const normalizedLocal = new Set();
  for (const row of draft.lessons) {
    const cloudId = uuid(row?.id);
    const localId = row.legacyId == null ? row.id : row.legacyId;
    if (typeof localId !== 'string' || !LEGACY_ID.test(localId)) throw new CloudError('invalid_response');
    const key = localId.toLowerCase();
    if (cloudToLocal.has(cloudId) || normalizedLocal.has(key)) throw new CloudError('invalid_response');
    normalizedLocal.add(key);
    localToCloud.set(localId, cloudId);
    cloudToLocal.set(cloudId, localId);
  }

  function resolveLocalSelection(localIds) {
    const selected = normalizeLocalLessonIds(localIds).map(localId => {
      // Exact identity only. Do not guess from title, position or UUID-looking legacy IDs.
      if (typeof localId !== 'string' || !localToCloud.has(localId)) throw new CloudError('invalid_request');
      return localToCloud.get(localId);
    });
    if (new Set(selected).size !== selected.length) throw new CloudError('invalid_request');
    return selected.sort();
  }

  function restorePublishedSelection(cloudIds) {
    if (!Array.isArray(cloudIds)) throw new CloudError('invalid_response');
    const ids = Array.from(cloudIds, id => uuid(id));
    if (new Set(ids).size !== ids.length) throw new CloudError('invalid_response');
    const localIds = [];
    const missingCloudIds = [];
    for (const id of ids) {
      if (cloudToLocal.has(id)) localIds.push(cloudToLocal.get(id));
      else missingCloudIds.push(id);
    }
    // A deleted/missing published lesson is not silently removed from the selection.
    return { localIds, missingCloudIds, complete: missingCloudIds.length === 0 };
  }

  return { workspaceId: wsId, draftRevision: actual, resolveLocalSelection, restorePublishedSelection };
}

async function loadLessonIndex(api, { workspaceId, expectedDraftRevision, signal } = {}) {
  const id = uuid(workspaceId, 'invalid_request');
  revision(expectedDraftRevision, 'precondition_failed');
  const res = await api.request('GET', `/v1/workspaces/${id}/draft`, { signal });
  return createLessonIndex(res.data, { workspaceId: id, expectedDraftRevision });
}

module.exports = { createLessonIndex, loadLessonIndex, normalizeLocalLessonIds };

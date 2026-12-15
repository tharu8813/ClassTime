'use strict';
// Cloud Workspace API client (docs/backend/API_CONTRACT.md 2.5, openapi.yaml).
const { randomUUID } = require('node:crypto');
const { CloudError } = require('../errors.cjs');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuid(value) {
  if (typeof value !== 'string' || !UUID.test(value)) throw new CloudError('invalid_request');
  return value;
}

function query(params = {}) {
  const parts = [];
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
    }
  }
  return parts.length ? `?${parts.join('&')}` : '';
}

function createWorkspaceClient({ api, uuid = randomUUID } = {}) {
  if (!api) throw new TypeError('api client is required');

  async function listWorkspaces({ limit, cursor, q, organizationId, signal } = {}) {
    const res = await api.request('GET', `/v1/workspaces${query({ limit, cursor, q, organizationId })}`, { signal });
    return { items: Array.isArray(res.data) ? res.data : [], page: res.page || { nextCursor: null } };
  }

  async function listTrash({ limit, cursor, signal } = {}) {
    const res = await api.request('GET', `/v1/workspaces/trash${query({ limit, cursor })}`, { signal });
    return { items: Array.isArray(res.data) ? res.data : [], page: res.page || { nextCursor: null } };
  }

  async function createWorkspace({ title, description, localWorkspaceId, organizationId, settings, sourceSchemaVersion, idempotencyKey = uuid(), signal } = {}) {
    if (typeof title !== 'string' || !title.trim() || title.length > 150) throw new CloudError('invalid_request');
    const body = { title: title.trim() };
    if (localWorkspaceId !== undefined && localWorkspaceId !== null) {
      if (typeof localWorkspaceId !== 'string' || !localWorkspaceId || localWorkspaceId.length > 100) throw new CloudError('invalid_request');
      body.localWorkspaceId = localWorkspaceId;
    }
    if (description !== undefined) body.description = String(description).slice(0, 20000);
    if (organizationId !== undefined && organizationId !== null) body.organizationId = assertUuid(organizationId);
    if (settings !== undefined) body.settings = settings;
    if (sourceSchemaVersion !== undefined) body.sourceSchemaVersion = sourceSchemaVersion;
    const res = await api.request('POST', '/v1/workspaces', { body, idempotencyKey, signal });
    return { workspace: res.data, etag: res.etag };
  }

  async function patchWorkspace({ workspaceId, title, description, localWorkspaceId, settings, sourceSchemaVersion, ifMatch, signal } = {}) {
    const id = assertUuid(workspaceId);
    if (ifMatch === undefined || ifMatch === null || String(ifMatch).trim() === '') throw new CloudError('precondition_failed');
    const body = {};
    if (title !== undefined) {
      if (typeof title !== 'string' || !title.trim() || title.length > 150) throw new CloudError('invalid_request');
      body.title = title.trim();
    }
    if (description !== undefined) body.description = String(description).slice(0, 20000);
    if (localWorkspaceId !== undefined) body.localWorkspaceId = localWorkspaceId;
    if (settings !== undefined) body.settings = settings;
    if (sourceSchemaVersion !== undefined) body.sourceSchemaVersion = sourceSchemaVersion;
    if (!Object.keys(body).length) throw new CloudError('invalid_request');
    const res = await api.request('PATCH', `/v1/workspaces/${id}`, { body, ifMatch: String(ifMatch), signal });
    return { workspace: res.data, etag: res.etag };
  }

  async function cloneWorkspace({ workspaceId, title, localWorkspaceId, organizationId, idempotencyKey = uuid(), signal } = {}) {
    const id = assertUuid(workspaceId);
    const body = {};
    if (title !== undefined) body.title = String(title).trim().slice(0, 150);
    if (localWorkspaceId !== undefined) body.localWorkspaceId = localWorkspaceId;
    if (organizationId !== undefined) body.organizationId = organizationId === null ? null : assertUuid(organizationId);
    const res = await api.request('POST', `/v1/workspaces/${id}:clone`, { body, idempotencyKey, signal });
    return { workspace: res.data?.workspace || res.data, skippedObjectCount: res.data?.skippedObjectCount ?? 0, etag: res.etag };
  }

  async function getWorkspace({ workspaceId, signal } = {}) {
    const id = assertUuid(workspaceId);
    const res = await api.request('GET', `/v1/workspaces/${id}`, { signal });
    return { workspace: res.data, etag: res.etag };
  }

  async function getDraft({ workspaceId, signal } = {}) {
    const id = assertUuid(workspaceId);
    const res = await api.request('GET', `/v1/workspaces/${id}/draft`, { signal });
    return { draft: res.data, etag: res.etag };
  }

  async function patchDraft({ workspaceId, changes, ifMatch, idempotencyKey = uuid(), signal } = {}) {
    const id = assertUuid(workspaceId);
    if (!Array.isArray(changes) || !changes.length || changes.length > 500) throw new CloudError('invalid_request');
    if (ifMatch === undefined || ifMatch === null || String(ifMatch).trim() === '') throw new CloudError('precondition_failed');
    const res = await api.request('PATCH', `/v1/workspaces/${id}/draft`, {
      body: { changes },
      ifMatch: String(ifMatch),
      idempotencyKey,
      signal
    });
    return { draftRevision: res.data?.draftRevision, etag: res.etag };
  }

  async function deleteWorkspace({ workspaceId, signal } = {}) {
    const id = assertUuid(workspaceId);
    const res = await api.request('DELETE', `/v1/workspaces/${id}`, { signal });
    return res.data;
  }

  async function restoreWorkspace({ workspaceId, idempotencyKey = uuid(), signal } = {}) {
    const id = assertUuid(workspaceId);
    const res = await api.request('POST', `/v1/workspaces/${id}:restore`, { idempotencyKey, signal });
    return res.data;
  }

  /** Permanent: the server deletes the content of a trashed lecture. */
  async function purgeWorkspace({ workspaceId, idempotencyKey = uuid(), signal } = {}) {
    const id = assertUuid(workspaceId);
    const res = await api.request('POST', `/v1/workspaces/${id}:purge`, { idempotencyKey, signal });
    return res.data;
  }

  async function listVersions({ workspaceId, limit, cursor, signal } = {}) {
    const id = assertUuid(workspaceId);
    const res = await api.request('GET', `/v1/workspaces/${id}/versions${query({ limit, cursor })}`, { signal });
    return { items: Array.isArray(res.data) ? res.data : [], page: res.page || { nextCursor: null } };
  }

  async function createVersion({ workspaceId, label, objectId, manifestObjectId, ifMatch, idempotencyKey = uuid(), signal } = {}) {
    const id = assertUuid(workspaceId);
    const resolvedObjectId = objectId || manifestObjectId;
    const body = {};
    if (resolvedObjectId !== undefined) body.objectId = String(resolvedObjectId);
    if (label !== undefined) body.label = String(label).slice(0, 150);
    const res = await api.request('POST', `/v1/workspaces/${id}/versions`, {
      body,
      ...(ifMatch !== undefined && ifMatch !== null ? { ifMatch: String(ifMatch) } : {}),
      idempotencyKey,
      signal
    });
    return res.data;
  }

  async function listBackups({ workspaceId, limit, cursor, signal } = {}) {
    const id = assertUuid(workspaceId);
    const res = await api.request('GET', `/v1/workspaces/${id}/backups${query({ limit, cursor })}`, { signal });
    return { items: Array.isArray(res.data) ? res.data : [], page: res.page || { nextCursor: null } };
  }

  async function createBackup({ workspaceId, manifestObjectId, idempotencyKey = uuid(), signal } = {}) {
    const id = assertUuid(workspaceId);
    const body = {};
    if (manifestObjectId !== undefined) body.manifestObjectId = String(manifestObjectId);
    const res = await api.request('POST', `/v1/workspaces/${id}/backups`, { body, idempotencyKey, signal });
    return res.data;
  }

  return {
    listWorkspaces, listTrash, createWorkspace, patchWorkspace, cloneWorkspace, getWorkspace, getDraft, patchDraft,
    deleteWorkspace, restoreWorkspace, purgeWorkspace, listVersions, createVersion, listBackups, createBackup
  };
}

module.exports = { createWorkspaceClient };

'use strict';
// Cloud Publication & Enrollment API client (docs/backend/PUBLICATION_ENROLLMENT_API_CONTRACT.md 1.1).
const { randomUUID } = require('node:crypto');
const { CloudError } = require('../errors.cjs');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ENROLLMENT_STATUSES = new Set(['pending', 'active', 'rejected', 'blocked', 'withdrawn']);
const TEACHER_ENROLLMENT_ACTIONS = new Set(['active', 'rejected', 'blocked']);

function assertUuid(value) {
  if (typeof value !== 'string' || !UUID.test(value)) throw new CloudError('invalid_request');
  return value;
}

// Explicit selection is the complete cloud UUID set, never an empty list or local legacy IDs.
function normalizeLessonIds(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 500) throw new CloudError('invalid_request');
  const ids = Array.from(value, id => assertUuid(id).toLowerCase()).sort();
  if (new Set(ids).size !== ids.length) throw new CloudError('invalid_request');
  return ids;
}

function assertOptionalIsoDate(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw new CloudError('invalid_request');
  return new Date(value).toISOString();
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

// Null, blank or malformed revisions must never become an If-Match value of 0.
function revisionOrNull(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const revision = Number(value);
  return Number.isSafeInteger(revision) && revision >= 0 ? revision : null;
}

function sanitizeSnapshot(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    id: raw.id || null,
    workspaceId: raw.workspaceId || null,
    versionNumber: Number.isFinite(Number(raw.versionNumber)) ? Number(raw.versionNumber) : null,
    sourceDraftRevision: revisionOrNull(raw.sourceDraftRevision),
    sealedAt: raw.sealedAt || null,
    createdAt: raw.createdAt || null,
    problemCount: Number.isFinite(Number(raw.problemCount)) ? Number(raw.problemCount) : null
  };
}

function sanitizeJoinCodeMeta(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    hasActiveCode: Boolean(raw.hasActiveCode ?? raw.joinCodeId ?? raw.id),
    joinCodeId: raw.joinCodeId || raw.id || null,
    createdAt: raw.createdAt || null,
    expiresAt: raw.expiresAt ?? null
  };
}

function sanitizePublication(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    workspaceId: raw.workspaceId || null,
    status: raw.status || 'offline',
    snapshotId: raw.snapshotId || null,
    versionNumber: Number.isFinite(Number(raw.versionNumber)) ? Number(raw.versionNumber) : null,
    publishedDraftRevision: revisionOrNull(raw.publishedDraftRevision),
    currentDraftRevision: revisionOrNull(raw.currentDraftRevision),
    isLive: Boolean(raw.isLive),
    canJoin: Boolean(raw.canJoin),
    approvalRequired: Boolean(raw.approvalRequired),
    joinEnabled: raw.joinEnabled !== false,
    scheduledStartAt: raw.scheduledStartAt ?? null,
    scheduledEndAt: raw.scheduledEndAt ?? null,
    publishedAt: raw.publishedAt ?? null,
    unpublishedAt: raw.unpublishedAt ?? null,
    activeStudents: Math.max(0, Number(raw.activeStudents) || 0),
    pendingStudents: Math.max(0, Number(raw.pendingStudents) || 0),
    studentLimit: raw.studentLimit === null || raw.studentLimit === undefined ? null : Number(raw.studentLimit),
    activeJoinCode: raw.activeJoinCode ? sanitizeJoinCodeMeta(raw.activeJoinCode) : null,
    revision: Number.isFinite(Number(raw.settingsRevision ?? raw.revision)) ? Number(raw.settingsRevision ?? raw.revision) : null
  };
}

function sanitizeEnrollment(raw) {
  if (!raw || typeof raw !== 'object') return null;
  // Never surface userId, studentId, or email to the renderer/logs.
  return {
    id: raw.id || null,
    workspaceId: raw.workspaceId || null,
    displayName: typeof raw.displayName === 'string' && raw.displayName.trim() ? raw.displayName.trim() : '이름 없음',
    status: ENROLLMENT_STATUSES.has(raw.status) ? raw.status : 'pending',
    requestedAt: raw.requestedAt ?? raw.createdAt ?? null,
    approvedAt: raw.approvedAt ?? null,
    updatedAt: raw.statusChangedAt ?? raw.updatedAt ?? null
  };
}

function createPublishClient({ api, uuid = randomUUID } = {}) {
  if (!api) throw new TypeError('api client is required');

  async function createSnapshot({ workspaceId, ifMatch, lessonIds, idempotencyKey = uuid(), signal } = {}) {
    const id = assertUuid(workspaceId);
    const selection = lessonIds === undefined ? undefined : normalizeLessonIds(lessonIds);
    const expectedRevision = revisionOrNull(ifMatch);
    if (selection !== undefined && (expectedRevision === null || expectedRevision < 1)) {
      throw new CloudError('precondition_failed');
    }
    // The server seals every problem before it answers, which can take longer than the normal 10 s.
    const opts = { body: selection === undefined ? {} : { lessonIds: selection }, idempotencyKey, signal, upload: true };
    if (ifMatch !== undefined && ifMatch !== null && String(ifMatch).trim() !== '') {
      opts.ifMatch = String(ifMatch);
    }
    const res = await api.request('POST', `/v1/workspaces/${id}/snapshots`, opts);
    const snapshot = sanitizeSnapshot(res.data);
    if (selection !== undefined) {
      // Older Workers may ignore the body and seal the entire draft. Never publish that snapshot.
      if (res.data?.lessonIds === undefined) throw new CloudError('client_upgrade_required', {
        message: '서버가 수업 선택을 확인하지 못했습니다. 게시하지 않았습니다.'
      });
      let acknowledged;
      try { acknowledged = normalizeLessonIds(res.data.lessonIds); }
      catch { throw new CloudError('invalid_response'); }
      if (acknowledged.length !== selection.length || acknowledged.some((id, i) => id !== selection[i])
        || typeof snapshot?.id !== 'string' || !UUID.test(snapshot.id) || snapshot.sourceDraftRevision !== expectedRevision
        || (res.data.workspaceId != null && (typeof res.data.workspaceId !== 'string' || res.data.workspaceId.toLowerCase() !== id.toLowerCase()))) {
        throw new CloudError('invalid_response');
      }
      snapshot.lessonIds = acknowledged;
    }
    return { snapshot, etag: res.etag || null };
  }

  async function listSnapshots({ workspaceId, cursor, limit, signal } = {}) {
    const id = assertUuid(workspaceId);
    const res = await api.request('GET', `/v1/workspaces/${id}/snapshots${query({ cursor, limit })}`, { signal });
    const items = Array.isArray(res.data) ? res.data.map(sanitizeSnapshot).filter(Boolean) : [];
    return { items, page: res.page || { nextCursor: null } };
  }

  async function getPublication({ workspaceId, signal } = {}) {
    const id = assertUuid(workspaceId);
    const res = await api.request('GET', `/v1/workspaces/${id}/publication`, { signal });
    return { publication: sanitizePublication(res.data), etag: res.etag || null };
  }

  async function getPublishedLessonSelection({ workspaceId, signal } = {}) {
    const id = assertUuid(workspaceId).toLowerCase();
    const res = await api.request('GET', `/v1/workspaces/${id}/publication/lessons`, { signal });
    const raw = res.data;
    const invalid = () => new CloudError('invalid_response');
    if (!raw || typeof raw.workspaceId !== 'string' || raw.workspaceId.toLowerCase() !== id
      || !Number.isSafeInteger(raw.settingsRevision) || raw.settingsRevision < 1
      || !Array.isArray(raw.lessonIds)) throw invalid();
    if (raw.snapshotId === null) {
      if (raw.sourceDraftRevision !== null || raw.lessonIds.length !== 0) throw invalid();
    } else if (typeof raw.snapshotId !== 'string' || !UUID.test(raw.snapshotId)
      || !Number.isSafeInteger(raw.sourceDraftRevision) || raw.sourceDraftRevision < 1 || raw.lessonIds.length === 0) {
      throw invalid();
    }
    const lessonIds = Array.from(raw.lessonIds, value => {
      if (typeof value !== 'string' || !UUID.test(value)) throw invalid();
      return value.toLowerCase();
    });
    if (new Set(lessonIds).size !== lessonIds.length) throw invalid();
    return { workspaceId: id, snapshotId: raw.snapshotId?.toLowerCase() ?? null,
      sourceDraftRevision: raw.sourceDraftRevision, settingsRevision: raw.settingsRevision, lessonIds };
  }

  async function patchPublication({ workspaceId, approvalRequired, joinEnabled, scheduledStartAt, scheduledEndAt, ifMatch, signal } = {}) {
    const id = assertUuid(workspaceId);
    if (ifMatch === undefined || ifMatch === null || String(ifMatch).trim() === '') {
      throw new CloudError('precondition_failed');
    }
    const body = {};
    if (approvalRequired !== undefined) body.approvalRequired = Boolean(approvalRequired);
    if (joinEnabled !== undefined) body.joinEnabled = Boolean(joinEnabled);
    const startAt = assertOptionalIsoDate(scheduledStartAt);
    if (typeof startAt === 'string') body.scheduledStartAt = startAt;
    const endAt = assertOptionalIsoDate(scheduledEndAt);
    if (typeof endAt === 'string') body.scheduledEndAt = endAt;
    if (!Object.keys(body).length) throw new CloudError('invalid_request');
    const res = await api.request('PATCH', `/v1/workspaces/${id}/publication`, { body, ifMatch: String(ifMatch), signal });
    return { publication: sanitizePublication(res.data), etag: res.etag || null };
  }

  async function publishWorkspace({ workspaceId, snapshotId, expectedSettingsRevision, approvalRequired, joinEnabled, scheduledStartAt, scheduledEndAt, idempotencyKey = uuid(), signal } = {}) {
    const id = assertUuid(workspaceId);
    const body = {};
    if (snapshotId !== undefined && snapshotId !== null) body.snapshotId = assertUuid(snapshotId);
    if (expectedSettingsRevision !== undefined) {
      if (!Number.isSafeInteger(expectedSettingsRevision) || expectedSettingsRevision < 1) throw new CloudError('invalid_request');
      body.expectedSettingsRevision = expectedSettingsRevision;
    }
    if (approvalRequired !== undefined) body.approvalRequired = Boolean(approvalRequired);
    if (joinEnabled !== undefined) body.joinEnabled = Boolean(joinEnabled);
    const startAt = assertOptionalIsoDate(scheduledStartAt);
    if (typeof startAt === 'string') body.scheduledStartAt = startAt;
    const endAt = assertOptionalIsoDate(scheduledEndAt);
    if (typeof endAt === 'string') body.scheduledEndAt = endAt;
    const res = await api.request('POST', `/v1/workspaces/${id}/publication:publish`, { body, idempotencyKey, signal });
    return { publication: sanitizePublication(res.data), etag: res.etag || null };
  }

  async function unpublishWorkspace({ workspaceId, idempotencyKey = uuid(), signal } = {}) {
    const id = assertUuid(workspaceId);
    const res = await api.request('POST', `/v1/workspaces/${id}/publication:unpublish`, { body: {}, idempotencyKey, signal });
    return { publication: sanitizePublication(res.data), etag: res.etag || null };
  }

  async function issueJoinCode({ workspaceId, expiresAt, revokeExisting, idempotencyKey = uuid(), signal } = {}) {
    const id = assertUuid(workspaceId);
    const body = {};
    const exp = assertOptionalIsoDate(expiresAt);
    if (typeof exp === 'string') body.expiresAt = exp;
    if (revokeExisting !== undefined) body.revokeExisting = Boolean(revokeExisting);
    const res = await api.request('POST', `/v1/workspaces/${id}/publication/join-codes`, { body, idempotencyKey, signal });
    const raw = res.data || {};
    return {
      joinCode: {
        id: raw.id || null,
        code: typeof raw.code === 'string' ? raw.code : '',
        expiresAt: raw.expiresAt ?? null,
        createdAt: raw.createdAt ?? null
      }
    };
  }

  async function revokeJoinCode({ workspaceId, joinCodeId, signal } = {}) {
    const wsId = assertUuid(workspaceId);
    const codeId = assertUuid(joinCodeId);
    const res = await api.request('DELETE', `/v1/workspaces/${wsId}/publication/join-codes/${codeId}`, { signal });
    return { revoked: Boolean(res.data?.revoked ?? true) };
  }

  async function listEnrollments({ workspaceId, status, cursor, limit, signal } = {}) {
    const id = assertUuid(workspaceId);
    if (status !== undefined && status !== null && status !== '' && !ENROLLMENT_STATUSES.has(status)) {
      throw new CloudError('invalid_request');
    }
    const res = await api.request('GET', `/v1/workspaces/${id}/enrollments${query({ status, cursor, limit })}`, { signal });
    const items = Array.isArray(res.data) ? res.data.map(sanitizeEnrollment).filter(Boolean) : [];
    return { items, page: res.page || { nextCursor: null } };
  }

  async function updateEnrollment({ workspaceId, enrollmentId, status, ifMatch, signal } = {}) {
    const wsId = assertUuid(workspaceId);
    const enrId = assertUuid(enrollmentId);
    if (!TEACHER_ENROLLMENT_ACTIONS.has(status)) throw new CloudError('invalid_request');
    const opts = { body: { status }, signal };
    if (ifMatch !== undefined && ifMatch !== null && String(ifMatch).trim() !== '') {
      opts.ifMatch = String(ifMatch);
    }
    const res = await api.request('PATCH', `/v1/workspaces/${wsId}/enrollments/${enrId}`, opts);
    return { enrollment: sanitizeEnrollment(res.data) };
  }

  async function setProblemVisibility({ workspaceId, enrollmentId, problemId, visible, signal } = {}) {
    const wsId = assertUuid(workspaceId);
    const enrId = assertUuid(enrollmentId);
    const probId = assertUuid(problemId);
    if (typeof visible !== 'boolean') throw new CloudError('invalid_request');
    const res = await api.request('PUT', `/v1/workspaces/${wsId}/enrollments/${enrId}/visibility/${probId}`, {
      body: { visible },
      signal
    });
    const raw = res.data || {};
    return {
      visibility: {
        enrollmentId: raw.enrollmentId || enrId,
        problemId: raw.problemId || probId,
        visible: Boolean(raw.visible ?? visible)
      }
    };
  }

  async function setProblemDeadline({ workspaceId, problemId, dueAt, signal } = {}) {
    const wsId = assertUuid(workspaceId);
    const probId = assertUuid(problemId);
    const iso = dueAt === null || dueAt === '' ? null : assertOptionalIsoDate(dueAt);
    if (iso === undefined) throw new CloudError('invalid_request');
    const res = await api.request('PUT', `/v1/workspaces/${wsId}/publication/deadlines/${probId}`, {
      body: { dueAt: iso },
      signal
    });
    const raw = res.data || {};
    return {
      deadline: {
        problemId: raw.problemId || probId,
        dueAt: raw.dueAt ?? iso
      }
    };
  }

  return {
    createSnapshot,
    listSnapshots,
    getPublication,
    getPublishedLessonSelection,
    patchPublication,
    publishWorkspace,
    unpublishWorkspace,
    issueJoinCode,
    revokeJoinCode,
    listEnrollments,
    updateEnrollment,
    setProblemVisibility,
    setProblemDeadline
  };
}

module.exports = {
  createPublishClient,
  revisionOrNull,
  normalizeLessonIds,
  sanitizePublication,
  sanitizeSnapshot,
  sanitizeEnrollment,
  ENROLLMENT_STATUSES,
  TEACHER_ENROLLMENT_ACTIONS
};

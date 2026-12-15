'use strict';
// Main-process HTTP client for student enrollment and lesson download endpoints
// (docs/backend/PUBLICATION_ENROLLMENT_API_CONTRACT.md 1.2, 2.3).
const { createHash, randomUUID } = require('node:crypto');
const { CloudError } = require('../errors.cjs');
const { normalizeLanguages } = require('../../../core/lecture-languages.cjs');

const JOIN_CODE_RE = /^[0-9]{6}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPAQUE_ID_RE = /^[A-Za-z0-9_-]{1,200}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const MAX_OBJECT_BYTES = 25_000_000;

function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function normalizeJoinCode(code) {
  const clean = String(code ?? '').trim();
  if (!JOIN_CODE_RE.test(clean)) {
    throw new CloudError('invalid_request', { message: '6자리 숫자 입장 코드를 입력하세요.' });
  }
  return clean;
}

function assertUuid(value, message = '수강 ID 형식이 올바르지 않습니다.') {
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw new CloudError('invalid_request', { message });
  }
  return value;
}

function sanitizeEnrollment(raw) {
  if (!raw || typeof raw !== 'object') throw new CloudError('invalid_response');
  const id = assertUuid(raw.id, '서버 응답의 수강 정보가 올바르지 않습니다.');
  const workspaceId = assertUuid(raw.workspaceId, '서버 응답의 워크스페이스 정보가 올바르지 않습니다.');
  return {
    id,
    workspaceId,
    lessonTitle: typeof raw.lessonTitle === 'string' ? raw.lessonTitle.slice(0, 200) : '온라인 수업',
    status: typeof raw.status === 'string' ? raw.status : 'pending',
    isLive: raw.isLive === true,
    approvalRequired: raw.approvalRequired === true,
    snapshotId: typeof raw.snapshotId === 'string' && UUID_RE.test(raw.snapshotId) ? raw.snapshotId : null,
    versionNumber: Number.isSafeInteger(raw.versionNumber) && raw.versionNumber > 0 ? raw.versionNumber : null,
    requestedAt: typeof raw.requestedAt === 'string' ? raw.requestedAt : null,
    approvedAt: typeof raw.approvedAt === 'string' ? raw.approvedAt : null,
    updatedAt: typeof (raw.statusChangedAt ?? raw.updatedAt) === 'string' ? (raw.statusChangedAt ?? raw.updatedAt) : null,
    languages: normalizeLanguages(raw.languages)
  };
}

function createEnrollmentClient({ api, uuid = randomUUID } = {}) {
  if (!api) throw new TypeError('api client is required');

  async function joinByCode({ code, idempotencyKey = uuid(), signal } = {}) {
    const cleanCode = normalizeJoinCode(code);
    const res = await api.request('POST', '/v1/enrollments:join', {
      body: { code: cleanCode },
      idempotencyKey,
      signal
    });
    return sanitizeEnrollment(res.data);
  }

  async function listMyEnrollments({ cursor, limit, signal } = {}) {
    const params = new URLSearchParams();
    if (limit !== undefined && limit !== null) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new CloudError('invalid_request');
      }
      params.set('limit', String(limit));
    }
    if (cursor !== undefined && cursor !== null && String(cursor) !== '') {
      if (typeof cursor !== 'string' || cursor.length > 200) throw new CloudError('invalid_request');
      params.set('cursor', cursor);
    }
    const qs = params.toString();
    const res = await api.request('GET', `/v1/enrollments${qs ? `?${qs}` : ''}`, { signal });
    const rawItems = Array.isArray(res.data) ? res.data : [];
    const items = rawItems.map(sanitizeEnrollment);
    const page = res.page && typeof res.page === 'object'
      ? { nextCursor: res.page.nextCursor ?? null, hasMore: res.page.hasMore === true }
      : { nextCursor: null, hasMore: false };
    return { items, page };
  }

  async function withdrawEnrollment({ enrollmentId, idempotencyKey = uuid(), signal } = {}) {
    const id = assertUuid(enrollmentId);
    const res = await api.request('POST', `/v1/enrollments/${encodeURIComponent(id)}:withdraw`, {
      idempotencyKey,
      signal
    });
    return sanitizeEnrollment(res.data);
  }

  async function getStudentLesson({ enrollmentId, signal } = {}) {
    const id = assertUuid(enrollmentId);
    const res = await api.request('GET', `/v1/enrollments/${encodeURIComponent(id)}/lesson`, { signal });
    const data = res.data;
    if (!data || typeof data !== 'object'
      || !UUID_RE.test(data.enrollmentId || '')
      || !UUID_RE.test(data.snapshotId || '')
      || !OPAQUE_ID_RE.test(data.manifestObjectId || '')
      || !SHA256_RE.test(String(data.manifestSha256 || '').toLowerCase())
      || !Array.isArray(data.problems)) {
      throw new CloudError('invalid_response');
    }
    return {
      lesson: {
        enrollmentId: data.enrollmentId,
        snapshotId: data.snapshotId,
        versionNumber: Number.isSafeInteger(data.versionNumber) && data.versionNumber > 0 ? data.versionNumber : 1,
        manifestObjectId: data.manifestObjectId,
        manifestSha256: String(data.manifestSha256).toLowerCase(),
        problems: data.problems.map(item => ({
          problemId: String(item.problemId || ''),
          visible: item.visible !== false,
          dueAt: typeof item.dueAt === 'string' ? item.dueAt : null,
          ...(Number.isSafeInteger(item.attemptLimit) && item.attemptLimit >= 0 ? { attemptLimit: item.attemptLimit } : {})
        }))
      },
      etag: res.etag || null
    };
  }

  async function downloadObject({ objectId, expectedSha256 = null, signal, onProgress } = {}) {
    if (typeof objectId !== 'string' || !OPAQUE_ID_RE.test(objectId)) {
      throw new CloudError('invalid_request');
    }
    if (expectedSha256 !== null && (typeof expectedSha256 !== 'string' || !SHA256_RE.test(expectedSha256.toLowerCase()))) {
      throw new CloudError('invalid_request');
    }
    const res = await api.downloadBinary(`/v1/storage/objects/${encodeURIComponent(objectId)}`, {
      signal,
      onProgress,
      maxBytes: MAX_OBJECT_BYTES
    });
    const actualSha256 = sha256Hex(res.buffer);
    if (expectedSha256 && actualSha256 !== expectedSha256.toLowerCase()) {
      throw new CloudError('integrity_mismatch');
    }
    const etagHash = typeof res.etag === 'string' ? res.etag.replace(/^"|"$/g, '').trim().toLowerCase() : '';
    if (SHA256_RE.test(etagHash) && actualSha256 !== etagHash) {
      throw new CloudError('integrity_mismatch');
    }
    return { buffer: res.buffer, sha256: actualSha256, sizeBytes: res.buffer.length, etag: res.etag };
  }

  return {
    joinByCode,
    listMyEnrollments,
    withdrawEnrollment,
    getStudentLesson,
    downloadObject
  };
}

module.exports = {
  createEnrollmentClient,
  normalizeJoinCode,
  sanitizeEnrollment,
  sha256Hex,
  JOIN_CODE_RE,
  UUID_RE,
  OPAQUE_ID_RE,
  SHA256_RE,
  MAX_OBJECT_BYTES
};

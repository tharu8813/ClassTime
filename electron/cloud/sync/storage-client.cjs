'use strict';
// R2 storage client via ClassTime API Worker (docs/backend/STORAGE_ARCHITECTURE.md, API_CONTRACT.md 2.7).
const { createHash, randomUUID } = require('node:crypto');
const { CloudError } = require('../errors.cjs');

const LIMITS = Object.freeze({
  maxObjectBytes: 25_000_000,
  maxFileBytes: 10_000_000,
  maxManifestEntries: 5_000
});

const PURPOSES = new Set([
  'workspace_file', 'private_material', 'test', 'library',
  'publication_student', 'publication_private', 'student_draft',
  'submission', 'grading', 'workspace_version', 'student_version',
  'backup', 'attachment', 'organization_logo'
]);

const OPAQUE_ID = /^[A-Za-z0-9_-]{1,200}$/;
const SHA256_HEX = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function validateScope(scope) {
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) throw new CloudError('invalid_request');
  const out = {};
  for (const key of ['workspaceId', 'enrollmentId', 'problemId', 'organizationId']) {
    if (scope[key] !== undefined) {
      if (typeof scope[key] !== 'string' || !UUID.test(scope[key])) throw new CloudError('invalid_request');
      out[key] = scope[key];
    }
  }
  return out;
}

function createStorageClient({ api, uuid = randomUUID } = {}) {
  if (!api) throw new TypeError('api client is required');
  // In-memory dedup cache: `${scopeKey}:${purpose}:${sha256}` -> objectId
  const knownObjects = new Map();

  function scopeKey(scope) {
    return `${scope.workspaceId || ''}:${scope.enrollmentId || ''}:${scope.problemId || ''}:${scope.organizationId || ''}`;
  }

  async function reserveUpload({ purpose, sizeBytes, sha256, scope, idempotencyKey = uuid(), signal } = {}) {
    if (!PURPOSES.has(purpose)) throw new CloudError('invalid_request');
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) throw new CloudError('invalid_request');
    if (sizeBytes > LIMITS.maxObjectBytes) throw new CloudError('file_too_large');
    if (typeof sha256 !== 'string' || !SHA256_HEX.test(sha256)) throw new CloudError('invalid_request');
    const cleanScope = validateScope(scope);
    const result = await api.request('POST', '/v1/storage/uploads', {
      body: { purpose, sizeBytes, sha256, scope: cleanScope },
      idempotencyKey,
      signal
    });
    return result.data;
  }

  async function uploadBody({ uploadId, buffer, signal, onProgress } = {}) {
    if (typeof uploadId !== 'string' || !OPAQUE_ID.test(uploadId)) throw new CloudError('invalid_request');
    const payload = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
    if (payload.length > LIMITS.maxObjectBytes) throw new CloudError('file_too_large');
    const result = await api.uploadBinary(`/v1/storage/uploads/${encodeURIComponent(uploadId)}`, payload, {
      contentType: 'application/octet-stream',
      signal,
      onProgress
    });
    return result.data;
  }

  async function uploadBlob({ purpose, buffer, scope, signal, onProgress, skipDedup = false } = {}) {
    const payload = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
    if (payload.length > LIMITS.maxObjectBytes) throw new CloudError('file_too_large');
    const sha256 = sha256Hex(payload);
    const cleanScope = validateScope(scope);
    const dedupKey = `${scopeKey(cleanScope)}:${purpose}:${sha256}`;
    if (!skipDedup && knownObjects.has(dedupKey)) {
      const objectId = knownObjects.get(dedupKey);
      onProgress?.({ loaded: payload.length, total: payload.length });
      return { objectId, sha256, sizeBytes: payload.length, status: 'ready', alreadyStored: true };
    }
    let reservation = await reserveUpload({ purpose, sizeBytes: payload.length, sha256, scope: cleanScope, signal });
    if (reservation?.alreadyStored) {
      const objectId = reservation.objectId || reservation.uploadId;
      if (objectId) knownObjects.set(dedupKey, objectId);
      onProgress?.({ loaded: payload.length, total: payload.length });
      return { objectId, sha256, sizeBytes: payload.length, status: 'ready', alreadyStored: true };
    }
    try {
      const stored = await uploadBody({ uploadId: reservation.uploadId, buffer: payload, signal, onProgress });
      if (stored?.sha256 && stored.sha256 !== sha256) throw new CloudError('integrity_mismatch');
      if (stored?.objectId) knownObjects.set(dedupKey, stored.objectId);
      return { ...stored, sha256, sizeBytes: payload.length, alreadyStored: false };
    } catch (error) {
      // Expired reservation (410): reserve once more and retry PUT.
      if (error instanceof CloudError && error.code === 'gone') {
        reservation = await reserveUpload({ purpose, sizeBytes: payload.length, sha256, scope: cleanScope, signal });
        if (reservation?.alreadyStored) {
          const objectId = reservation.objectId || reservation.uploadId;
          if (objectId) knownObjects.set(dedupKey, objectId);
          return { objectId, sha256, sizeBytes: payload.length, status: 'ready', alreadyStored: true };
        }
        const stored = await uploadBody({ uploadId: reservation.uploadId, buffer: payload, signal, onProgress });
        if (stored?.sha256 && stored.sha256 !== sha256) throw new CloudError('integrity_mismatch');
        if (stored?.objectId) knownObjects.set(dedupKey, stored.objectId);
        return { ...stored, sha256, sizeBytes: payload.length, alreadyStored: false };
      }
      throw error;
    }
  }

  async function downloadBlob({ objectId, expectedSha256 = null, signal, onProgress } = {}) {
    if (typeof objectId !== 'string' || !OPAQUE_ID.test(objectId)) throw new CloudError('invalid_request');
    const result = await api.downloadBinary(`/v1/storage/objects/${encodeURIComponent(objectId)}`, {
      signal,
      onProgress,
      maxBytes: LIMITS.maxObjectBytes
    });
    const actualSha256 = sha256Hex(result.buffer);
    if (expectedSha256 && actualSha256 !== expectedSha256) throw new CloudError('integrity_mismatch');
    const etagHash = typeof result.etag === 'string' ? result.etag.replace(/^"|"$/g, '').trim().toLowerCase() : '';
    if (SHA256_HEX.test(etagHash) && actualSha256 !== etagHash) throw new CloudError('integrity_mismatch');
    return { buffer: result.buffer, sha256: actualSha256, sizeBytes: result.buffer.length, etag: result.etag };
  }

  async function deleteObject({ objectId, signal } = {}) {
    if (typeof objectId !== 'string' || !OPAQUE_ID.test(objectId)) throw new CloudError('invalid_request');
    const result = await api.request('DELETE', `/v1/storage/objects/${encodeURIComponent(objectId)}`, { signal });
    return result.data;
  }

  async function getStorageUsage({ signal } = {}) {
    const result = await api.request('GET', '/v1/storage/usage', { signal });
    return result.data;
  }

  function clearKnownObjects() { knownObjects.clear(); }

  return { reserveUpload, uploadBody, uploadBlob, downloadBlob, deleteObject, getStorageUsage, clearKnownObjects };
}

module.exports = { createStorageClient, sha256Hex, LIMITS, PURPOSES };

'use strict';
// Teacher-only cloud:publish-* IPC handlers (electron/ipc-security.cjs enforces teacher boundary).
const { CloudError, toPublicError } = require('../errors.cjs');
const { createCloudPublishService, extractIssue } = require('./service.cjs');
const { normalizeLessonIds } = require('./client.cjs');
const { normalizeLocalLessonIds } = require('./lesson-index.cjs');

const PUBLISH_CLOUD_CHANNELS = Object.freeze([
  'cloud:publish-status',
  'cloud:publish-lesson-selection',
  'cloud:publish-local-selection',
  'cloud:publish-validate',
  'cloud:publish-publish',
  'cloud:publish-unpublish',
  'cloud:publish-settings',
  'cloud:publish-snapshots',
  'cloud:publish-join-code-issue',
  'cloud:publish-join-code-revoke',
  'cloud:publish-enrollments',
  'cloud:publish-enrollment-update',
  'cloud:publish-visibility-set',
  'cloud:publish-deadline-set'
]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const plainObject = value => value === undefined || value === null ||
  (typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype);

function assertKeys(payload, allowed) {
  if (!plainObject(payload)) throw new CloudError('invalid_request');
  if (payload && Object.keys(payload).some(k => !allowed.includes(k))) throw new CloudError('invalid_request');
}

function assertUuid(value) {
  if (typeof value !== 'string' || !UUID.test(value)) throw new CloudError('invalid_request');
  return value;
}

function failure(error) {
  if (error instanceof CloudError) {
    const pub = toPublicError(error);
    const issue = extractIssue(error);
    if (issue) pub.issue = issue;
    return { ok: false, error: pub };
  }
  if (error && typeof error.message === 'string' && error.message.length <= 200 && !/[\u0000-\u001f<>]/.test(error.message)) {
    return { ok: false, error: { code: 'invalid_request', message: error.message } };
  }
  return { ok: false, error: toPublicError(error) };
}

function registerCloudPublishHandlers(ipc, {
  service = null,
  api = null,
  auth = null,
  syncEngine = null,
  workspaceApi = null,
  onEvent = () => {},
  log = () => {}
} = {}) {
  const svc = service || createCloudPublishService({ api, auth, syncEngine, workspaceApi, onEvent, log });

  ipc.handle('cloud:publish-status', async (_e, payload) => {
    try {
      assertKeys(payload, ['cloudWorkspaceId']);
      return { ok: true, ...(await svc.getStatus({ cloudWorkspaceId: assertUuid(payload?.cloudWorkspaceId) })) };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:publish-lesson-selection', async (_e, payload) => {
    try {
      assertKeys(payload, ['cloudWorkspaceId']);
      return { ok: true, ...(await svc.getLessonSelection({ cloudWorkspaceId: assertUuid(payload?.cloudWorkspaceId) })) };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:publish-local-selection', async (_e, payload) => {
    try {
      assertKeys(payload, ['cloudWorkspaceId', 'localLessonIds', 'expectedDraftRevision', 'expectedLocalRevision', 'expectedSettingsRevision']);
      const cloudWorkspaceId = assertUuid(payload?.cloudWorkspaceId);
      const localLessonIds = normalizeLocalLessonIds(payload?.localLessonIds);
      const { expectedDraftRevision, expectedLocalRevision, expectedSettingsRevision } = payload;
      for (const revision of [expectedDraftRevision, expectedLocalRevision, expectedSettingsRevision]) {
        if (!Number.isSafeInteger(revision) || revision < 1) throw new CloudError('precondition_failed');
      }
      return { ok: true, ...(await svc.publishLocalSelection({
        cloudWorkspaceId, localLessonIds, expectedDraftRevision, expectedLocalRevision, expectedSettingsRevision
      })) };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:publish-validate', async (_e, payload) => {
    try {
      assertKeys(payload, ['cloudWorkspaceId']);
      const cloudWorkspaceId = payload?.cloudWorkspaceId !== undefined && payload?.cloudWorkspaceId !== null
        ? assertUuid(payload.cloudWorkspaceId)
        : null;
      return { ok: true, ...(await svc.validate({ cloudWorkspaceId })) };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:publish-publish', async (_e, payload) => {
    try {
      assertKeys(payload, ['cloudWorkspaceId', 'createSnapshot', 'snapshotId', 'lessonIds', 'expectedSettingsRevision', 'approvalRequired', 'joinEnabled', 'scheduledStartAt', 'scheduledEndAt']);
      const lessonIds = payload?.lessonIds === undefined ? undefined : normalizeLessonIds(payload.lessonIds);
      if (lessonIds !== undefined && ((payload.createSnapshot !== undefined && payload.createSnapshot !== true) || payload.snapshotId != null)) {
        throw new CloudError('invalid_request');
      }
      const expectedSettingsRevision = payload?.expectedSettingsRevision;
      if (expectedSettingsRevision !== undefined && (!Number.isSafeInteger(expectedSettingsRevision) || expectedSettingsRevision < 1)) {
        throw new CloudError('invalid_request');
      }
      if (lessonIds !== undefined && expectedSettingsRevision === undefined) throw new CloudError('precondition_failed');
      return {
        ok: true,
        ...(await svc.publish({
          cloudWorkspaceId: assertUuid(payload?.cloudWorkspaceId),
          createSnapshot: payload?.createSnapshot,
          ...(lessonIds !== undefined ? { lessonIds } : {}),
          ...(expectedSettingsRevision !== undefined ? { expectedSettingsRevision } : {}),
          snapshotId: payload?.snapshotId !== undefined && payload?.snapshotId !== null ? assertUuid(payload.snapshotId) : undefined,
          approvalRequired: payload?.approvalRequired,
          joinEnabled: payload?.joinEnabled,
          scheduledStartAt: payload?.scheduledStartAt,
          scheduledEndAt: payload?.scheduledEndAt
        }))
      };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:publish-unpublish', async (_e, payload) => {
    try {
      assertKeys(payload, ['cloudWorkspaceId']);
      return { ok: true, ...(await svc.unpublish({ cloudWorkspaceId: assertUuid(payload?.cloudWorkspaceId) })) };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:publish-settings', async (_e, payload) => {
    try {
      assertKeys(payload, ['cloudWorkspaceId', 'approvalRequired', 'joinEnabled', 'scheduledStartAt', 'scheduledEndAt']);
      return {
        ok: true,
        ...(await svc.updateSettings({
          cloudWorkspaceId: assertUuid(payload?.cloudWorkspaceId),
          approvalRequired: payload?.approvalRequired,
          joinEnabled: payload?.joinEnabled,
          scheduledStartAt: payload?.scheduledStartAt,
          scheduledEndAt: payload?.scheduledEndAt
        }))
      };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:publish-snapshots', async (_e, payload) => {
    try {
      assertKeys(payload, ['cloudWorkspaceId', 'cursor', 'limit']);
      return {
        ok: true,
        ...(await svc.listSnapshots({
          cloudWorkspaceId: assertUuid(payload?.cloudWorkspaceId),
          cursor: payload?.cursor,
          limit: payload?.limit
        }))
      };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:publish-join-code-issue', async (_e, payload) => {
    try {
      assertKeys(payload, ['cloudWorkspaceId', 'expiresAt', 'revokeExisting']);
      return {
        ok: true,
        ...(await svc.issueJoinCode({
          cloudWorkspaceId: assertUuid(payload?.cloudWorkspaceId),
          expiresAt: payload?.expiresAt,
          revokeExisting: payload?.revokeExisting
        }))
      };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:publish-join-code-revoke', async (_e, payload) => {
    try {
      assertKeys(payload, ['cloudWorkspaceId', 'joinCodeId']);
      return {
        ok: true,
        ...(await svc.revokeJoinCode({
          cloudWorkspaceId: assertUuid(payload?.cloudWorkspaceId),
          joinCodeId: assertUuid(payload?.joinCodeId)
        }))
      };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:publish-enrollments', async (_e, payload) => {
    try {
      assertKeys(payload, ['cloudWorkspaceId', 'status', 'cursor', 'limit']);
      return {
        ok: true,
        ...(await svc.listEnrollments({
          cloudWorkspaceId: assertUuid(payload?.cloudWorkspaceId),
          status: payload?.status,
          cursor: payload?.cursor,
          limit: payload?.limit
        }))
      };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:publish-enrollment-update', async (_e, payload) => {
    try {
      assertKeys(payload, ['cloudWorkspaceId', 'enrollmentId', 'status']);
      return {
        ok: true,
        ...(await svc.updateEnrollment({
          cloudWorkspaceId: assertUuid(payload?.cloudWorkspaceId),
          enrollmentId: assertUuid(payload?.enrollmentId),
          status: payload?.status
        }))
      };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:publish-visibility-set', async (_e, payload) => {
    try {
      assertKeys(payload, ['cloudWorkspaceId', 'enrollmentId', 'problemId', 'visible']);
      return {
        ok: true,
        ...(await svc.setProblemVisibility({
          cloudWorkspaceId: assertUuid(payload?.cloudWorkspaceId),
          enrollmentId: assertUuid(payload?.enrollmentId),
          problemId: assertUuid(payload?.problemId),
          visible: payload?.visible
        }))
      };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:publish-deadline-set', async (_e, payload) => {
    try {
      assertKeys(payload, ['cloudWorkspaceId', 'problemId', 'dueAt']);
      return {
        ok: true,
        ...(await svc.setProblemDeadline({
          cloudWorkspaceId: assertUuid(payload?.cloudWorkspaceId),
          problemId: assertUuid(payload?.problemId),
          dueAt: payload?.dueAt
        }))
      };
    } catch (error) { return failure(error); }
  });
}

module.exports = { PUBLISH_CLOUD_CHANNELS, registerCloudPublishHandlers };

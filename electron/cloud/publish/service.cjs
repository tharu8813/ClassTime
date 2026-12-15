'use strict';
// Orchestration service for ClassTime Editor online publication, join codes, and enrollment management.
const { CloudError } = require('../errors.cjs');
const { createPublishClient, revisionOrNull, normalizeLessonIds } = require('./client.cjs');
const { validateWorkspaceFile } = require('./validate.cjs');
const { loadLessonIndex, normalizeLocalLessonIds } = require('./lesson-index.cjs');

function extractIssue(error) {
  const details = error?.details;
  if (Array.isArray(details)) {
    const first = details.find(item => item && typeof item.issue === 'string' && item.issue);
    return first ? first.issue : null;
  }
  if (details && typeof details === 'object' && typeof details.issue === 'string' && details.issue) {
    return details.issue;
  }
  return null;
}

function createCloudPublishService({
  api,
  auth,
  syncEngine = null,
  workspaceApi = null,
  onEvent = () => {},
  log = () => {}
} = {}) {
  const client = api ? createPublishClient({ api }) : null;
  const etagCache = new Map(); // cloudWorkspaceId -> etag

  function requireClient() {
    if (!client) throw new CloudError('not_configured');
    const accountId = auth?.getAccountId?.();
    if (!accountId) throw new CloudError('unauthorized');
    return client;
  }

  function emit(type, payload = {}) {
    try {
      onEvent({ type, at: new Date().toISOString(), ...payload });
    } catch {
      /* event listeners must never break service calls */
    }
  }

  function emitError(cloudWorkspaceId, error) {
    const issue = extractIssue(error);
    emit('publish_error', {
      cloudWorkspaceId: cloudWorkspaceId || null,
      code: error?.code || 'internal',
      ...(issue ? { issue } : {})
    });
  }

  function openFilename() {
    try {
      return workspaceApi?.hasOpenWorkspace?.() ? workspaceApi.getFilename() : null;
    } catch {
      return null;
    }
  }

  function readSyncInfo(cloudWorkspaceId) {
    const filename = openFilename();
    if (!filename || !syncEngine?.getStatus) return null;
    try {
      const st = syncEngine.getStatus(filename);
      if (st?.linked && st.cloudWorkspaceId === cloudWorkspaceId) return st;
    } catch {
      /* ignore local read errors when querying remote publication */
    }
    return null;
  }

  function enrichPublication(pub, cloudWorkspaceId) {
    const syncInfo = readSyncInfo(cloudWorkspaceId);
    const currentDraftRevision = revisionOrNull(pub?.currentDraftRevision) ?? revisionOrNull(syncInfo?.lastSyncedRevision);
    const publishedDraftRevision = revisionOrNull(pub?.publishedDraftRevision);

    let hasUnpublishedChanges = false;
    if (syncInfo?.hasLocalChanges) {
      hasUnpublishedChanges = true;
    } else if (
      currentDraftRevision !== null &&
      publishedDraftRevision !== null &&
      currentDraftRevision > publishedDraftRevision
    ) {
      hasUnpublishedChanges = true;
    } else if (currentDraftRevision !== null && publishedDraftRevision === null && pub?.snapshotId === null) {
      hasUnpublishedChanges = true;
    }

    return {
      ...pub,
      workspaceId: pub?.workspaceId || cloudWorkspaceId,
      currentDraftRevision,
      publishedDraftRevision,
      hasUnpublishedChanges
    };
  }

  function cacheEtag(cloudWorkspaceId, etag) {
    if (cloudWorkspaceId && etag) etagCache.set(cloudWorkspaceId, etag);
  }

  async function ensureEtag(cloudWorkspaceId) {
    const cached = etagCache.get(cloudWorkspaceId);
    if (cached) return cached;
    const res = await requireClient().getPublication({ workspaceId: cloudWorkspaceId });
    cacheEtag(cloudWorkspaceId, res.etag);
    return res.etag || null;
  }

  async function getStatus({ cloudWorkspaceId } = {}) {
    const c = requireClient();
    try {
      const res = await c.getPublication({ workspaceId: cloudWorkspaceId });
      cacheEtag(cloudWorkspaceId, res.etag);
      return { publication: enrichPublication(res.publication, cloudWorkspaceId) };
    } catch (error) {
      emitError(cloudWorkspaceId, error);
      throw error;
    }
  }

  async function readLessonSelection({ cloudWorkspaceId } = {}) {
    const c = requireClient();
    const accountId = auth.getAccountId();
    const filename = openFilename();
    const initial = readSyncInfo(cloudWorkspaceId);
    function assertCleanLink(info) {
      if (!info || !filename) throw new CloudError('workspace_not_linked');
      if (info.accountMismatch) throw new CloudError('account_mismatch');
      if (info.hasConflict) throw new CloudError('conflict_unresolved');
      if (info.hasLocalChanges || !Number.isSafeInteger(info.lastSyncedRevision) || info.lastSyncedRevision < 1) {
        throw new CloudError('precondition_failed');
      }
    }
    assertCleanLink(initial);
    const draftRevision = initial.lastSyncedRevision;
    const selected = await c.getPublishedLessonSelection({ workspaceId: cloudWorkspaceId });
    const index = await loadLessonIndex(api, { workspaceId: cloudWorkspaceId, expectedDraftRevision: draftRevision });
    // Recheck publication pointer after reading draft, never adopt a newer settings revision implicitly.
    const latest = await c.getPublication({ workspaceId: cloudWorkspaceId });
    const pub = latest.publication;
    if (pub?.workspaceId?.toLowerCase() !== selected.workspaceId
      || (pub.snapshotId?.toLowerCase() ?? null) !== selected.snapshotId
      || pub.revision !== selected.settingsRevision || pub.currentDraftRevision !== draftRevision
      || pub.publishedDraftRevision !== selected.sourceDraftRevision) throw new CloudError('revision_conflict');
    function assertCurrent() {
      if (auth.getAccountId() !== accountId || openFilename() !== filename) throw new CloudError('conflict_unresolved');
      const final = readSyncInfo(cloudWorkspaceId);
      assertCleanLink(final);
      if (final.lastSyncedRevision !== draftRevision || final.localRevision !== initial.localRevision) {
        throw new CloudError('revision_conflict');
      }
    }
    assertCurrent();
    const restored = index.restorePublishedSelection(selected.lessonIds);
    return { selection: { ...selected, draftRevision, localRevision: initial.localRevision, ...restored },
      index, assertCurrent, filename, publication: pub };
  }

  async function getLessonSelection(params) {
    const { selection } = await readLessonSelection(params);
    return { selection };
  }

  async function publishLocalSelection({ cloudWorkspaceId, localLessonIds, expectedDraftRevision,
    expectedLocalRevision, expectedSettingsRevision } = {}) {
    const ids = normalizeLocalLessonIds(localLessonIds);
    for (const revision of [expectedDraftRevision, expectedLocalRevision, expectedSettingsRevision]) {
      if (!Number.isSafeInteger(revision) || revision < 1) throw new CloudError('precondition_failed');
    }
    const context = await readLessonSelection({ cloudWorkspaceId });
    const { selection, index, publication } = context;
    if (selection.draftRevision !== expectedDraftRevision || selection.localRevision !== expectedLocalRevision
      || selection.settingsRevision !== expectedSettingsRevision) throw new CloudError('revision_conflict');
    if (!selection.complete) throw new CloudError('state_conflict', {
      details: [{ issue: 'published_selection_incomplete' }]
    });
    if (publication.status === 'scheduled' || publication.scheduledStartAt || publication.scheduledEndAt) {
      throw new CloudError('state_conflict', { details: [{ issue: 'publication_schedule_present' }] });
    }
    const lessonIds = index.resolveLocalSelection(ids);
    const validation = validateWorkspaceFile(context.filename, { lessonIds: ids });
    if (!validation.valid) throw new CloudError('invalid_request', {
      message: '선택한 수업의 게시 준비 상태를 확인해 주세요.',
      details: [{ issue: 'selected_lessons_invalid' }]
    });
    context.assertCurrent();
    return publish({ cloudWorkspaceId, lessonIds, expectedSettingsRevision, selectionContext: context });
  }

  async function validate({ cloudWorkspaceId } = {}) {
    const filename = openFilename();
    if (!filename) {
      return {
        valid: false,
        issues: [{ level: 'error', message: '먼저 워크스페이스를 열어 주세요.' }],
        summary: { lessonsCount: 0, problemsCount: 0, hiddenTestsCount: 0 }
      };
    }
    const result = validateWorkspaceFile(filename);
    if (cloudWorkspaceId) {
      const syncInfo = readSyncInfo(cloudWorkspaceId);
      if (syncInfo?.hasConflict) {
        result.issues.unshift({
          level: 'error',
          message: '다른 곳에서 고친 내용이 있습니다. 먼저 어느 내용을 쓸지 고른 뒤 게시하세요.'
        });
        result.valid = false;
      }
    }
    return result;
  }

  async function publish({
    cloudWorkspaceId,
    createSnapshot = true,
    snapshotId,
    lessonIds,
    expectedSettingsRevision,
    selectionContext,
    approvalRequired,
    joinEnabled,
    scheduledStartAt,
    scheduledEndAt
  } = {}) {
    const c = requireClient();
    try {
      const selection = lessonIds === undefined ? undefined : normalizeLessonIds(lessonIds);
      if (selection !== undefined && (createSnapshot !== true || snapshotId != null)) {
        throw new CloudError('invalid_request');
      }
      // Use the revision observed before the teacher edited the selection, not a newer fetched value.
      if (expectedSettingsRevision !== undefined && (!Number.isSafeInteger(expectedSettingsRevision) || expectedSettingsRevision < 1)) {
        throw new CloudError('invalid_request');
      }
      if (selection !== undefined && expectedSettingsRevision === undefined) throw new CloudError('precondition_failed');
      const filename = openFilename();
      const syncInfo = readSyncInfo(cloudWorkspaceId);
      if (selection !== undefined && syncInfo?.hasConflict) throw new CloudError('conflict_unresolved');
      if (selection !== undefined && syncInfo?.hasLocalChanges && !syncEngine?.syncWorkspace) {
        throw new CloudError('precondition_failed');
      }
      let expectedDraftRevision = revisionOrNull(syncInfo?.lastSyncedRevision);
      if (selectionContext) {
        selectionContext.assertCurrent();
        expectedDraftRevision = selectionContext.selection.draftRevision;
      } else if (filename && syncInfo?.hasLocalChanges && syncEngine?.syncWorkspace) {
        log(`온라인 게시 전 로컬 변경 사항 동기화 시작: ${cloudWorkspaceId}`);
        const syncRes = await syncEngine.syncWorkspace({ filename });
        if (syncRes?.status === 'conflict') {
          throw new CloudError('conflict_unresolved');
        }
        // The successful sync response identifies the exact revision we just saved.
        // Never fetch and silently publish a potentially newer concurrent draft.
        expectedDraftRevision = revisionOrNull(syncRes?.draftRevision);
        if (expectedDraftRevision === null) throw new CloudError('precondition_failed');
      }

      let targetSnapshotId = snapshotId || null;
      let createdSnapshot = null;
      if (!targetSnapshotId && createSnapshot !== false) {
        if (expectedDraftRevision === null) {
          const pubDetail = await c.getPublication({ workspaceId: cloudWorkspaceId });
          cacheEtag(cloudWorkspaceId, pubDetail.etag);
          expectedDraftRevision = revisionOrNull(pubDetail.publication?.currentDraftRevision);
        }
        if (expectedDraftRevision === null) throw new CloudError('precondition_failed');
        const snapRes = await c.createSnapshot({
          workspaceId: cloudWorkspaceId,
          ifMatch: String(expectedDraftRevision),
          ...(selection !== undefined ? { lessonIds: selection } : {})
        });
        createdSnapshot = snapRes.snapshot;
        targetSnapshotId = createdSnapshot?.id || null;
        emit('snapshot_created', {
          cloudWorkspaceId,
          snapshotId: targetSnapshotId,
          versionNumber: createdSnapshot?.versionNumber ?? null
        });
      }

      if (selectionContext) selectionContext.assertCurrent();
      const pubRes = await c.publishWorkspace({
        workspaceId: cloudWorkspaceId,
        snapshotId: targetSnapshotId || undefined,
        ...(expectedSettingsRevision !== undefined ? { expectedSettingsRevision } : {}),
        approvalRequired,
        joinEnabled,
        scheduledStartAt,
        scheduledEndAt
      });
      cacheEtag(cloudWorkspaceId, pubRes.etag);
      const publication = enrichPublication(pubRes.publication, cloudWorkspaceId);
      emit('published', {
        cloudWorkspaceId,
        snapshotId: publication.snapshotId,
        status: publication.status,
        isLive: publication.isLive
      });
      return {
        publication,
        ...(createdSnapshot ? { snapshot: createdSnapshot } : {})
      };
    } catch (error) {
      emitError(cloudWorkspaceId, error);
      throw error;
    }
  }

  async function unpublish({ cloudWorkspaceId } = {}) {
    const c = requireClient();
    try {
      const res = await c.unpublishWorkspace({ workspaceId: cloudWorkspaceId });
      cacheEtag(cloudWorkspaceId, res.etag);
      const publication = enrichPublication(res.publication, cloudWorkspaceId);
      emit('unpublished', { cloudWorkspaceId, status: publication.status });
      return { publication };
    } catch (error) {
      emitError(cloudWorkspaceId, error);
      throw error;
    }
  }

  async function updateSettings({
    cloudWorkspaceId,
    approvalRequired,
    joinEnabled,
    scheduledStartAt,
    scheduledEndAt
  } = {}) {
    const c = requireClient();
    try {
      const ifMatch = await ensureEtag(cloudWorkspaceId);
      const res = await c.patchPublication({
        workspaceId: cloudWorkspaceId,
        approvalRequired,
        joinEnabled,
        scheduledStartAt,
        scheduledEndAt,
        ifMatch
      });
      cacheEtag(cloudWorkspaceId, res.etag);
      return { publication: enrichPublication(res.publication, cloudWorkspaceId) };
    } catch (error) {
      if (error instanceof CloudError && error.code === 'precondition_failed') {
        etagCache.delete(cloudWorkspaceId);
      }
      emitError(cloudWorkspaceId, error);
      throw error;
    }
  }

  async function listSnapshots({ cloudWorkspaceId, cursor, limit } = {}) {
    const c = requireClient();
    return c.listSnapshots({ workspaceId: cloudWorkspaceId, cursor, limit });
  }

  async function issueJoinCode({ cloudWorkspaceId, expiresAt, revokeExisting } = {}) {
    const c = requireClient();
    try {
      const res = await c.issueJoinCode({ workspaceId: cloudWorkspaceId, expiresAt, revokeExisting });
      // Never emit the plain 6-digit code in events or logs.
      emit('join_code_issued', {
        cloudWorkspaceId,
        joinCodeId: res.joinCode.id,
        expiresAt: res.joinCode.expiresAt
      });
      return res;
    } catch (error) {
      emitError(cloudWorkspaceId, error);
      throw error;
    }
  }

  async function revokeJoinCode({ cloudWorkspaceId, joinCodeId } = {}) {
    const c = requireClient();
    try {
      const res = await c.revokeJoinCode({ workspaceId: cloudWorkspaceId, joinCodeId });
      emit('join_code_revoked', { cloudWorkspaceId, joinCodeId });
      return res;
    } catch (error) {
      emitError(cloudWorkspaceId, error);
      throw error;
    }
  }

  async function listEnrollments({ cloudWorkspaceId, status, cursor, limit } = {}) {
    const c = requireClient();
    return c.listEnrollments({ workspaceId: cloudWorkspaceId, status, cursor, limit });
  }

  async function updateEnrollment({ cloudWorkspaceId, enrollmentId, status } = {}) {
    const c = requireClient();
    try {
      const res = await c.updateEnrollment({ workspaceId: cloudWorkspaceId, enrollmentId, status });
      emit('enrollment_updated', {
        cloudWorkspaceId,
        enrollmentId,
        status: res.enrollment?.status || status
      });
      return res;
    } catch (error) {
      emitError(cloudWorkspaceId, error);
      throw error;
    }
  }

  async function setProblemVisibility({ cloudWorkspaceId, enrollmentId, problemId, visible } = {}) {
    const c = requireClient();
    return c.setProblemVisibility({ workspaceId: cloudWorkspaceId, enrollmentId, problemId, visible });
  }

  async function setProblemDeadline({ cloudWorkspaceId, problemId, dueAt } = {}) {
    const c = requireClient();
    return c.setProblemDeadline({ workspaceId: cloudWorkspaceId, problemId, dueAt });
  }

  return {
    getStatus,
    getLessonSelection,
    publishLocalSelection,
    validate,
    publish,
    unpublish,
    updateSettings,
    listSnapshots,
    issueJoinCode,
    revokeJoinCode,
    listEnrollments,
    updateEnrollment,
    setProblemVisibility,
    setProblemDeadline
  };
}

module.exports = { createCloudPublishService, extractIssue };

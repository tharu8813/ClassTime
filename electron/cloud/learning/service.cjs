'use strict';
// Orchestrates student online learning sync (autosave, multi-PC conflict resolution,
// offline idempotent queue, online submission + .classresult backup, history & announcements).
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const classtimeFile = require('../../../core/classtime-file.cjs');
const { createSubmission, readSubmission } = require('../../../core/submission.cjs');
const { writeAtomic } = require('../../../core/atomic-file.cjs');
const { CloudError } = require('../errors.cjs');
const { createEnrollmentCache } = require('../enrollment/cache.cjs');
const { createLearningClient, filterPublicTestResults, UUID_RE } = require('./client.cjs');
const {
  extractProblemPayload,
  uploadProblemManifest,
  downloadManifestWithFiles,
  applyManifestToSession,
  sha256Buffer
} = require('./manifest.cjs');
const { createLearningStore } = require('./queue.cjs');
const { createAutosaveScheduler, DEFAULT_IDLE_DEBOUNCE_MS, DEFAULT_MIN_INTERVAL_MS, DEFAULT_MAX_WAIT_MS } = require('./autosave.cjs');
const { createPresenceTracker } = require('./presence.cjs');

const OFFLINE_ERRORS = new Set([
  'network_unavailable',
  'network_timeout',
  'upstream_unavailable',
  'upstream_timeout',
  'maintenance'
]);

const RETRYABLE_QUEUE_ERRORS = new Set([
  ...OFFLINE_ERRORS,
  'rate_limited',
  'internal'
]);

const ACCESS_CHANGED_ERRORS = new Set([
  'gone',
  'forbidden',
  'not_found',
  'state_conflict',
  'publication_offline',
  'enrollment_blocked',
  'enrollment_withdrawn',
  'enrollment_pending'
]);

function hasLocalEditsAgainstStarter(problem, payload) {
  if (!problem || !payload) return false;
  const starterMap = new Map((problem.files || []).map(f => [f.id, String(f.content ?? '')]));
  if (Object.keys(payload.sourceEdits || {}).length > 0) return true;
  if ((payload.studentProject?.files?.length || 0) > 0 || (payload.studentProject?.folders?.length || 0) > 0) return true;
  if ((payload.quizAnswer?.values?.length || 0) > 0) return true;
  for (const f of payload.files || []) {
    if (f.origin === 'student' || f.origin === 'external') return true;
    if (starterMap.has(f.fileId) && f.content !== starterMap.get(f.fileId)) return true;
  }
  return false;
}

function hasUnsyncedContent(payload, localState) {
  return localState.lastContentFingerprint
    ? payload.contentFingerprint !== localState.lastContentFingerprint
    : hasLocalEditsAgainstStarter(payload.problem, payload);
}

function createLearningService({
  auth,
  api,
  status = null,
  userData,
  learning = null,
  enrollmentService = null,
  openDocument = null,
  idleDebounceMs = DEFAULT_IDLE_DEBOUNCE_MS,
  minIntervalMs = DEFAULT_MIN_INTERVAL_MS,
  maxWaitMs = DEFAULT_MAX_WAIT_MS,
  presenceHeartbeatMs = undefined,
  reconnectJitterMs = 0,
  log = () => {},
  onEvent = () => {},
  now = Date.now,
  uuid = randomUUID
} = {}) {
  if (!auth || !api || !userData) throw new TypeError('auth, api, and userData are required');

  const store = createLearningStore({ userData, now, uuid });
  const enrollmentCache = enrollmentService?.cache || createEnrollmentCache({ userData });
  const client = withCloudProblemIds(createLearningClient({ api, uuid }), {
    problemIdMap: async enrollmentId => {
      const accountId = auth.getAccountId?.();
      if (!accountId || !enrollmentId) return null;
      const meta = await enrollmentCache.getSyncMeta(accountId, enrollmentId).catch(() => null);
      return meta?.problemIds && typeof meta.problemIds === 'object' ? meta.problemIds : null;
    }
  });
  let cachedPending = 0;
  let lastAccountId = auth.getAccountId?.() || null;
  const dirtyDrafts = new Set(); // `${accountId}::${enrollmentId}::${problemId}`
  const inFlightSubmissions = new Map(); // `${accountId}::${enrollmentId}::${problemId}` -> Promise
  const submissionLanes = new Map(); // account -> tail, shared by submit and retry
  const retryFlights = new Map(); // account/generation/scope -> run + replay receipts
  const draftOperations = new Map();
  let accountGeneration = 0;
  let reconnectTimer = null;

  function requireAccountId() {
    const accountId = auth.getAccountId?.();
    if (!accountId) throw new CloudError('unauthorized');
    return accountId;
  }

  function emit(payload) {
    try {
      onEvent({ ...payload, at: new Date(now()).toISOString() });
    } catch {
      /* closed window must not break service */
    }
  }

  async function refreshPendingCount(accountId = auth.getAccountId?.()) {
    if (!accountId) {
      cachedPending = 0;
      return 0;
    }
    cachedPending = await store.countPending(accountId);
    return cachedPending;
  }

  function getQueueSummary() {
    const accountId = auth.getAccountId?.();
    return {
      available: Boolean(accountId),
      pending: accountId ? cachedPending : 0
    };
  }

  async function withLessonDocument(accountId, enrollmentId, callback) {
    const cachePath = enrollmentCache.lessonPath(accountId, enrollmentId);
    // Use the lesson the student has open first. A lesson opened without "이 PC에 로그인 정보 저장" (the
    // default) cannot be reopened from the remembered key, so drafts, comparison and conflict resolution
    // all failed for it. Sharing the open document also keeps its in-memory state and the file in step.
    const active = learning?.activeDocument?.(cachePath) || null;
    if (active) return callback(active, cachePath);
    let doc = null;
    if (typeof openDocument === 'function') {
      doc = await openDocument(cachePath, { accountId, enrollmentId });
    } else if (learning?.files?.openRemembered) {
      doc = await learning.files.openRemembered(cachePath);
    }
    if (!doc) {
      throw new CloudError('invalid_request', {
        message: '열려 있거나 기억된 온라인 수업 파일을 찾을 수 없습니다. 수업을 다시 열어 주세요.'
      });
    }
    try {
      return await callback(doc, cachePath);
    } finally {
      await doc.close?.().catch(() => {});
    }
  }

  async function cloudWorkspaceId(accountId, enrollmentId, localWorkspaceId, metadata = {}) {
    const index = await enrollmentCache.readIndex(accountId);
    const indexed = index.items.find(item => item.id === enrollmentId)?.workspaceId;
    const recorded = index.syncMeta[enrollmentId]?.cloudWorkspaceId || metadata.cloudWorkspaceId;
    if (indexed && recorded && indexed.toLowerCase() !== String(recorded).toLowerCase()) throw new CloudError('integrity_mismatch');
    const candidate = indexed || recorded || localWorkspaceId;
    if (typeof candidate !== 'string' || !UUID_RE.test(candidate)) throw new CloudError('state_conflict', { message: '온라인 수업 정보를 다시 동기화해 주세요.' });
    return candidate.toLowerCase();
  }

  async function readSessionForEnrollment(accountId, enrollmentId) {
    return withLessonDocument(accountId, enrollmentId, async doc => {
      const session = doc.get(doc.profile.id, doc.workspaceId);
      const syncMeta = await enrollmentCache.getSyncMeta(accountId, enrollmentId);
      return {
        session,
        profile: doc.profile,
        workspaceId: await cloudWorkspaceId(accountId, enrollmentId, doc.workspaceId, session.distribution?.metadata),
        snapshotId: syncMeta?.snapshotId || session.distribution?.metadata?.snapshotId || session.distribution?.id || null
      };
    });
  }

  async function createLocalResultBackup(accountId, enrollmentId, doc) {
    const session = doc.get(doc.profile.id, doc.workspaceId);
    const signer = {
      id: doc.profile.id,
      publicKey: doc.header.student.publicKey,
      sign: fields => classtimeFile.sign(doc.data, fields)
    };
    const encoded = await createSubmission(session, signer);
    const dir = store.submissionsDir(accountId);
    await fs.mkdir(dir, { recursive: true });
    const stamp = new Date(now()).toISOString().replace(/[:.]/g, '-');
    const target = path.join(dir, `${enrollmentId}-${stamp}.classresult`);
    await writeAtomic(target, encoded.buffer);
    return target;
  }

  function replayFile(accountId, submissionId) {
    if (typeof submissionId !== 'string' || !/^[0-9a-f-]{36}$/i.test(submissionId)) throw new CloudError('invalid_request');
    return path.join(store.submissionsDir(accountId), 'pending-' + submissionId + '.classresult');
  }

  async function freezeSubmission(accountId, submissionId, session) {
    const target = replayFile(accountId, submissionId);
    const encoded = await createSubmission(session);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await writeAtomic(target, encoded.buffer);
    return sha256Buffer(encoded.buffer);
  }

  async function readFrozenSubmission(accountId, item) {
    const p = item.payload || {};
    if (!p.snapshotId || !p.contentFingerprint) throw new CloudError('state_conflict', { message: '원래 제출 기준을 확인할 수 없습니다. 로컬 기록을 확인해 주세요.' });
    let info;
    if (p.replaySha256) {
      try {
        const buffer = await fs.readFile(replayFile(accountId, p.submissionId));
        if (sha256Buffer(buffer) !== p.replaySha256) throw Error('checksum');
        const { session } = await readSubmission(buffer);
        info = { session, workspaceId: await cloudWorkspaceId(accountId, item.enrollmentId, session.workspace.id), snapshotId: session.distribution.id };
      } catch {
        throw new CloudError('state_conflict', { message: '대기 중인 제출 원본을 확인할 수 없습니다. 로컬 제출 기록을 보존했습니다.' });
      }
    } else {
      // Legacy queue entries may only be retried if their current content is provably identical.
      info = await readSessionForEnrollment(accountId, item.enrollmentId);
    }
    let fingerprint;
    try { fingerprint = extractProblemPayload(info.session, item.problemId).contentFingerprint; } catch { /* excluded or invalid */ }
    if (info.snapshotId !== p.snapshotId || info.session.distribution.id !== p.snapshotId || fingerprint !== p.contentFingerprint) {
      throw new CloudError('state_conflict', { message: '제출 당시 수업 또는 코드가 변경되었습니다. 기존 제출 기록을 확인해 주세요.' });
    }
    return info;
  }

  async function removeFrozenSubmission(accountId, item) {
    if (!item?.payload?.replaySha256) return;
    await fs.rm(replayFile(accountId, item.payload.submissionId), { force: true }).catch(() => {});
  }

  const autosave = createAutosaveScheduler({
    idleDebounceMs,
    minIntervalMs,
    maxWaitMs,
    now,
    onSave: async ({ enrollmentId, problemId, reason }) => saveDraft({ enrollmentId, problemId, reason })
  });

  // ---- 1. syncProgress --------------------------------------------------------------------------

  async function syncProgress({ enrollmentId, problemId = null, signal } = {}) {
    const accountId = requireAccountId();
    const generation = accountGeneration;
    const assertCurrent = () => {
      if (auth.getAccountId?.() !== accountId || generation !== accountGeneration || signal?.aborted) throw new CloudError('sync_cancelled');
    };
    const { session, snapshotId } = await readSessionForEnrollment(accountId, enrollmentId);
    assertCurrent();
    const remoteItems = problemId
      ? [await client.getProblemProgress({ enrollmentId, problemId, signal })]
      : await client.listProgress({ enrollmentId, signal });

    assertCurrent();
    const remoteMap = new Map(remoteItems.map(item => [item.problemId, item]));
    // Historical rows for excluded lessons must not become active recovery candidates.
    const activeIds = new Set(session.workspace.lessons.flatMap(l => l.problems.map(p => p.id)));
    const allProblemIds = problemId ? (activeIds.has(problemId) ? [problemId] : []) : [...activeIds];

    const items = [];
    for (const pId of allProblemIds) {
      const remote = remoteMap.get(pId) || null;
      const localState = await store.getProblemState(accountId, enrollmentId, pId);
      let hasLocalChanges = false;
      try {
        const payload = extractProblemPayload(session, pId);
        hasLocalChanges = hasUnsyncedContent(payload, localState);
      } catch {
        hasLocalChanges = false;
      }

      const remoteRevision = remote?.draftRevision ?? 0;
      const localRevision = localState.draftRevision ?? 0;
      const remoteNewer = Boolean(remote && remoteRevision > localRevision);
      assertCurrent();
      const hasConflict = Boolean(localState.conflict) || (remoteNewer && hasLocalChanges);
      const needsUpload = hasLocalChanges && !hasConflict && remoteRevision === localRevision
        && !!snapshotId && session.distribution?.id === snapshotId;

      if (hasConflict && remote) {
        await store.updateProblemState(accountId, enrollmentId, pId, {
          conflict: {
            serverRevision: remoteRevision,
            serverUpdatedAt: remote.updatedAt,
            draftObjectId: remote.draftObjectId || null
          }
        });
        emit({
          type: 'sync_conflict',
          enrollmentId,
          problemId: pId,
          serverRevision: remoteRevision,
          serverUpdatedAt: remote.updatedAt,
          localSavedAt: localState.lastSavedAt || null
        });
      }

      items.push({
        problemId: pId,
        state: remote?.state || (session.progress?.[pId]?.currentPassed ? 'locally_passed' : 'in_progress'),
        draftRevision: remoteRevision,
        localRevision,
        localSavedAt: localState.lastSavedAt || null,
        serverUpdatedAt: remote?.updatedAt || null,
        draftObjectId: remote?.draftObjectId || null,
        activeSeconds: remote?.activeSeconds ?? 0,
        hasConflict,
        remoteNewer,
        needsUpload
      });
    }

    return {
      items,
      syncedAt: new Date(now()).toISOString()
    };
  }

  // Serialize draft writes and explicit conflict resolution for the same problem.
  // Capture account identity before queueing, never run a queued action under a new login.
  function serializeDraft(args, operation) {
    const accountId = requireAccountId();
    const generation = accountGeneration;
    const key = JSON.stringify([accountId, args.enrollmentId, args.problemId]);
    const assertCurrent = () => {
      if (auth.getAccountId?.() !== accountId || generation !== accountGeneration) throw new CloudError('sync_cancelled');
      if (args.signal?.aborted) throw new CloudError('sync_cancelled');
    };
    const previous = draftOperations.get(key) || Promise.resolve();
    const run = previous.catch(() => {}).then(() => {
      assertCurrent();
      return operation(args, accountId, assertCurrent);
    });
    draftOperations.set(key, run);
    return run.finally(() => {
      if (draftOperations.get(key) === run) draftOperations.delete(key);
    });
  }

  // ---- 2. saveDraft -----------------------------------------------------------------------------

  async function saveDraft(args = {}) { return serializeDraft(args, saveDraftNow); }

  async function saveDraftNow({ enrollmentId, problemId, reason = 'manual', recordVersion = false, signal }, accountId, assertCurrent) {
    const localState = await store.getProblemState(accountId, enrollmentId, problemId);

    assertCurrent();
    if (localState.conflict) return { saved: false, conflict: localState.conflict };
    const retryAfterMs = reason === 'autosave' ? autosave.cooldownRemaining(enrollmentId, problemId) : 0;
    if (retryAfterMs > 0) {
      return { saved: false, skipped: true, retryAfterMs, draftRevision: localState.draftRevision };
    }

    emit({ type: 'autosave_status', enrollmentId, problemId, status: 'saving', reason });
    const draftKey = `${accountId}::${enrollmentId}::${problemId}`;

    try {
      const { session, workspaceId, snapshotId } = await readSessionForEnrollment(accountId, enrollmentId);
      assertCurrent();
      if (reason === 'recovery') {
        // Recheck the actual local content and remote revision inside the ordered write,
        // since the read-only scan may already be stale.
        if (!snapshotId || session.distribution?.id !== snapshotId) throw new CloudError('state_conflict');
        const payload = extractProblemPayload(session, problemId);
        if (!hasUnsyncedContent(payload, localState)) return { saved: false, skipped: true, draftRevision: localState.draftRevision };
        const remote = await client.getProblemProgress({ enrollmentId, problemId, signal });
        assertCurrent();
        if (remote.problemId !== problemId || (remote.enrollmentId && remote.enrollmentId !== enrollmentId)) throw new CloudError('invalid_response');
        if (remote.draftRevision > (localState.draftRevision ?? 0)) throw new CloudError('revision_conflict', { details: { currentRevision: remote.draftRevision } });
        if (remote.draftRevision !== (localState.draftRevision ?? 0)) throw new CloudError('state_conflict');
      }
      const uploaded = await uploadProblemManifest({
        client,
        session,
        workspaceId,
        enrollmentId,
        problemId,
        snapshotId,
        kind: 'student_draft',
        knownFileObjects: localState.fileObjects || {},
        lastContentFingerprint: localState.lastContentFingerprint || null,
        forceUpload: reason === 'manual',
        now,
        signal
      });

      assertCurrent();
      if (uploaded.skipped) {
        dirtyDrafts.delete(draftKey);
        emit({ type: 'autosave_status', enrollmentId, problemId, status: 'idle', skipped: true });
        return { saved: false, skipped: true, draftRevision: localState.draftRevision };
      }

      const problemProgress = uploaded.progress;
      const stateValue = problemProgress.currentPassed
        ? 'locally_passed'
        : (problemProgress.used > 0 || uploaded.contentFingerprint ? 'in_progress' : 'not_started');

      const updated = await client.putProblemProgress({
        enrollmentId,
        problemId,
        ifMatch: String(localState.draftRevision ?? 0),
        body: {
          snapshotId,
          state: stateValue,
          activeSeconds: 0,
          draftObjectId: uploaded.manifestObjectId,
          childObjectIds: uploaded.childObjectIds,
          recordVersion: Boolean(recordVersion)
        },
        signal
      });

      assertCurrent();
      dirtyDrafts.delete(draftKey);
      autosave.markSaved(enrollmentId, problemId);
      await store.updateProblemState(accountId, enrollmentId, problemId, {
        draftRevision: updated.draftRevision,
        lastContentFingerprint: uploaded.contentFingerprint,
        fileObjects: uploaded.fileObjects,
        lastSavedAt: updated.updatedAt || new Date(now()).toISOString(),
        conflict: null
      });

      emit({
        type: 'autosave_status',
        enrollmentId,
        problemId,
        status: 'saved',
        draftRevision: updated.draftRevision,
        savedAt: updated.updatedAt || new Date(now()).toISOString(),
        uploadedFileCount: uploaded.uploadedFileCount,
        reusedFileCount: uploaded.reusedFileCount
      });

      return {
        saved: true,
        skipped: false,
        draftRevision: updated.draftRevision,
        uploadedFileCount: uploaded.uploadedFileCount,
        reusedFileCount: uploaded.reusedFileCount
      };
    } catch (error) {
      assertCurrent();
      if (error instanceof CloudError && error.code === 'revision_conflict') {
        dirtyDrafts.delete(draftKey);
        let serverProgress = null;
        try {
          serverProgress = await client.getProblemProgress({ enrollmentId, problemId, signal });
        } catch {
          /* best effort */
        }
        assertCurrent();
        const serverRevision = serverProgress?.draftRevision ?? error.details?.currentRevision ?? (localState.draftRevision + 1);
        const serverUpdatedAt = serverProgress?.updatedAt ?? null;
        await store.updateProblemState(accountId, enrollmentId, problemId, {
          conflict: {
            serverRevision,
            serverUpdatedAt,
            draftObjectId: serverProgress?.draftObjectId || null
          }
        });
        emit({
          type: 'sync_conflict',
          enrollmentId,
          problemId,
          serverRevision,
          serverUpdatedAt,
          localSavedAt: localState.lastSavedAt || null
        });
        emit({ type: 'autosave_status', enrollmentId, problemId, status: 'conflict' });
        return {
          saved: false,
          conflict: { serverRevision, serverUpdatedAt }
        };
      }
      if (error instanceof CloudError && OFFLINE_ERRORS.has(error.code)) {
        dirtyDrafts.add(draftKey);
        emit({ type: 'autosave_status', enrollmentId, problemId, status: 'offline', code: error.code });
        throw error;
      }
      if (error instanceof CloudError && ACCESS_CHANGED_ERRORS.has(error.code)) {
        dirtyDrafts.delete(draftKey);
        emit({ type: 'autosave_status', enrollmentId, problemId, status: 'access_changed', code: error.code });
        throw error;
      }
      emit({ type: 'autosave_status', enrollmentId, problemId, status: 'error', code: error?.code || 'internal' });
      throw error;
    }
  }

  // ---- 3. resolveConflict -----------------------------------------------------------------------

  async function resolveConflict(args = {}) { return serializeDraft(args, resolveConflictNow); }

  async function resolveConflictNow({ enrollmentId, problemId, resolution, signal }, accountId, assertCurrent) {
    if (!['keep-local', 'use-cloud'].includes(resolution)) {
      throw new CloudError('invalid_request', { message: '충돌 해결 방식이 올바르지 않습니다.' });
    }
    const remote = await client.getProblemProgress({ enrollmentId, problemId, signal });
    assertCurrent();

    if (resolution === 'use-cloud') {
      if (!remote.draftObjectId) {
        throw new CloudError('not_found', { message: '클라우드에 저장된 초안이 없습니다.' });
      }
      const downloaded = await downloadManifestWithFiles({
        client,
        objectId: remote.draftObjectId,
        expectedSha256: remote.draftSha256 || null,
        signal
      });

      let appliedFingerprint = null;
      const nextFileObjects = {};
      for (const f of downloaded.files) {
        if (f.sha256 && f.objectId) nextFileObjects[f.sha256] = f.objectId;
      }

      assertCurrent();
      await withLessonDocument(accountId, enrollmentId, async doc => {
        assertCurrent();
        const current = doc.get(doc.profile.id, doc.workspaceId);
        // Always back up local .classtime snapshot before applying cloud code.
        doc.snapshot(current, 'cloud-conflict-backup');
        doc.mutate(doc.profile.id, doc.workspaceId, session => {
          applyManifestToSession(session, problemId, downloaded.manifest, downloaded.files);
          appliedFingerprint = extractProblemPayload(session, problemId).contentFingerprint;
        });
        await doc.flush();
      });

      assertCurrent();
      autosave.markSaved(enrollmentId, problemId);
      await store.updateProblemState(accountId, enrollmentId, problemId, {
        draftRevision: remote.draftRevision,
        lastContentFingerprint: appliedFingerprint,
        fileObjects: nextFileObjects,
        lastSavedAt: remote.updatedAt || new Date(now()).toISOString(),
        conflict: null
      });

      return {
        draftRevision: remote.draftRevision,
        applied: true,
        backupSnapshotCreated: true
      };
    }

    // resolution === 'keep-local'
    const localState = await store.getProblemState(accountId, enrollmentId, problemId);
    const { session, workspaceId, snapshotId } = await readSessionForEnrollment(accountId, enrollmentId);
    assertCurrent();
    const uploaded = await uploadProblemManifest({
      client,
      session,
      workspaceId,
      enrollmentId,
      problemId,
      snapshotId,
      kind: 'student_draft',
      knownFileObjects: localState.fileObjects || {},
      forceUpload: true,
      now,
      signal
    });

    assertCurrent();
    const updated = await client.putProblemProgress({
      enrollmentId,
      problemId,
      ifMatch: String(remote.draftRevision ?? 0),
      body: {
        snapshotId,
        state: uploaded.progress.currentPassed ? 'locally_passed' : 'in_progress',
        activeSeconds: 0,
        draftObjectId: uploaded.manifestObjectId,
        childObjectIds: uploaded.childObjectIds,
        recordVersion: false
      },
      signal
    });

    assertCurrent();
    autosave.markSaved(enrollmentId, problemId);
    await store.updateProblemState(accountId, enrollmentId, problemId, {
      draftRevision: updated.draftRevision,
      lastContentFingerprint: uploaded.contentFingerprint,
      fileObjects: uploaded.fileObjects,
      lastSavedAt: updated.updatedAt || new Date(now()).toISOString(),
      conflict: null
    });

    return {
      draftRevision: updated.draftRevision,
      applied: true,
      backupSnapshotCreated: false
    };
  }

  // ---- 3b. compareConflict (read-only) -----------------------------------------------------------

  async function compareConflict({ enrollmentId, problemId, signal } = {}) {
    const accountId = requireAccountId();
    const { session } = await readSessionForEnrollment(accountId, enrollmentId);
    const localState = await store.getProblemState(accountId, enrollmentId, problemId);
    const localPayload = extractProblemPayload(session, problemId);
    const remote = await client.getProblemProgress({ enrollmentId, problemId, signal });

    let cloudFiles = [];
    if (remote?.draftObjectId) {
      const downloaded = await downloadManifestWithFiles({
        client,
        objectId: remote.draftObjectId,
        expectedSha256: remote.draftSha256 || null,
        signal
      });
      cloudFiles = downloaded.files || [];
    }

    const localByPath = new Map((localPayload.files || []).map(f => [f.path, f]));
    const cloudByPath = new Map(cloudFiles.map(f => [f.path, f]));
    const allPaths = [...new Set([...localByPath.keys(), ...cloudByPath.keys()])];

    let modifiedCount = 0;
    let localOnlyCount = 0;
    let cloudOnlyCount = 0;
    let sameCount = 0;

    const files = allPaths.map(filePath => {
      const localFile = localByPath.get(filePath) || null;
      const cloudFile = cloudByPath.get(filePath) || null;
      let status = 'same';
      if (localFile && cloudFile) {
        status = localFile.sha256 === cloudFile.sha256 ? 'same' : 'modified';
      } else if (localFile && !cloudFile) {
        status = 'local_only';
      } else {
        status = 'cloud_only';
      }
      if (status === 'modified') modifiedCount++;
      else if (status === 'local_only') localOnlyCount++;
      else if (status === 'cloud_only') cloudOnlyCount++;
      else sameCount++;

      return {
        path: filePath,
        status,
        localContent: localFile ? localFile.content : null,
        cloudContent: cloudFile ? cloudFile.content : null,
        localBytes: localFile ? localFile.sizeBytes : 0,
        cloudBytes: cloudFile ? cloudFile.sizeBytes : 0
      };
    });

    return {
      problemId,
      problemTitle: localPayload.problem?.title || '문제',
      localRevision: localState.draftRevision ?? 0,
      localSavedAt: localState.lastSavedAt || null,
      serverRevision: remote?.draftRevision ?? 0,
      serverUpdatedAt: remote?.updatedAt || null,
      files,
      summary: {
        totalFiles: files.length,
        modifiedCount,
        localOnlyCount,
        cloudOnlyCount,
        sameCount
      }
    };
  }

  // ---- 4. recordAttempt -------------------------------------------------------------------------

  async function recordAttempt({ enrollmentId, problemId, outcome, practice = false, reportedScore = null, durationMs = 0, signal } = {}) {
    const accountId = requireAccountId();
    const idempotencyKey = uuid();
    // ProblemAttemptCreate requires the published snapshot the student is solving (LEARNING_SUBMISSION_API_CONTRACT.md).
    let snapshotId = null;
    try { ({ snapshotId } = await readSessionForEnrollment(accountId, enrollmentId)); } catch { /* lesson cache unavailable */ }
    const body = {
      problemId,
      snapshotId,
      outcome,
      practice: Boolean(practice),
      reportedScore: typeof reportedScore === 'number' ? reportedScore : null,
      durationMs: Number.isFinite(durationMs) && durationMs >= 0 ? Math.round(durationMs) : 0
    };

    try {
      const res = await client.recordAttempt({ enrollmentId, body, idempotencyKey, signal });
      return {
        queued: false,
        synced: true,
        ...(Number.isSafeInteger(res.remainingAttempts) ? { remainingAttempts: res.remainingAttempts } : {})
      };
    } catch (error) {
      if (error instanceof CloudError && OFFLINE_ERRORS.has(error.code)) {
        await store.enqueue(accountId, {
          kind: 'attempt',
          enrollmentId,
          problemId,
          idempotencyKey,
          payload: body
        });
        await refreshPendingCount(accountId);
        emit({ type: 'queue_updated', enrollmentId, problemId, pending: cachedPending });
        return { queued: true, synced: false };
      }
      throw error;
    }
  }

  // ---- 5. prepareSubmit -------------------------------------------------------------------------

  async function prepareSubmit({ enrollmentId, problemIds = null, signal } = {}) {
    const accountId = requireAccountId();
    const { session } = await readSessionForEnrollment(accountId, enrollmentId);

    let lessonMeta = null;
    if (enrollmentService?.client?.getStudentLesson) {
      try {
        lessonMeta = (await enrollmentService.client.getStudentLesson({ enrollmentId, signal })).lesson;
      } catch {
        lessonMeta = null;
      }
    } else {
      try {
        const res = await api.request('GET', `/v1/enrollments/${encodeURIComponent(enrollmentId)}/lesson`, { signal });
        lessonMeta = res.data || null;
      } catch {
        lessonMeta = null;
      }
    }

    let existingSubmissions = [];
    try {
      existingSubmissions = (await client.listSubmissions({ enrollmentId, limit: 200, signal })).items;
    } catch {
      existingSubmissions = [];
    }

    const lessonMap = new Map((lessonMeta?.problems || []).map(p => [p.problemId, p]));
    const submissionsByProblem = new Map();
    for (const sub of existingSubmissions) {
      if (!submissionsByProblem.has(sub.problemId)) submissionsByProblem.set(sub.problemId, []);
      submissionsByProblem.get(sub.problemId).push(sub);
    }

    const filterSet = Array.isArray(problemIds) ? new Set(problemIds) : null;
    const nowMs = now();
    const problems = [];

    for (const lesson of session.workspace.lessons || []) {
      for (const problem of lesson.problems || []) {
        if (filterSet && !filterSet.has(problem.id)) continue;
        const meta = lessonMap.get(problem.id) || lessonMap.get(await client.toCloudProblemId(enrollmentId, problem.id));
        const visible = meta ? meta.visible !== false : true;
        const dueAt = meta?.dueAt || problem.dueAt || null;
        const dueMs = dueAt ? Date.parse(dueAt) : NaN;
        const isPastDue = Number.isFinite(dueMs) && nowMs > dueMs;
        const subs = submissionsByProblem.get(problem.id) || [];
        const hasSubmission = subs.length > 0;
        const hasOpenResubmission = subs.some(s => s.openResubmission && s.openResubmission.status === 'open');
        const localState = await store.getProblemState(accountId, enrollmentId, problem.id);
        let hasLocalChanges = false;
        try {
          const fp = extractProblemPayload(session, problem.id).contentFingerprint;
          hasLocalChanges = !localState.lastContentFingerprint || fp !== localState.lastContentFingerprint;
        } catch {
          hasLocalChanges = false;
        }
        const canSubmit = visible && (!isPastDue || hasOpenResubmission);
        problems.push({
          problemId: problem.id,
          title: problem.title,
          visible,
          dueAt,
          isPastDue,
          hasOpenResubmission,
          hasSubmission,
          hasLocalChanges,
          canSubmit
        });
      }
    }

    return { problems };
  }

  function submissionLane(accountId, operation) {
    const prior = submissionLanes.get(accountId) || Promise.resolve();
    const run = prior.catch(() => {}).then(operation);
    submissionLanes.set(accountId, run);
    return run.finally(() => {
      if (submissionLanes.get(accountId) === run) submissionLanes.delete(accountId);
    });
  }

  function submissionGuard(accountId, generation, signal) {
    return () => {
      if (auth.getAccountId?.() !== accountId || accountGeneration !== generation || signal?.aborted) throw new CloudError('sync_cancelled');
    };
  }

  // ---- 6. submitProblem -------------------------------------------------------------------------

  async function submitProblem({
    enrollmentId,
    problemId,
    alsoSaveLocalResult = true,
    _existingLocalResultPath = null,
    signal
  } = {}) {
    const accountId = requireAccountId();
    const generation = accountGeneration;
    const assertCurrent = submissionGuard(accountId, generation, signal);
    const flightKey = JSON.stringify([accountId, generation, enrollmentId, problemId]);
    if (inFlightSubmissions.has(flightKey)) {
      return inFlightSubmissions.get(flightKey);
    }

    // Retain receipts only from retry operations already queued/running when this
    // submit was requested. A subsequent intentional submission is not deduplicated.
    const overlappingRetries = [...retryFlights.values()].filter(f => f.accountId === accountId && f.generation === generation
      && (!f.enrollmentId || f.enrollmentId === enrollmentId));
    const prepare = (async () => {
      assertCurrent();
      let localResultPath = _existingLocalResultPath || null;
      let sessionInfo;
      await withLessonDocument(accountId, enrollmentId, async doc => {
        assertCurrent();
        await doc.flush();
        const session = doc.get(doc.profile.id, doc.workspaceId);
        const syncMeta = await enrollmentCache.getSyncMeta(accountId, enrollmentId);
        sessionInfo = {
          session: structuredClone(session),
          workspaceId: await cloudWorkspaceId(accountId, enrollmentId, doc.workspaceId, session.distribution?.metadata),
          snapshotId: syncMeta?.snapshotId || session.distribution?.metadata?.snapshotId || session.distribution?.id || null
        };
        if (alsoSaveLocalResult !== false && !localResultPath) {
          localResultPath = await createLocalResultBackup(accountId, enrollmentId, doc);
        }
      });

      assertCurrent();
      if (sessionInfo.snapshotId !== sessionInfo.session.distribution.id) throw new CloudError('state_conflict', { message: '현재 수업 게시본을 다시 열어 주세요.' });
      const contentFingerprint = extractProblemPayload(sessionInfo.session, problemId).contentFingerprint;
      return { sessionInfo, localResultPath, contentFingerprint };
    })().then(value => ({ value }), error => ({ error }));

    const run = submissionLane(accountId, async () => {
      const prepared = await prepare;
      assertCurrent();
      if (prepared.error) throw prepared.error;
      const { sessionInfo, localResultPath, contentFingerprint } = prepared.value;
      const receipt = overlappingRetries.flatMap(f => f.receipts).find(r => r.enrollmentId === enrollmentId && r.problemId === problemId
        && r.snapshotId === sessionInfo.snapshotId && r.contentFingerprint === contentFingerprint);
      if (receipt) return { submission: receipt.submission, queued: false, ...(localResultPath ? { localResultPath } : {}) };
      const queuedItems = await store.listQueue(accountId, { enrollmentId });
      const existingQueued = queuedItems.find(
        item => item.kind === 'submission'
          && item.problemId === problemId
          && item.payload?.snapshotId === sessionInfo.snapshotId
          && item.payload?.contentFingerprint === contentFingerprint
      ) || null;

      const idempotencyKey = existingQueued?.idempotencyKey || uuid();
      const submissionId = existingQueued?.payload?.submissionId || uuid();
      const localState = await store.getProblemState(accountId, enrollmentId, problemId);
      // Write the intent and its immutable source before any upload or submission POST.
      // A lost response or a process exit cannot lose the idempotency key.
      assertCurrent();
      let queuedItem = existingQueued;
      if (!queuedItem) {
        const replaySha256 = await freezeSubmission(accountId, submissionId, sessionInfo.session);
        assertCurrent();
        queuedItem = await store.enqueue(accountId, {
          kind: 'submission', enrollmentId, problemId, idempotencyKey, localResultPath,
          payload: { problemId, snapshotId: sessionInfo.snapshotId, submissionId, contentFingerprint, replaySha256 }
        });
      } else if (!queuedItem.payload?.manifestObjectId && !queuedItem.payload?.replaySha256) {
        // Legacy records can be upgraded here because their snapshot and fingerprint matched above.
        const replaySha256 = await freezeSubmission(accountId, submissionId, sessionInfo.session);
        assertCurrent();
        queuedItem = await store.updateQueuedPayload(accountId, queuedItem.id, { submissionId, replaySha256 });
      }
      let postStarted = false;
      let acknowledged = false;

      let uploadedManifest = existingQueued?.payload?.manifestObjectId
        ? {
            manifestObjectId: existingQueued.payload.manifestObjectId,
            sha256: existingQueued.payload.sha256,
            sizeBytes: existingQueued.payload.sizeBytes,
            childObjectIds: existingQueued.payload.childObjectIds || [],
            fileObjects: localState.fileObjects || {},
            contentFingerprint
          }
        : null;

      try {
        assertCurrent();
        if (!uploadedManifest) {
          uploadedManifest = await uploadProblemManifest({
            client,
            session: sessionInfo.session,
            workspaceId: sessionInfo.workspaceId,
            enrollmentId,
            problemId,
            snapshotId: sessionInfo.snapshotId,
            kind: 'submission',
            submissionId,
            knownFileObjects: localState.fileObjects || {},
            forceUpload: true,
            now,
            signal
          });
        }

        assertCurrent();
        if (!queuedItem.payload?.manifestObjectId) {
          queuedItem = await store.updateQueuedPayload(accountId, queuedItem.id, {
            manifestObjectId: uploadedManifest.manifestObjectId, sha256: uploadedManifest.sha256,
            sizeBytes: uploadedManifest.sizeBytes, childObjectIds: uploadedManifest.childObjectIds
          });
        }
        assertCurrent();
        postStarted = true;
        const submission = await client.createSubmission({
          enrollmentId,
          idempotencyKey,
          body: {
            problemId,
            snapshotId: sessionInfo.snapshotId,
            manifestObjectId: uploadedManifest.manifestObjectId,
            sha256: uploadedManifest.sha256,
            sizeBytes: uploadedManifest.sizeBytes,
            childObjectIds: uploadedManifest.childObjectIds
          },
          signal
        });

        acknowledged = true;
        assertCurrent();
        await store.updateProblemState(accountId, enrollmentId, problemId, {
          // A submission is immutable history, not an acknowledged draft write.
          fileObjects: uploadedManifest.fileObjects
        });

        await store.markCompleted(accountId, queuedItem.id);
        await removeFrozenSubmission(accountId, queuedItem);
        await refreshPendingCount(accountId);
        emit({ type: 'queue_updated', enrollmentId, problemId, pending: cachedPending });

        return {
          submission: {
            id: submission.id,
            order: submission.order,
            submittedAt: submission.submittedAt
          },
          queued: false,
          ...(localResultPath ? { localResultPath } : {})
        };
      } catch (error) {
        // On account change or failed local cleanup after a successful POST, leave
        // the durable intent intact. Retry will use the original POST and key.
        assertCurrent();
        if (acknowledged) throw error;
        const retryable = error instanceof CloudError && (RETRYABLE_QUEUE_ERRORS.has(error.code)
          || (postStarted && error.code === 'invalid_response'));
        if (retryable) {
          await store.markFailed(accountId, queuedItem.id, {
            status: 'pending', errorCode: error.code, errorMessage: error.message || ''
          });
          await refreshPendingCount(accountId);
          emit({ type: 'queue_updated', enrollmentId, problemId, pending: cachedPending });
          return { queued: true, ...(localResultPath ? { localResultPath } : {}) };
        }
        // A fresh request explicitly rejected by the server must not be silently
        // submitted later. Keep pre-existing queue items and ambiguous outcomes.
        if (!existingQueued && error instanceof CloudError && error.status >= 400 && error.status < 500
          && error.code !== 'idempotency_conflict') {
          await store.markCompleted(accountId, queuedItem.id);
          await removeFrozenSubmission(accountId, queuedItem);
        }
        await refreshPendingCount(accountId);
        throw error;
      }
    });

    inFlightSubmissions.set(flightKey, run);
    try {
      return await run;
    } finally {
      if (inFlightSubmissions.get(flightKey) === run) {
        inFlightSubmissions.delete(flightKey);
      }
    }
  }

  // ---- 7. submitLesson --------------------------------------------------------------------------

  async function submitLesson({ enrollmentId, problemIds, alsoSaveLocalResult = true, signal } = {}) {
    const accountId = requireAccountId();
    const ids = Array.isArray(problemIds) ? problemIds : [];
    let localResultPath = null;
    if (alsoSaveLocalResult !== false && ids.length > 0) {
      await withLessonDocument(accountId, enrollmentId, async doc => {
        await doc.flush().catch(() => {});
        localResultPath = await createLocalResultBackup(accountId, enrollmentId, doc);
      });
    }

    let succeeded = 0;
    let queued = 0;
    const failed = [];
    for (let i = 0; i < ids.length; i++) {
      const problemId = ids[i];
      emit({ type: 'submit_progress', enrollmentId, problemId, completed: i, total: ids.length });
      try {
        const res = await submitProblem({
          enrollmentId,
          problemId,
          alsoSaveLocalResult: false,
          _existingLocalResultPath: localResultPath,
          signal
        });
        if (res.queued) queued++;
        else succeeded++;
      } catch (error) {
        failed.push({
          problemId,
          error: {
            code: error instanceof CloudError ? error.code : 'internal',
            message: error?.message || '제출하지 못했습니다.'
          }
        });
      }
    }
    emit({ type: 'submit_progress', enrollmentId, completed: ids.length, total: ids.length });

    return {
      total: ids.length,
      succeeded,
      queued,
      failed,
      ...(localResultPath ? { localResultPath } : {})
    };
  }

  // ---- 8. retryQueue ----------------------------------------------------------------------------

  async function retryQueue({ enrollmentId = null, signal } = {}) {
    const accountId = requireAccountId();
    const generation = accountGeneration;
    const assertCurrent = submissionGuard(accountId, generation, signal);
    const key = JSON.stringify([accountId, generation, enrollmentId]);
    if (retryFlights.has(key)) return retryFlights.get(key).run;
    const flight = { accountId, generation, enrollmentId, receipts: [], run: null };
    const run = submissionLane(accountId, async () => {
      assertCurrent();
      await store.resetForRetry(accountId, { enrollmentId });
      const items = await store.listQueue(accountId, { enrollmentId, status: 'pending' });
      let processed = 0;
      const errors = [];

      for (const item of items) {
        assertCurrent();
        let uploadedPayloadPatch = null;
        try {
          if (item.kind === 'attempt') {
            let attemptBody = item.payload;
            if (!attemptBody?.snapshotId) {
              const info = await readSessionForEnrollment(accountId, item.enrollmentId).catch(() => null);
              attemptBody = { ...attemptBody, snapshotId: info?.snapshotId || null };
            }
            assertCurrent();
            await client.recordAttempt({
              enrollmentId: item.enrollmentId,
              body: attemptBody,
              idempotencyKey: item.idempotencyKey,
              signal
            });
            await store.markCompleted(accountId, item.id);
            processed++;
          } else if (item.kind === 'submission') {
            let manifestObjectId = item.payload?.manifestObjectId || null;
            let sha256 = item.payload?.sha256 || null;
            let sizeBytes = item.payload?.sizeBytes || null;
            let childObjectIds = item.payload?.childObjectIds || [];
            let snapshotId = item.payload?.snapshotId || null;

            if (!manifestObjectId) {
              const sessionInfo = await readFrozenSubmission(accountId, item);
              snapshotId = sessionInfo.snapshotId;
              const localState = await store.getProblemState(accountId, item.enrollmentId, item.problemId);
              assertCurrent();
              const uploaded = await uploadProblemManifest({
                client,
                session: sessionInfo.session,
                workspaceId: sessionInfo.workspaceId,
                enrollmentId: item.enrollmentId,
                problemId: item.problemId,
                snapshotId,
                kind: 'submission',
                submissionId: item.payload?.submissionId || uuid(),
                knownFileObjects: localState.fileObjects || {},
                forceUpload: true,
                now,
                signal
              });
              manifestObjectId = uploaded.manifestObjectId;
              sha256 = uploaded.sha256;
              sizeBytes = uploaded.sizeBytes;
              childObjectIds = uploaded.childObjectIds;
              uploadedPayloadPatch = { snapshotId, manifestObjectId, sha256, sizeBytes, childObjectIds };
              // Persist the actual uploaded manifest before the potentially uncertain submission request.
              await store.updateQueuedPayload(accountId, item.id, uploadedPayloadPatch);
            }

            assertCurrent();
            const submission = await client.createSubmission({
              enrollmentId: item.enrollmentId,
              idempotencyKey: item.idempotencyKey,
              body: {
                problemId: item.problemId,
                snapshotId,
                manifestObjectId,
                sha256,
                sizeBytes,
                childObjectIds
              },
              signal
            });
            // Capture the same server receipt for a matching manual submission
            // waiting behind this retry, before removing the queue entry.
            flight.receipts.push({ enrollmentId: item.enrollmentId, problemId: item.problemId,
              snapshotId, contentFingerprint: item.payload?.contentFingerprint,
              submission: { id: submission.id, order: submission.order, submittedAt: submission.submittedAt } });
            await store.markCompleted(accountId, item.id);
            await removeFrozenSubmission(accountId, item);
            processed++;
          }
        } catch (error) {
          assertCurrent();
          const code = error instanceof CloudError ? error.code : 'internal';
          const statusLabel = RETRYABLE_QUEUE_ERRORS.has(code) ? 'pending' : 'failed';
          await store.markFailed(accountId, item.id, {
            status: statusLabel,
            errorCode: code,
            errorMessage: error?.message || '',
            payloadPatch: uploadedPayloadPatch
          });
          errors.push({ id: item.id, problemId: item.problemId, code, message: error?.message || '재전송 실패' });
        }
      }

      assertCurrent();
      const remaining = await refreshPendingCount(accountId);
      const failedItems = await store.listQueue(accountId, { enrollmentId, status: 'failed' });
      emit({ type: 'queue_updated', enrollmentId, pending: remaining, failed: failedItems.length });
      return { processed, remaining, errors };
    });

    flight.run = run;
    retryFlights.set(key, flight);
    try { return await run; }
    finally { if (retryFlights.get(key) === flight) retryFlights.delete(key); }
  }

  // ---- 9 & 10. listSubmissions & getSubmissionDetail --------------------------------------------

  async function listSubmissions({ enrollmentId, problemId = null, signal } = {}) {
    requireAccountId();
    const res = await client.listSubmissions({ enrollmentId, problemId, limit: 200, signal });
    return { items: res.items };
  }

  async function getSubmissionDetail({ enrollmentId, submissionId, signal } = {}) {
    requireAccountId();
    const detail = await client.getSubmissionDetail({ enrollmentId, submissionId, signal });
    let files = [];
    if (detail.manifestObjectId) {
      const downloaded = await downloadManifestWithFiles({
        client,
        objectId: detail.manifestObjectId,
        signal
      });
      files = downloaded.files.map(f => ({
        fileId: f.fileId,
        path: f.path,
        origin: f.origin,
        content: f.content,
        sha256: f.sha256,
        sizeBytes: f.sizeBytes
      }));
    }
    return {
      submission: detail.submission,
      files,
      publicTests: filterPublicTestResults(detail.publicTests),
      feedback: detail.feedback,
      resubmissionRequest: detail.resubmissionRequest
    };
  }

  // ---- 11. listAnnouncements --------------------------------------------------------------------

  async function listAnnouncements({ cloudWorkspaceId, signal } = {}) {
    requireAccountId();
    const res = await client.listAnnouncements({ cloudWorkspaceId, limit: 100, signal });
    return { items: res.items };
  }

  // ---- Lifecycle --------------------------------------------------------------------------------

  async function flushDirtyDrafts() {
    const currentAccountId = auth.getAccountId?.();
    if (!currentAccountId || !dirtyDrafts.size) return;
    const keys = [...dirtyDrafts];
    for (const key of keys) {
      const [acct, enrollmentId, problemId] = key.split('::');
      if (acct !== currentAccountId) continue;
      await saveDraft({ enrollmentId, problemId, reason: 'flush' }).catch(() => {});
    }
  }

  function handleAccountChange(nextAccountId = auth.getAccountId?.() || null) {
    if (nextAccountId !== lastAccountId) {
      lastAccountId = nextAccountId;
      accountGeneration++;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      dirtyDrafts.clear();
      autosave.dispose();
      presence.handleAccountChange();
      client.clearKnownObjects();
      void refreshPendingCount(nextAccountId).catch(() => {});
    }
  }

  function handleConnectivityChange(connectivity) {
    if (connectivity !== 'online' || !auth.getAccountId?.()) return;
    presence.handleConnectivityChange({ online: true });
    const runReconnect = () => {
      reconnectTimer = null;
      void retryQueue()
        .then(() => flushDirtyDrafts())
        .catch(() => {});
    };
    if (reconnectJitterMs > 0) {
      if (reconnectTimer) clearTimeout(reconnectTimer);
      const delayMs = Math.floor(Math.random() * reconnectJitterMs);
      reconnectTimer = setTimeout(runReconnect, delayMs);
      reconnectTimer.unref?.();
    } else {
      runReconnect();
    }
  }

  async function close() {
    await presence.stop().catch(() => {});
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    await autosave.flushAll({ reason: 'flush' }).catch(() => {});
    autosave.dispose();
  }

  // 실시간 학습 현황: 접속 heartbeat와 교사 채점 결과 수신(docs/backend/LIVE_LEARNING_MONITOR.md).
  const presence = createPresenceTracker({
    client, store, getAccountId: () => auth.getAccountId?.() || null, emit, now, uuid, log,
    ...(presenceHeartbeatMs ? { heartbeatMs: presenceHeartbeatMs } : {})
  });

  void refreshPendingCount().catch(() => {});

  return {
    syncProgress,
    saveDraft,
    resolveConflict,
    compareConflict,
    recordAttempt,
    prepareSubmit,
    submitProblem,
    submitLesson,
    retryQueue,
    listSubmissions,
    getSubmissionDetail,
    listAnnouncements,
    updatePresence: args => presence.update(args),
    stopPresence: () => presence.stop(),
    listLiveGrades: ({ enrollmentId } = {}) => presence.refreshGrades(enrollmentId),
    acknowledgeLiveGrade: args => presence.acknowledge(args),
    autosave,
    store,
    client,
    getQueueSummary,
    handleAccountChange,
    handleConnectivityChange,
    close
  };
}

/**
 * Online lessons keep the teacher's local problem ids inside the .classtime (Phase 5C lesson builder), while the
 * Phase 6 learning API addresses problems by cloud UUID. The enrollment cache stores the snapshot's
 * legacyId -> UUID map; this wrapper translates outgoing ids and maps response ids back so the rest of the
 * service (session lookups, queue, autosave state) works with local ids only.
 */
function withCloudProblemIds(client, { problemIdMap }) {
  const toCloud = async (enrollmentId, id) => {
    if (typeof id !== 'string' || !id) return id;
    const map = await problemIdMap(enrollmentId);
    const mapped = map && Object.hasOwn(map, id) ? map[id] : id;
    if (typeof mapped !== 'string' || !UUID_RE.test(mapped)) throw new CloudError('invalid_request', { message: '온라인 문제 ID를 확인할 수 없습니다. 수업을 다시 동기화해 주세요.' });
    return mapped.toLowerCase();
  };
  const toLocalFn = async enrollmentId => {
    const map = await problemIdMap(enrollmentId);
    if (!map) return id => id;
    const reverse = new Map(Object.entries(map).map(([local, cloud]) => [String(cloud).toLowerCase(), local]));
    return id => (typeof id === 'string' && reverse.get(id.toLowerCase())) || id;
  };
  const mapItem = (item, toLocal) => (item && typeof item === 'object' && 'problemId' in item ? { ...item, problemId: toLocal(item.problemId) } : item);
  const withBody = async (enrollmentId, body) => (body && typeof body === 'object' && 'problemId' in body
    ? { ...body, problemId: await toCloud(enrollmentId, body.problemId) } : body);
  return {
    ...client,
    toCloudProblemId: toCloud,
    async uploadStudentBlob(args = {}) {
      const scope = args.scope && typeof args.scope === 'object'
        ? { ...args.scope, problemId: await toCloud(args.scope.enrollmentId, args.scope.problemId) } : args.scope;
      return client.uploadStudentBlob({ ...args, scope });
    },
    async listProgress(args = {}) {
      const toLocal = await toLocalFn(args.enrollmentId);
      const res = await client.listProgress(args);
      return Array.isArray(res) ? res.map(i => mapItem(i, toLocal)) : (res && Array.isArray(res.items) ? { ...res, items: res.items.map(i => mapItem(i, toLocal)) } : res);
    },
    async getProblemProgress(args = {}) {
      const toLocal = await toLocalFn(args.enrollmentId);
      return mapItem(await client.getProblemProgress({ ...args, problemId: await toCloud(args.enrollmentId, args.problemId) }), toLocal);
    },
    async putProblemProgress(args = {}) {
      const toLocal = await toLocalFn(args.enrollmentId);
      return mapItem(await client.putProblemProgress({ ...args, problemId: await toCloud(args.enrollmentId, args.problemId) }), toLocal);
    },
    async recordAttempt(args = {}) {
      const toLocal = await toLocalFn(args.enrollmentId);
      return mapItem(await client.recordAttempt({ ...args, body: await withBody(args.enrollmentId, args.body) }), toLocal);
    },
    async createSubmission(args = {}) {
      const toLocal = await toLocalFn(args.enrollmentId);
      return mapItem(await client.createSubmission({ ...args, body: await withBody(args.enrollmentId, args.body) }), toLocal);
    },
    async listSubmissions(args = {}) {
      const toLocal = await toLocalFn(args.enrollmentId);
      const problemId = args.problemId === undefined || args.problemId === null ? args.problemId : await toCloud(args.enrollmentId, args.problemId);
      const res = await client.listSubmissions({ ...args, problemId });
      return res && Array.isArray(res.items) ? { ...res, items: res.items.map(i => mapItem(i, toLocal)) } : res;
    },
    async putPresence(args = {}) {
      const problemId = args.problemId ? await toCloud(args.enrollmentId, args.problemId).catch(() => null) : null;
      return client.putPresence({ ...args, problemId });
    },
    async listLiveGrades(args = {}) {
      const toLocal = await toLocalFn(args.enrollmentId);
      return (await client.listLiveGrades(args)).map(i => mapItem(i, toLocal));
    },
    async getSubmissionDetail(args = {}) {
      const toLocal = await toLocalFn(args.enrollmentId);
      const res = await client.getSubmissionDetail(args);
      if (!res || typeof res !== 'object') return res;
      return res.submission ? { ...res, submission: mapItem(res.submission, toLocal) } : mapItem(res, toLocal);
    }
  };
}

module.exports = {
  createLearningService,
  withCloudProblemIds,
  OFFLINE_ERRORS
};

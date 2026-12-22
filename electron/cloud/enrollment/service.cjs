'use strict';
// Orchestrates student online enrollment, lesson assembly, caching, and version-preserving sync.
const fs = require('node:fs/promises');
const { randomBytes } = require('node:crypto');
const classtimeFile = require('../../../core/classtime-file.cjs');
const { updateSession } = require('../../../core/learning.cjs');
const { CloudError } = require('../errors.cjs');
const { createEnrollmentClient } = require('./client.cjs');
const { createEnrollmentCache } = require('./cache.cjs');
const { buildStudentLesson } = require('./lesson-builder.cjs');

const OFFLINE_ERRORS = new Set(['network_unavailable', 'network_timeout']);
// An online lesson belongs to the signed-in account, which has only a name. The file still needs the
// .classtime identity fields (core/learning.cjs profile), so grade/class/number hold this placeholder and
// the Student screen shows only the name for an online lesson.
const ACCOUNT_PLACEHOLDER = '-';

function createEnrollmentService({
  auth,
  api,
  status = null,
  userData,
  learning = null,
  log = () => {},
  onEvent = () => {},
  // Forget what this PC last synced for a lesson that starts over, so its empty code never overwrites the saved drafts.
  resetLocalProgress = async () => {},
  now = Date.now
} = {}) {
  if (!auth || !api || !userData) throw new TypeError('auth, api, and userData are required');

  const client = createEnrollmentClient({ api });
  const cache = createEnrollmentCache({ userData });
  let activeEnrollment = null;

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

  async function enrichItem(accountId, item, syncMetaMap) {
    const meta = syncMetaMap?.[item.id] || null;
    const offlineCached = cache.hasLessonFile(accountId, item.id);
    const localVersion = meta?.versionNumber ?? null;
    const hasUpdate = Boolean(
      offlineCached
      && item.status === 'active'
      && item.snapshotId
      && (
        (meta?.snapshotId && meta.snapshotId !== item.snapshotId)
        || (item.versionNumber && localVersion && item.versionNumber > localVersion)
      )
    );
    return {
      ...item,
      offlineCached,
      localVersion,
      hasUpdate,
      lastSyncedAt: meta?.syncedAt || null,
      lastOpenedAt: meta?.lastOpenedAt || null
    };
  }

  async function join({ code } = {}) {
    const accountId = requireAccountId();
    const enrollment = await client.joinByCode({ code });
    await cache.upsertEnrollmentItem(accountId, enrollment, new Date(now()).toISOString());
    emit({
      type: 'enrollment_status_changed',
      enrollmentId: enrollment.id,
      status: enrollment.status,
      workspaceId: enrollment.workspaceId
    });
    return { enrollment };
  }

  async function list({ cursor, limit } = {}) {
    const accountId = requireAccountId();
    try {
      const { items, page } = await client.listMyEnrollments({ cursor, limit });
      const updatedAt = new Date(now()).toISOString();
      // The copy is only for offline use: failing to save it must not hide the list the server just sent.
      await cache.writeEnrollmentList(accountId, items, updatedAt).catch(() => {});
      const index = await cache.readIndex(accountId);
      const enriched = [];
      for (const item of items) {
        enriched.push(await enrichItem(accountId, item, index.syncMeta));
      }
      return { items: enriched, page, cached: false, updatedAt };
    } catch (error) {
      if (error instanceof CloudError && OFFLINE_ERRORS.has(error.code)) {
        const index = await cache.readIndex(accountId);
        const enriched = [];
        for (const item of index.items) {
          enriched.push(await enrichItem(accountId, item, index.syncMeta));
        }
        return {
          items: enriched,
          page: { nextCursor: null, hasMore: false },
          cached: true,
          updatedAt: index.updatedAt
        };
      }
      throw error;
    }
  }

  async function withdraw({ enrollmentId } = {}) {
    const accountId = requireAccountId();
    const enrollment = await client.withdrawEnrollment({ enrollmentId });
    await cache.upsertEnrollmentItem(accountId, enrollment, new Date(now()).toISOString());
    if (activeEnrollment?.enrollmentId === enrollment.id) activeEnrollment = null;
    emit({
      type: 'enrollment_status_changed',
      enrollmentId: enrollment.id,
      status: enrollment.status,
      workspaceId: enrollment.workspaceId
    });
    return { enrollment };
  }

  async function downloadAndAssemble(accountId, enrollmentId, studentLesson, signal) {
    emit({ type: 'download_progress', enrollmentId, phase: 'manifest', completed: 0, total: 1 });
    const manifestObj = await client.downloadObject({
      objectId: studentLesson.manifestObjectId,
      expectedSha256: studentLesson.manifestSha256,
      signal
    });
    emit({ type: 'download_progress', enrollmentId, phase: 'manifest', completed: 1, total: 1 });

    return buildStudentLesson({
      studentLesson,
      manifestBuffer: manifestObj.buffer,
      downloadObject: ({ objectId, expectedSha256 }) => client.downloadObject({ objectId, expectedSha256, signal }),
      onProgress: progress => emit({ type: 'download_progress', enrollmentId, ...progress }),
      signal
    });
  }

  async function inspectCachedFile(cachePath) {
    if (learning?.files?.inspect) {
      return learning.files.inspect(cachePath);
    }
    const raw = await fs.readFile(cachePath);
    const parsed = classtimeFile.parse(raw);
    return {
      path: cachePath,
      state: parsed.header.state,
      workspaceId: parsed.header.workspaceId,
      title: parsed.header.title,
      contentVersion: parsed.header.contentVersion ?? 1,
      distributionId: parsed.header.distributionId,
      remembered: false,
      recovery: null
    };
  }

  async function mergeIntoLockedCache(cachePath, built, { password, name } = {}) {
    if (!learning?.files) return { merged: false, preservedProblemsCount: 0 };
    let doc = null;
    try {
      doc = await learning.files.openRemembered(cachePath).catch(() => null);
      if (!doc && typeof password === 'string' && typeof name === 'string') {
        doc = await learning.files.login(cachePath, { name, password, remember: false });
      }
      if (!doc) return { merged: false, preservedProblemsCount: 0 };
      const current = doc.get(doc.profile.id, doc.workspaceId);
      const merged = updateSession(current, built.workspace, built.distribution);
      const preservedProblemsCount = Object.keys(current.progress || {}).filter(
        id => merged.progress && Object.hasOwn(merged.progress, id)
      ).length;
      doc.replace(merged, 'course-update');
      await doc.flush();
      return { merged: true, preservedProblemsCount };
    } finally {
      await doc?.close?.().catch(() => {});
    }
  }

  /** The identity an online lesson carries: the signed-in account's name and nothing else. */
  function accountIdentity() {
    const account = auth.publicState?.() || {};
    if (!account.signedIn) return null;
    const name = String(account.displayName || String(account.email || '').split('@')[0] || '').trim().slice(0, 100);
    return name ? { name, grade: ACCOUNT_PLACEHOLDER, className: ACCOUNT_PLACEHOLDER, number: ACCOUNT_PLACEHOLDER } : null;
  }

  // An online lesson opens as the signed-in student, without asking for name and password.
  // - Fresh file: locked with a random password that only this PC's Windows secure storage keeps (remembered login).
  //   Without secure storage the random password could not be kept, so the student sets one up as before.
  // - File this PC can already open: its name follows the account (older versions asked for one, or it was changed).
  async function setUpForAccount(cachePath, inspected) {
    const identity = accountIdentity();
    if (!identity || !learning?.files?.canRemember?.()) return inspected;
    if (inspected?.state === 'fresh' && learning.files.setup) {
      const doc = await learning.files.setup(cachePath, { identity, password: randomBytes(32).toString('base64url'), remember: true });
      await doc.close();
      return inspectCachedFile(cachePath);
    }
    // A newer recovery copy is offered by the Student screen first; saving now would hide it.
    if (inspected?.state !== 'locked' || !inspected.remembered || inspected.recovery || learning.activeDocument?.(cachePath)) return inspected;
    const doc = await learning.files.openRemembered(cachePath).catch(() => null);
    if (!doc) return inspected;
    try {
      if (Object.keys(identity).some(key => doc.profile[key] !== identity[key])) doc.setIdentity(identity);
    } finally { await doc.close().catch(() => {}); }
    return inspectCachedFile(cachePath);
  }

  async function open({ enrollmentId, password, name, startOver = false, signal } = {}) {
    const accountId = requireAccountId();
    const cachePath = cache.lessonPath(accountId, enrollmentId);
    let hasLocal = cache.hasLessonFile(accountId, enrollmentId);
    const existingMeta = await cache.getSyncMeta(accountId, enrollmentId);

    let studentLesson = null;
    let offline = false;
    try {
      const res = await client.getStudentLesson({ enrollmentId, signal });
      studentLesson = res.lesson;
    } catch (error) {
      if (error instanceof CloudError && OFFLINE_ERRORS.has(error.code) && hasLocal) {
        offline = true;
      } else {
        throw error;
      }
    }

    // A lesson locked by hand in an older version cannot be opened with the account. The student enters that password
    // one last time (this PC keeps the key from then on), or starts from the answers saved online.
    let setAside = false;
    if (hasLocal && learning?.files?.canRemember?.()) {
      const local = await inspectCachedFile(cachePath);
      if (local.state === 'locked' && !local.remembered) {
        if (typeof password === 'string' && typeof name === 'string') {
          const doc = await learning.files.login(cachePath, { name, password, remember: true })
            .catch(error => { throw new CloudError('invalid_request', { message: error.message }); });
          await doc.close();
        } else if (startOver) {
          if (!studentLesson) throw new CloudError('network_unavailable');
          setAside = true;
          hasLocal = false;
        } else {
          return { needsPassword: true, title: local.title, offline };
        }
      }
    }

    let updated = false;
    let previousVersion = existingMeta?.versionNumber ?? null;
    let preservedProblemsCount = 0;
    let pendingUpdate = false;
    let stagedPath = null;
    let snapshotId = existingMeta?.snapshotId ?? null;
    let versionNumber = existingMeta?.versionNumber ?? 1;
    let syncedAt = existingMeta?.syncedAt ?? new Date(now()).toISOString();

    if (studentLesson && !offline) {
      const needsDownload = !hasLocal
        || existingMeta?.snapshotId !== studentLesson.snapshotId
        || existingMeta?.manifestSha256 !== studentLesson.manifestSha256
        || (studentLesson.versionNumber && existingMeta?.versionNumber && studentLesson.versionNumber > existingMeta.versionNumber);

      if (needsDownload) {
        const built = await downloadAndAssemble(accountId, enrollmentId, studentLesson, signal);
        let state = 'missing';
        if (hasLocal) {
          const parsed = classtimeFile.parse(await fs.readFile(cachePath));
          state = parsed.header.state;
          previousVersion = parsed.header.contentVersion ?? previousVersion;
        }

        if (state === 'locked') {
          const mergeRes = await mergeIntoLockedCache(cachePath, built, { password, name });
          if (mergeRes.merged) {
            updated = true;
            preservedProblemsCount = mergeRes.preservedProblemsCount;
            await cache.removeStagedLesson(accountId, enrollmentId);
            emit({
              type: 'lesson_updated',
              enrollmentId,
              previousVersion,
              currentVersion: built.versionNumber,
              preservedProblemsCount
            });
          } else {
            stagedPath = await cache.writeStagedLesson(accountId, enrollmentId, built.buffer);
            learning?.allow?.(stagedPath);
            pendingUpdate = true;
          }
        } else {
          if (setAside) {
            // In this order: an interruption leaves either the old file (its answers then show as a conflict) or no file.
            await resetLocalProgress({ accountId, enrollmentId });
            await cache.setAsideLesson(accountId, enrollmentId);
            await cache.removeStagedLesson(accountId, enrollmentId);
          }
          await cache.writeFreshLesson(accountId, enrollmentId, built.buffer);
          updated = hasLocal;
        }

        if (!pendingUpdate) {
          snapshotId = studentLesson.snapshotId;
          versionNumber = built.versionNumber;
          syncedAt = new Date(now()).toISOString();
          await cache.setSyncMeta(accountId, enrollmentId, {
            snapshotId,
            versionNumber,
            manifestSha256: studentLesson.manifestSha256,
            workspaceId: built.workspace.id,
            ...(built.distribution.metadata.cloudWorkspaceId ? { cloudWorkspaceId: built.distribution.metadata.cloudWorkspaceId } : {}),
            problemIds: built.problemIds || {},
            syncedAt
          });
        }
      }
    }

    learning?.allow?.(cachePath);
    const inspected = await setUpForAccount(cachePath, await inspectCachedFile(cachePath));
    const openedAt = new Date(now()).toISOString();
    await cache.setSyncMeta(accountId, enrollmentId, { lastOpenedAt: openedAt });

    const cachedIndex = await cache.readIndex(accountId);
    const enrolledItem = cachedIndex.items.find(item => item.id === enrollmentId);

    activeEnrollment = {
      enrollmentId,
      snapshotId,
      versionNumber: inspected.contentVersion ?? versionNumber,
      isLive: enrolledItem ? enrolledItem.isLive : !offline,
      lastSyncedAt: syncedAt,
      offlineCached: true
    };

    return {
      opened: {
        path: cachePath,
        lesson: inspected,
        pendingUpdate,
        ...(stagedPath ? { stagedPath } : {})
      },
      cloud: {
        ...activeEnrollment,
        updated,
        ...(previousVersion !== null ? { previousVersion } : {}),
        preservedProblemsCount
      }
    };
  }

  async function sync({ enrollmentId, password, name, signal } = {}) {
    const accountId = requireAccountId();
    const cachePath = cache.lessonPath(accountId, enrollmentId);
    const hasLocal = cache.hasLessonFile(accountId, enrollmentId);
    const existingMeta = await cache.getSyncMeta(accountId, enrollmentId);

    try {
      const { lesson: studentLesson } = await client.getStudentLesson({ enrollmentId, signal });
      let previousVersion = existingMeta?.versionNumber ?? null;
      let localState = 'missing';
      if (hasLocal) {
        const parsed = classtimeFile.parse(await fs.readFile(cachePath));
        localState = parsed.header.state;
        previousVersion = parsed.header.contentVersion ?? previousVersion;
      }

      const unchanged = hasLocal
        && existingMeta?.snapshotId === studentLesson.snapshotId
        && existingMeta?.manifestSha256 === studentLesson.manifestSha256;

      if (unchanged) {
        const syncedAt = new Date(now()).toISOString();
        await cache.setSyncMeta(accountId, enrollmentId, { syncedAt });
        if (activeEnrollment?.enrollmentId === enrollmentId) {
          activeEnrollment = { ...activeEnrollment, lastSyncedAt: syncedAt };
        }
        return {
          updated: false,
          currentVersion: previousVersion ?? studentLesson.versionNumber ?? 1,
          preservedProblemsCount: 0
        };
      }

      const built = await downloadAndAssemble(accountId, enrollmentId, studentLesson, signal);
      let preservedProblemsCount = 0;

      if (localState === 'locked') {
        const mergeRes = await mergeIntoLockedCache(cachePath, built, { password, name });
        if (!mergeRes.merged) {
          const stagedPath = await cache.writeStagedLesson(accountId, enrollmentId, built.buffer);
          learning?.allow?.(stagedPath);
          return {
            updated: false,
            needsUnlock: true,
            stagedPath,
            previousVersion,
            currentVersion: built.versionNumber,
            preservedProblemsCount: 0
          };
        }
        preservedProblemsCount = mergeRes.preservedProblemsCount;
        await cache.removeStagedLesson(accountId, enrollmentId);
      } else {
        await cache.writeFreshLesson(accountId, enrollmentId, built.buffer);
      }

      const syncedAt = new Date(now()).toISOString();
      await cache.setSyncMeta(accountId, enrollmentId, {
        snapshotId: studentLesson.snapshotId,
        versionNumber: built.versionNumber,
        manifestSha256: studentLesson.manifestSha256,
        workspaceId: built.workspace.id,
            ...(built.distribution.metadata.cloudWorkspaceId ? { cloudWorkspaceId: built.distribution.metadata.cloudWorkspaceId } : {}),
        problemIds: built.problemIds || {},
        syncedAt
      });

      if (activeEnrollment?.enrollmentId === enrollmentId) {
        activeEnrollment = {
          ...activeEnrollment,
          snapshotId: studentLesson.snapshotId,
          versionNumber: built.versionNumber,
          lastSyncedAt: syncedAt,
          offlineCached: true
        };
      }

      emit({
        type: 'lesson_updated',
        enrollmentId,
        previousVersion,
        currentVersion: built.versionNumber,
        preservedProblemsCount
      });

      return {
        updated: true,
        previousVersion,
        currentVersion: built.versionNumber,
        preservedProblemsCount
      };
    } catch (error) {
      log(`온라인 수업 동기화 실패(${enrollmentId}): ${error?.code || error?.message}`);
      emit({
        type: 'sync_error',
        enrollmentId,
        code: error instanceof CloudError ? error.code : 'internal'
      });
      throw error;
    }
  }

  function getStatus() {
    return { activeEnrollment: activeEnrollment ? { ...activeEnrollment } : null };
  }

  function handleAccountChange() {
    activeEnrollment = null;
  }

  return {
    join,
    list,
    withdraw,
    open,
    sync,
    status: getStatus,
    handleAccountChange,
    cache,
    client
  };
}

module.exports = { createEnrollmentService };

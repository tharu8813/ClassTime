'use strict';
// Cloud Workspace Storage & Sync Engine (Main process).
// Coordinates R2 blob storage, incremental draft sync, offline queue, cache isolation, and conflict resolution.
const { randomUUID } = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const fs = require('node:fs');
const path = require('node:path');
const { normalizeWorkspace } = require('../../../core/workspace.cjs');
const { WorkspaceStore } = require('../../../core/workspace-store.cjs');
const { workspaceBackupDirectory } = require('../../../core/workspace-files.cjs');
const { CloudError, toPublicError } = require('../errors.cjs');
const { serializeFile } = require('../file-queue.cjs');
const { BLOB_CONCURRENCY } = require('../pool.cjs');
const { createCloudLogger } = require('../api-client.cjs');
const { createStorageClient, sha256Hex } = require('./storage-client.cjs');
const { createWorkspaceClient } = require('./workspace-client.cjs');
const { assertStandaloneWorkspace } = require('./managed-file-review-policy.cjs');
const {
  buildEntitySnapshot,
  computeDraftDiff,
  chunkDraftChanges,
  reconstructWorkspaceFromDraft
} = require('./mapper.cjs');
const { createCloudCache, accountIdHash } = require('./cache.cjs');
const { createSyncQueue } = require('./queue.cjs');
const { compareWorkspaces, resolveConflictLocally } = require('./conflict.cjs');

const MAX_CONCURRENT_BLOB_UPLOADS = BLOB_CONCURRENCY;

function createCloudWorkspaceSyncEngine({
  auth,
  api,
  status = null,
  userData,
  now = Date.now,
  uuid = randomUUID,
  backoffOptions,
  collaborationReview = false,
  autoSyncDefault = false,
  debounceMsDefault = 2000,
  onEvent = () => {},
  log = () => {}
} = {}) {
  if (!auth) throw new TypeError('auth is required');
  if (!userData) throw new TypeError('userData is required');

  const logger = createCloudLogger(log);
  const cache = createCloudCache({ userData });
  const queue = createSyncQueue({ userData, now, uuid, backoff: backoffOptions });
  // One account context spans every await and nested storage/workspace call
  // of an operation. The underlying API also guards individual HTTP retries.
  const operations = new AsyncLocalStorage();
  function checkOperation() { operations.getStore()?.assertCurrent(); }
  function operationCurrent() { try { checkOperation(); return !closed; } catch { return false; } }
  const scopedApi = api ? Object.fromEntries(['request','uploadBinary','downloadBinary'].map(method => [method, async (...args) => {
    checkOperation();
    try {
      const result = await api[method](...args);
      checkOperation();
      return result;
    } catch(error) { checkOperation(); throw error; }
  }])) : null;
  const storage = scopedApi ? createStorageClient({ api: scopedApi, uuid }) : null;
  const workspaces = scopedApi ? createWorkspaceClient({ api: scopedApi, uuid }) : null;

  const activeTransfers = new Map(); // transferId -> { controller, kind, cloudWorkspaceId }
  const conflicts = new Map(); // filename -> { conflict, baseWorkspace, localWorkspace, remoteWorkspace, localRevision, link }
  const debounceTimers = new Map(); // filename -> Timeout
  let retryTimer = null;
  let autoSync = { enabled: Boolean(autoSyncDefault), debounceMs: debounceMsDefault };
  let lastAccountId = auth.getAccountId?.() || null;
  let accountGeneration = 0;
  let lastLoginGeneration = auth.getLoginGeneration?.();
  let flushing = false;
  let closed = false;

  function emit(type, payload = {}) {
    if (!operationCurrent()) return;
    try {
      onEvent({
        type,
        at: new Date(now()).toISOString(),
        queue: getQueueSummary(),
        ...payload
      });
    } catch { /* closed window must not break sync */ }
  }

  function requireConfigured() {
    if (!api || !storage || !workspaces) throw new CloudError('not_configured');
  }

  function requireAccount() {
    checkOperation();
    const accountId = auth.getAccountId?.();
    if (!accountId) throw new CloudError('unauthorized');
    return { accountId, accHash: accountIdHash(accountId) };
  }

  function startTransfer(kind, cloudWorkspaceId = null, externalId = null) {
    const transferId = externalId || uuid();
    const controller = new AbortController();
    activeTransfers.set(transferId, { controller, kind, cloudWorkspaceId });
    return { transferId, signal: controller.signal };
  }

  function finishTransfer(transferId) {
    activeTransfers.delete(transferId);
  }

  function cancelTransfer({ transferId } = {}) {
    const entry = activeTransfers.get(transferId);
    if (!entry) return false;
    entry.controller.abort();
    activeTransfers.delete(transferId);
    emit('transfer_cancelled', { transferId, cloudWorkspaceId: entry.cloudWorkspaceId });
    return true;
  }

  function throwIfAborted(signal) {
    checkOperation();
    if (signal?.aborted) throw new CloudError('sync_cancelled');
  }

  function wrapTransferError(error, signal) {
    if (!operationCurrent() || signal?.aborted || error?.name === 'AbortError' || error?.code === 'ABORT_ERR') {
      return new CloudError('sync_cancelled');
    }
    return error;
  }

  function readLocalState(filename) {
    const store = new WorkspaceStore(filename, { readOnly: true });
    try {
      const { workspace, revision } = store.load();
      const row = store.db.prepare('SELECT digest, created_at AS savedAt FROM revisions WHERE revision = ?').get(revision);
      const link = store.getCloudLink();
      return { workspace, revision, digest: row.digest, savedAt: row.savedAt, link };
    } finally { store.close(); }
  }

  function saveCloudLink(filename, linkData) {
    const store = new WorkspaceStore(filename, { readOnly: false });
    try {
      return store.setCloudLink(linkData);
    } finally { store.close(); }
  }

  function makeProgressEmitter(transferId, cloudWorkspaceId, phase, totalSteps) {
    return (step, detail = {}) => {
      if (!operationCurrent()) return;
      emit('transfer_progress', {
        transferId,
        cloudWorkspaceId,
        phase,
        step,
        totalSteps,
        ...detail
      });
    };
  }

  async function uploadRequiredBlobs({ accountId, cloudWorkspaceId, requiredBlobs, signal, onProgress }) {
    throwIfAborted(signal);
    const uploadedBlobs = new Map();
    const uniqueBlobs = [];
    const seenSha256 = new Set();
    for (const blob of requiredBlobs) {
      if (!blob?.sha256 || seenSha256.has(blob.sha256)) continue;
      seenSha256.add(blob.sha256);
      uniqueBlobs.push(blob);
    }
    const bytesTotal = uniqueBlobs.reduce((sum, blob) => sum + blob.buffer.length, 0);
    let bytesCompleted = 0;
    let bytesUploaded = 0;
    onProgress?.({ blobTotal: uniqueBlobs.length, blobsCompleted: 0, bytesTotal, bytesCompleted, bytesUploaded });
    if (uniqueBlobs.length === 0) {
      return { uploadedBlobs, uploadedCount: 0, deduplicatedCount: 0 };
    }

    const poolController = new AbortController();
    const onExternalAbort = () => poolController.abort();
    if (signal) {
      if (signal.aborted) {
        poolController.abort();
      } else {
        signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    let uploadedCount = 0;
    let deduplicatedCount = 0;
    let nextIndex = 0;
    let firstError = null;
    const workerCount = Math.min(MAX_CONCURRENT_BLOB_UPLOADS, uniqueBlobs.length);

    async function worker() {
      while (!poolController.signal.aborted) {
        const blobIndex = nextIndex++;
        if (blobIndex >= uniqueBlobs.length) return;
        const blob = uniqueBlobs[blobIndex];
        try {
          const res = await storage.uploadBlob({
            purpose: blob.purpose,
            buffer: blob.buffer,
            scope: { workspaceId: cloudWorkspaceId },
            signal: poolController.signal,
            skipDedup: collaborationReview === true,
            onProgress: p => {
              if (!poolController.signal.aborted) {
                onProgress?.({
                  blobIndex,
                  blobTotal: uniqueBlobs.length,
                  loaded: p.loaded,
                  total: p.total
                });
              }
            }
          });
          if (poolController.signal.aborted) return;
          checkOperation();
          await cache.putBlob(accountId, blob.sha256, blob.buffer);
          checkOperation();
          uploadedBlobs.set(blob.sha256, res.objectId);
          bytesCompleted += blob.buffer.length;
          if (res.alreadyStored) deduplicatedCount++;
          else { uploadedCount++; bytesUploaded += blob.buffer.length; }
          // Confirmed objects only: callbacks from parallel PUT attempts are not proof of storage.
          onProgress?.({ blobTotal: uniqueBlobs.length, blobsCompleted: uploadedCount + deduplicatedCount,
            bytesTotal, bytesCompleted, bytesUploaded, deduplicatedCount });
        } catch (error) {
          if (!firstError && !signal?.aborted) {
            firstError = error;
          }
          poolController.abort();
          return;
        }
      }
    }

    try {
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
    } finally {
      signal?.removeEventListener('abort', onExternalAbort);
    }

    throwIfAborted(signal);
    if (firstError) throw firstError;
    return { uploadedBlobs, uploadedCount, deduplicatedCount };
  }

  function makeBlobResolver(accountId) {
    return async ({ objectId, expectedSha256, signal }) => {
      throwIfAborted(signal);
      if (expectedSha256 && collaborationReview !== true) {
        const cached = cache.getBlob(accountId, expectedSha256);
        if (cached) return cached;
      }
      const downloaded = await storage.downloadBlob({ objectId, expectedSha256, signal });
      throwIfAborted(signal);
      await cache.putBlob(accountId, downloaded.sha256, downloaded.buffer);
      throwIfAborted(signal);
      return downloaded.buffer;
    };
  }

  async function applyDraftBatches({ cloudWorkspaceId, changes, startingRevision, signal }) {
    const batches = chunkDraftChanges(changes);
    let currentRevision = startingRevision;
    let etag = `"${startingRevision}"`;
    for (const batch of batches) {
      throwIfAborted(signal);
      const res = await workspaces.patchDraft({
        workspaceId: cloudWorkspaceId,
        changes: batch,
        ifMatch: currentRevision,
        signal
      });
      throwIfAborted(signal);
      currentRevision = res.draftRevision ?? (currentRevision + 1);
      etag = res.etag || `"${currentRevision}"`;
    }
    return { draftRevision: currentRevision, etag };
  }

  async function buildConflictReport({ accountId, filename, localState, remoteDraft, remoteEtag, signal }) {
    const resolveBlob = makeBlobResolver(accountId);
    const remoteWorkspace = await reconstructWorkspaceFromDraft(remoteDraft, {
      resolveBlob: args => resolveBlob({ ...args, signal })
    });
    throwIfAborted(signal);
    const baseSnapshot = localState.link ? cache.loadBaseSnapshot(accountId, localState.link.cloudWorkspaceId) : null;
    const baseWorkspace = baseSnapshot?.rawWorkspace || null;
    const conflict = compareWorkspaces({
      baseWorkspace,
      localWorkspace: localState.workspace,
      remoteWorkspace,
      meta: {
        cloudWorkspaceId: localState.link.cloudWorkspaceId,
        localRevision: localState.revision,
        baseDraftRevision: localState.link.lastSyncedRevision,
        remoteDraftRevision: remoteDraft.workspace?.draftRevision,
        remoteEtag
      }
    });
    conflicts.set(filename, {
      conflict,
      baseWorkspace,
      localWorkspace: localState.workspace,
      remoteWorkspace,
      localRevision: localState.revision,
      localDigest: localState.digest,
      localSavedAt: localState.savedAt,
      loginGeneration: auth.getLoginGeneration?.(),
      link: localState.link
    });
    emit('conflict_detected', { cloudWorkspaceId: localState.link.cloudWorkspaceId, conflict });
    return conflict;
  }

  function getStatus(filename) {
    const accountId = auth.getAccountId?.();
    const accHash = accountId ? accountIdHash(accountId) : null;
    let local = null;
    if (filename && fs.existsSync(filename)) {
      local = readLocalState(filename);
    }
    const link = local?.link || null;
    const accountMismatch = Boolean(link && accHash && link.accountIdHash !== accHash);
    const hasLocalChanges = Boolean(link && local && local.digest !== link.lastSyncedDigest);
    const candidate = filename ? conflicts.get(filename) : null;
    const activeConflict = candidate?.link?.accountIdHash === accHash && candidate?.loginGeneration === auth.getLoginGeneration?.() ? candidate.conflict : null;
    return {
      linked: Boolean(link),
      cloudWorkspaceId: link?.cloudWorkspaceId || null,
      lastSyncedRevision: link?.lastSyncedRevision ?? null,
      lastSyncedAt: link?.lastSyncedAt || null,
      localRevision: local?.revision ?? null,
      hasLocalChanges,
      accountMismatch,
      hasConflict: Boolean(activeConflict),
      conflict: activeConflict,
      autoSync: { ...autoSync },
      queue: getQueueSummary()
    };
  }

  function captureListAccount(){
    const { accountId } = requireAccount();
    const generation = accountGeneration, loginGeneration = auth.getLoginGeneration?.();
    const assertCurrent = () => {
      if (closed || accountGeneration !== generation || auth.getAccountId?.() !== accountId ||
          auth.getLoginGeneration?.() !== loginGeneration) throw new CloudError('sync_cancelled');
    };
    return { accountId, assertCurrent };
  }

  function accountOperation(fn) {
    return async (...args) => {
      if (operations.getStore()) { checkOperation(); return fn(...args); }
      // Keep original configuration/authorization errors for an unconfigured client.
      if (!auth.getAccountId?.()) return fn(...args);
      const guard = captureListAccount();
      return operations.run(guard, async () => {
        try { const result = await fn(...args); guard.assertCurrent(); return result; }
        catch(error) { guard.assertCurrent(); throw error; }
      });
    };
  }

  async function listCloudWorkspaces({ cursor, limit } = {}) {
    requireConfigured();
    const { accountId, assertCurrent } = captureListAccount();
    try {
      const res = await workspaces.listWorkspaces({ cursor, limit });
      assertCurrent();
      // Review collaboration lists must be authoritative. Never persist or
      // replay stale membership/title/permissions from an offline cache.
      if (collaborationReview !== true && !cursor) await cache.saveWorkspaceList(accountId, res.items).catch(() => {}); // offline copy only
      assertCurrent();
      return { ...res, cached: false };
    } catch (error) {
      assertCurrent();
      if (collaborationReview !== true && ['network_unavailable', 'network_timeout'].includes(error?.code)) {
        const cached = cache.loadWorkspaceList(accountId);
        if (cached) return { items: cached.items, page: { nextCursor: null }, cached: true, updatedAt: cached.updatedAt };
      }
      throw error;
    }
  }

  async function uploadWorkspace({ filename, title, organizationId, transferId: externalTransferId } = {}) {
    requireConfigured();
    const { accountId, accHash } = requireAccount();
    const localState = readLocalState(filename);
    if (localState.link) {
      if (localState.link.accountIdHash !== accHash) throw new CloudError('account_mismatch');
      return syncWorkspace({ filename, transferId: externalTransferId });
    }
    const { transferId, signal } = startTransfer('upload', null, externalTransferId);
    const opId = `upload_${sha256Hex(Buffer.from(filename)).slice(0, 16)}`;
    try {
      const progress = makeProgressEmitter(transferId, null, 'uploading', 4);
      progress(1);
      const created = await workspaces.createWorkspace({
        title: title || localState.workspace.title,
        localWorkspaceId: localState.workspace.id,
        organizationId,
        signal
      });
      throwIfAborted(signal);
      const cloudWorkspaceId = created.workspace.id;
      activeTransfers.get(transferId).cloudWorkspaceId = cloudWorkspaceId;
      await cache.writeJournal(accountId, opId, { kind: 'upload', filename, cloudWorkspaceId });
      throwIfAborted(signal);

      const { snapshot, blobs } = buildEntitySnapshot(localState.workspace);
      const initialDiff = computeDraftDiff(null, snapshot, { blobs });
      progress(2, { blobsTotal: initialDiff.requiredBlobs.length });
      const { uploadedBlobs } = await uploadRequiredBlobs({
        accountId, cloudWorkspaceId, requiredBlobs: initialDiff.requiredBlobs, signal,
        onProgress: detail => emit('transfer_progress', { transferId, cloudWorkspaceId, phase: 'uploading_blobs', ...detail })
      });

      const finalDiff = computeDraftDiff(null, snapshot, { blobs, uploadedBlobs });
      progress(3, { changesCount: finalDiff.changes.length });
      const applied = await applyDraftBatches({
        cloudWorkspaceId,
        changes: finalDiff.changes,
        startingRevision: created.workspace.draftRevision || 1,
        signal
      });

      throwIfAborted(signal);
      await cache.saveBaseSnapshot(accountId, cloudWorkspaceId, { ...snapshot, rawWorkspace: localState.workspace });
      throwIfAborted(signal);
      const link = saveCloudLink(filename, {
        cloudWorkspaceId,
        accountIdHash: accHash,
        lastSyncedRevision: applied.draftRevision,
        lastSyncedDigest: localState.digest,
        lastSyncedAt: new Date(now()).toISOString(),
        remoteEtag: applied.etag,
        meta: { title: localState.workspace.title }
      });
      await cache.clearJournal(accountId, opId);
      throwIfAborted(signal);
      progress(4);
      emit('synced', { transferId, cloudWorkspaceId, draftRevision: applied.draftRevision });
      return { status: 'synced', cloudWorkspaceId, draftRevision: applied.draftRevision, link };
    } catch (error) {
      const wrapped = wrapTransferError(error, signal);
      emit('sync_error', { transferId, code: wrapped.code || 'internal' });
      throw wrapped;
    } finally {
      finishTransfer(transferId);
    }
  }

  // The automatic save, [지금 온라인에 저장] and publishing may ask at the same moment. Two syncs from one base
  // revision would make the second look like an edit from another PC, so each file is synced one at a time.
  const syncWorkspace = (options = {}) => serializeFile(`cloud-sync:${options.filename}`, () => syncWorkspaceFile(options));

  // background: the lecture is open in the editor, so a newer server copy is never pulled over it unasked.
  async function syncWorkspaceFile({ filename, transferId: externalTransferId, force = false, background = false } = {}) {
    requireConfigured();
    const { accountId, accHash } = requireAccount();
    const localState = readLocalState(filename);
    if (!localState.link) throw new CloudError('workspace_not_linked');
    if (localState.link.accountIdHash !== accHash) throw new CloudError('account_mismatch');
    const existingConflict=conflicts.get(filename);
    if(existingConflict && (existingConflict.link?.accountIdHash!==accHash || existingConflict.loginGeneration!==auth.getLoginGeneration?.())) conflicts.delete(filename);
    if (conflicts.has(filename) && !force) {
      return { status: 'conflict', conflict: conflicts.get(filename).conflict };
    }

    const cloudWorkspaceId = localState.link.cloudWorkspaceId;
    const { transferId, signal } = startTransfer('sync', cloudWorkspaceId, externalTransferId);
    try {
      const baseSnapshot = cache.loadBaseSnapshot(accountId, cloudWorkspaceId);
      const { snapshot, blobs } = buildEntitySnapshot(localState.workspace);
      const previewDiff = computeDraftDiff(baseSnapshot, snapshot, { blobs });

      if (previewDiff.changes.length === 0 && !force) {
        // Check if remote changed while local didn't.
        const remote = await workspaces.getWorkspace({ workspaceId: cloudWorkspaceId, signal });
        throwIfAborted(signal);
        if ((remote.workspace?.draftRevision ?? localState.link.lastSyncedRevision) === localState.link.lastSyncedRevision) {
          return { status: 'up_to_date', cloudWorkspaceId, draftRevision: localState.link.lastSyncedRevision, unchangedCount: previewDiff.unchangedCount };
        }
        if (background) return { status: 'remote_newer', cloudWorkspaceId, draftRevision: localState.link.lastSyncedRevision };
        return await pullWorkspace({ filename, transferId: externalTransferId });
      }

      const { uploadedBlobs, uploadedCount, deduplicatedCount } = await uploadRequiredBlobs({
        accountId, cloudWorkspaceId, requiredBlobs: previewDiff.requiredBlobs, signal,
        onProgress: detail => emit('transfer_progress', { transferId, cloudWorkspaceId, phase: 'uploading_blobs', ...detail })
      });
      const finalDiff = computeDraftDiff(baseSnapshot, snapshot, { blobs, uploadedBlobs });

      let applied;
      try {
        applied = await applyDraftBatches({
          cloudWorkspaceId,
          changes: finalDiff.changes,
          startingRevision: localState.link.lastSyncedRevision,
          signal
        });
      } catch (error) {
        if (error instanceof CloudError && error.code === 'revision_conflict') {
          const remoteRes = await workspaces.getDraft({ workspaceId: cloudWorkspaceId, signal });
          const conflict = await buildConflictReport({
            accountId, filename, localState, remoteDraft: remoteRes.draft, remoteEtag: remoteRes.etag, signal
          });
          return { status: 'conflict', cloudWorkspaceId, conflict };
        }
        throw error;
      }

      throwIfAborted(signal);
      await cache.saveBaseSnapshot(accountId, cloudWorkspaceId, { ...snapshot, rawWorkspace: localState.workspace });
      throwIfAborted(signal);
      const link = saveCloudLink(filename, {
        cloudWorkspaceId,
        accountIdHash: accHash,
        lastSyncedRevision: applied.draftRevision,
        lastSyncedDigest: localState.digest,
        lastSyncedAt: new Date(now()).toISOString(),
        remoteEtag: applied.etag,
        meta: { title: localState.workspace.title }
      });
      conflicts.delete(filename);
      emit('synced', { transferId, cloudWorkspaceId, draftRevision: applied.draftRevision });
      return {
        status: 'synced',
        cloudWorkspaceId,
        draftRevision: applied.draftRevision,
        changesApplied: finalDiff.changes.length,
        blobsUploaded: uploadedCount,
        blobsSkipped: previewDiff.unchangedBlobCount + deduplicatedCount,
        link
      };
    } catch (error) {
      const wrapped = wrapTransferError(error, signal);
      emit('sync_error', { transferId, cloudWorkspaceId, ...toPublicError(wrapped) });
      throw wrapped;
    } finally {
      finishTransfer(transferId);
    }
  }

  async function pullWorkspace({ filename, transferId: externalTransferId } = {}) {
    requireConfigured();
    const { accountId, accHash } = requireAccount();
    const localState = readLocalState(filename);
    if (!localState.link) throw new CloudError('workspace_not_linked');
    if (localState.link.accountIdHash !== accHash) throw new CloudError('account_mismatch');

    const cloudWorkspaceId = localState.link.cloudWorkspaceId;
    const { transferId, signal } = startTransfer('pull', cloudWorkspaceId, externalTransferId);
    try {
      const remoteRes = await workspaces.getDraft({ workspaceId: cloudWorkspaceId, signal });
      const remoteRevision = remoteRes.draft?.workspace?.draftRevision ?? localState.link.lastSyncedRevision;
      if (remoteRevision === localState.link.lastSyncedRevision && localState.digest === localState.link.lastSyncedDigest) {
        return { status: 'up_to_date', cloudWorkspaceId, draftRevision: remoteRevision };
      }
      if (localState.digest !== localState.link.lastSyncedDigest) {
        const conflict = await buildConflictReport({
          accountId, filename, localState, remoteDraft: remoteRes.draft, remoteEtag: remoteRes.etag, signal
        });
        return { status: 'conflict', cloudWorkspaceId, conflict };
      }
      const resolveBlob = makeBlobResolver(accountId);
      const remoteWorkspace = await reconstructWorkspaceFromDraft(remoteRes.draft, {
        resolveBlob: args => resolveBlob({ ...args, signal })
      });
      throwIfAborted(signal);
      const backupDir = workspaceBackupDirectory(filename, userData);
      const store = new WorkspaceStore(filename, { readOnly: false });
      let saved, link;
      try {
        const backupPath = store.backup(backupDir, { automatic: true });
        saved = store.save(remoteWorkspace, localState.revision, 'cloud-pull');
        const digest = store.db.prepare('SELECT digest FROM revisions WHERE revision = ?').get(saved.revision).digest;
        link = store.setCloudLink({
          cloudWorkspaceId,
          accountIdHash: accHash,
          lastSyncedRevision: remoteRevision,
          lastSyncedDigest: digest,
          lastSyncedAt: new Date(now()).toISOString(),
          remoteEtag: remoteRes.etag,
          meta: { title: remoteWorkspace.title }
        });
        const { snapshot } = buildEntitySnapshot(remoteWorkspace);
        await cache.saveBaseSnapshot(accountId, cloudWorkspaceId, { ...snapshot, rawWorkspace: remoteWorkspace });
        emit('synced', { transferId, cloudWorkspaceId, draftRevision: remoteRevision, backupPath });
        return { status: 'pulled', cloudWorkspaceId, draftRevision: remoteRevision, revision: saved.revision, backupPath, link };
      } finally { store.close(); }
    } catch (error) {
      const wrapped = wrapTransferError(error, signal);
      emit('sync_error', { transferId, cloudWorkspaceId, code: wrapped.code || 'internal' });
      throw wrapped;
    } finally {
      finishTransfer(transferId);
    }
  }

  async function requireReviewOwner(cloudWorkspaceId,{clone=false,signal}={}){
    if(collaborationReview!==true)return;
    const remote=await workspaces.getWorkspace({workspaceId:cloudWorkspaceId,signal});
    checkOperation();
    const row=remote.workspace,p=row?.permissions;
    if(row?.id!==cloudWorkspaceId||row.deletedAt||!Array.isArray(p)||new Set(p).size!==p.length||
      p.some(x=>!['owner','edit','grade','clone'].includes(x))||!p.includes('owner')||
      !p.includes('edit')||(clone&&!p.includes('clone')))throw new CloudError('forbidden');
  }
  async function downloadWorkspace({ cloudWorkspaceId, targetPath, linkToCloud = true, transferId: externalTransferId } = {}) {
    requireConfigured();
    const { accountId, accHash } = requireAccount();
    if (!targetPath || typeof targetPath !== 'string') throw new CloudError('invalid_request');
    if (fs.existsSync(targetPath)) throw new CloudError('conflict', { message: '이미 같은 이름의 파일이 있습니다.' });

    const { transferId, signal } = startTransfer('download', cloudWorkspaceId, externalTransferId);
    try {
      const internal=linkToCloud&&path.resolve(targetPath)===path.resolve(userData,'cloud-workspaces',accHash,cloudWorkspaceId+'.classworkspace');
      if(!internal)await requireReviewOwner(cloudWorkspaceId,{signal});
      const remoteRes = await workspaces.getDraft({ workspaceId: cloudWorkspaceId, signal });
      const resolveBlob = makeBlobResolver(accountId);
      const remoteWorkspace = await reconstructWorkspaceFromDraft(remoteRes.draft, {
        resolveBlob: args => resolveBlob({ ...args, signal })
      });
      throwIfAborted(signal);
      if(!internal)await requireReviewOwner(cloudWorkspaceId,{signal});
      throwIfAborted(signal);
      const remoteRevision = remoteRes.draft?.workspace?.draftRevision || 1;
      const store = new WorkspaceStore(targetPath, { create: true });
      let saved, link = null;
      try {
        saved = store.save(remoteWorkspace, 0, linkToCloud ? 'cloud-download' : 'cloud-export');
        if (linkToCloud) {
          const digest = store.db.prepare('SELECT digest FROM revisions WHERE revision = ?').get(saved.revision).digest;
          link = store.setCloudLink({
            cloudWorkspaceId,
            accountIdHash: accHash,
            lastSyncedRevision: remoteRevision,
            lastSyncedDigest: digest,
            lastSyncedAt: new Date(now()).toISOString(),
            remoteEtag: remoteRes.etag,
            meta: { title: remoteWorkspace.title }
          });
          const { snapshot } = buildEntitySnapshot(remoteWorkspace);
          await cache.saveBaseSnapshot(accountId, cloudWorkspaceId, { ...snapshot, rawWorkspace: remoteWorkspace });
        }
      } finally { store.close(); }
      emit('downloaded', { transferId, cloudWorkspaceId, draftRevision: remoteRevision, linked: linkToCloud });
      return { status: 'downloaded', targetPath, cloudWorkspaceId, draftRevision: remoteRevision, revision: saved.revision, link };
    } catch (error) {
      const wrapped = wrapTransferError(error, signal);
      emit('sync_error', { transferId, cloudWorkspaceId, code: wrapped.code || 'internal' });
      throw wrapped;
    } finally {
      finishTransfer(transferId);
    }
  }

  function exportWorkspace({ cloudWorkspaceId, targetPath, transferId } = {}) {
    return downloadWorkspace({ cloudWorkspaceId, targetPath, linkToCloud: false, transferId });
  }

  async function resolveConflict({ filename, strategy, copyTargetPath = null, transferId: externalTransferId } = {}) {
    const { accountId, accHash } = requireAccount();
    const entry = conflicts.get(filename);
    if (!entry || entry.link?.accountIdHash !== accHash || entry.loginGeneration !== auth.getLoginGeneration?.()) throw new CloudError('not_found', { message: '해결할 충돌 정보가 없습니다.' });
    const cloudWorkspaceId = entry.link.cloudWorkspaceId;
    if (collaborationReview === true) {
      requireConfigured();
      if(!['force_push_local_over_remote','replace_local_with_remote'].includes(strategy))throw new CloudError('forbidden');
      await workspaces.getWorkspace({workspaceId:cloudWorkspaceId}); checkOperation();
    }

    if (strategy === 'force_push_local_over_remote') {
      requireConfigured();
      const { transferId, signal } = startTransfer('resolve_conflict', cloudWorkspaceId, externalTransferId);
      try {
        const remoteBuilt = buildEntitySnapshot(entry.remoteWorkspace);
        const localBuilt = buildEntitySnapshot(entry.localWorkspace);
        const previewDiff = computeDraftDiff(remoteBuilt.snapshot, localBuilt.snapshot, { blobs: localBuilt.blobs });
        const { uploadedBlobs } = await uploadRequiredBlobs({
          accountId, cloudWorkspaceId, requiredBlobs: previewDiff.requiredBlobs, signal
        });
        const finalDiff = computeDraftDiff(remoteBuilt.snapshot, localBuilt.snapshot, { blobs: localBuilt.blobs, uploadedBlobs });
        const applied = finalDiff.changes.length
          ? await applyDraftBatches({ cloudWorkspaceId, changes: finalDiff.changes, startingRevision: entry.conflict.remoteDraftRevision, signal })
          : { draftRevision: entry.conflict.remoteDraftRevision, etag: entry.conflict.remoteEtag };
        throwIfAborted(signal);
        await cache.saveBaseSnapshot(accountId, cloudWorkspaceId, { ...localBuilt.snapshot, rawWorkspace: entry.localWorkspace });
        throwIfAborted(signal);
        const link = saveCloudLink(filename, {
          cloudWorkspaceId,
          accountIdHash: accHash,
          lastSyncedRevision: applied.draftRevision,
          lastSyncedDigest: entry.localDigest,
          lastSyncedAt: new Date(now()).toISOString(),
          remoteEtag: applied.etag,
          meta: { title: entry.localWorkspace.title }
        });
        conflicts.delete(filename);
        queue.retryPaused({ accountIdHash: accHash });
        emit('conflict_resolved', { transferId, cloudWorkspaceId, strategy, draftRevision: applied.draftRevision });
        return { status: 'resolved', strategy, cloudWorkspaceId, draftRevision: applied.draftRevision, link };
      } catch (error) {
        throw wrapTransferError(error, signal);
      } finally { finishTransfer(transferId); }
    }

    const localRes = resolveConflictLocally({
      strategy,
      filename,
      localWorkspace: entry.localWorkspace,
      remoteWorkspace: entry.remoteWorkspace,
      expectedRevision: entry.localRevision,
      userData,
      copyTargetPath,
      cloudLink: {
        cloudWorkspaceId,
        accountIdHash: accHash,
        lastSyncedRevision: entry.conflict.remoteDraftRevision,
        lastSyncedDigest: entry.localDigest,
        lastSyncedAt: new Date(now()).toISOString(),
        remoteEtag: entry.conflict.remoteEtag,
        meta: { title: entry.remoteWorkspace.title }
      }
    });
    if (localRes.localChanged) {
      const { snapshot } = buildEntitySnapshot(entry.remoteWorkspace);
      await cache.saveBaseSnapshot(accountId, cloudWorkspaceId, { ...snapshot, rawWorkspace: entry.remoteWorkspace });
    }
    conflicts.delete(filename);
    emit('conflict_resolved', { cloudWorkspaceId, strategy });
    return { status: 'resolved', cloudWorkspaceId, ...localRes };
  }

  function unlinkWorkspace({ filename } = {}) {
    if (!filename) throw new CloudError('invalid_request');
    if(collaborationReview===true)throw new CloudError('forbidden');
    const store = new WorkspaceStore(filename, { readOnly: false });
    try {
      const removed = store.clearCloudLink();
      conflicts.delete(filename);
      const timer = debounceTimers.get(filename);
      if (timer) { clearTimeout(timer); debounceTimers.delete(filename); }
      return { unlinked: removed };
    } finally { store.close(); }
  }

  async function listCloudTrash({ cursor, limit } = {}) {
    requireConfigured();
    const { assertCurrent } = captureListAccount();
    try {
      const result = await workspaces.listTrash({ cursor, limit });
      assertCurrent();
      return result;
    } catch (error) { assertCurrent(); throw error; }
  }

  function managedWorkspacePath(accHash, cloudWorkspaceId) {
    const dir = path.join(userData, 'cloud-workspaces', accHash);
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, `${cloudWorkspaceId}.classworkspace`);
  }

  async function createCloudWorkspace({ title, description = '', settings = {}, organizationId = null } = {}) {
    requireConfigured();
    const { accountId, accHash } = requireAccount();
    const cleanTitle = String(title || '').trim() || '새 강의';
    const localId = `ws_${uuid().replace(/-/g, '').slice(0, 16)}`;
    const initialWorkspace = normalizeWorkspace({
      kind: 'classtime.workspace',
      schemaVersion: 3,
      id: localId,
      title: cleanTitle,
      settings: settings || {},
      libraries: [],
      lessons: []
    });
    const created = await workspaces.createWorkspace({
      title: cleanTitle,
      description,
      localWorkspaceId: localId,
      organizationId,
      settings: initialWorkspace.settings,
      sourceSchemaVersion: initialWorkspace.schemaVersion
    });
    checkOperation();
    const cloudWorkspaceId = created.workspace.id;
    const targetPath = managedWorkspacePath(accHash, cloudWorkspaceId);
    const store = new WorkspaceStore(targetPath, { create: true });
    let saved, link;
    try {
      saved = store.save(initialWorkspace, 0, 'cloud-create');
      const digest = store.db.prepare('SELECT digest FROM revisions WHERE revision = ?').get(saved.revision).digest;
      link = store.setCloudLink({
        cloudWorkspaceId,
        accountIdHash: accHash,
        lastSyncedRevision: created.workspace.draftRevision || 1,
        lastSyncedDigest: digest,
        lastSyncedAt: new Date(now()).toISOString(),
        remoteEtag: created.etag,
        meta: { title: cleanTitle }
      });
    } finally { store.close(); }
    const { snapshot } = buildEntitySnapshot(initialWorkspace);
    await cache.saveBaseSnapshot(accountId, cloudWorkspaceId, { ...snapshot, rawWorkspace: initialWorkspace });
    emit('created', { cloudWorkspaceId, draftRevision: created.workspace.draftRevision || 1 });
    return { status: 'created', cloudWorkspaceId, targetPath, workspace: created.workspace, draftRevision: created.workspace.draftRevision || 1, link };
  }

  async function openCloudWorkspace({ cloudWorkspaceId } = {}) {
    requireConfigured();
    const { accHash } = requireAccount();
    const targetPath = managedWorkspacePath(accHash, cloudWorkspaceId);
    if (fs.existsSync(targetPath)) {
      const local = readLocalState(targetPath);
      if (local.link && local.link.cloudWorkspaceId === cloudWorkspaceId && local.link.accountIdHash === accHash) {
        try {
          const remote = await workspaces.getWorkspace({ workspaceId: cloudWorkspaceId });
          if ((remote.workspace?.draftRevision ?? local.link.lastSyncedRevision) > local.link.lastSyncedRevision && local.link.lastSyncedDigest === local.digest) {
            await pullWorkspace({ filename: targetPath });
          }
        } catch (err) {
          if (collaborationReview === true || !['network_unavailable', 'network_timeout'].includes(err?.code)) throw err;
        }
        checkOperation();
        return { status: 'opened', cloudWorkspaceId, targetPath, link: readLocalState(targetPath).link };
      }
    }
    const downloaded = await downloadWorkspace({ cloudWorkspaceId, targetPath, linkToCloud: true });
    return { status: 'opened', cloudWorkspaceId, targetPath, ...downloaded };
  }

  async function renameCloudWorkspace({ cloudWorkspaceId, title } = {}) {
    requireConfigured();
    const { accHash } = requireAccount();
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle || cleanTitle.length > 150) throw new CloudError('invalid_request');
    const current = await workspaces.getWorkspace({ workspaceId: cloudWorkspaceId });
    checkOperation();
    const rev = current.workspace?.draftRevision || 1;
    const updated = await workspaces.patchWorkspace({ workspaceId: cloudWorkspaceId, title: cleanTitle, ifMatch: rev });
    checkOperation();
    const managed = path.join(userData, 'cloud-workspaces', accHash, `${cloudWorkspaceId}.classworkspace`);
    if (fs.existsSync(managed)) {
      const local = readLocalState(managed);
      if (local.link) {
        saveCloudLink(managed, {
          ...local.link,
          lastSyncedRevision: updated.workspace?.draftRevision ?? rev,
          remoteEtag: updated.etag,
          meta: { ...(local.link.meta || {}), title: cleanTitle }
        });
      }
    }
    emit('renamed', { cloudWorkspaceId, title: cleanTitle });
    return updated.workspace;
  }

  async function duplicateCloudWorkspace({ cloudWorkspaceId, title } = {}) {
    requireConfigured();
    requireAccount();
    await requireReviewOwner(cloudWorkspaceId,{clone:true});
    const res = await workspaces.cloneWorkspace({ workspaceId: cloudWorkspaceId, title });
    emit('duplicated', { sourceWorkspaceId: cloudWorkspaceId, cloudWorkspaceId: res.workspace?.id });
    return res;
  }

  async function importLocalFile({ sourcePath, title, organizationId, transferId } = {}) {
    requireConfigured();
    const { accHash } = requireAccount();
    if (!sourcePath || typeof sourcePath !== 'string' || !fs.existsSync(sourcePath)) {
      throw new CloudError('invalid_request', { message: '가져올 .classworkspace 파일을 찾을 수 없습니다.' });
    }
    if(collaborationReview===true)sourcePath=assertStandaloneWorkspace(sourcePath,userData);
    const importDir = path.join(userData, 'cloud-workspaces', accHash, 'imports');
    fs.mkdirSync(importDir, { recursive: true });
    const stagedPath = path.join(importDir, `${uuid()}.classworkspace`);
    fs.copyFileSync(sourcePath, stagedPath);
    try {
      const store = new WorkspaceStore(stagedPath, { readOnly: false });
      try { store.clearCloudLink(); } finally { store.close(); }
      const uploaded = await uploadWorkspace({ filename: stagedPath, title, organizationId, transferId });
      checkOperation();
      const finalPath = managedWorkspacePath(accHash, uploaded.cloudWorkspaceId);
      if (finalPath !== stagedPath) {
        if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
        fs.renameSync(stagedPath, finalPath);
      }
      return { ...uploaded, targetPath: finalPath, sourcePreserved: true };
    } catch (error) {
      try { if (fs.existsSync(stagedPath)) fs.unlinkSync(stagedPath); } catch { /* ignore cleanup */ }
      throw error;
    }
  }

  function getConflictDetail({ filename, cloudWorkspaceId } = {}) {
    let entry = filename ? conflicts.get(filename) : null;
    if (!entry && cloudWorkspaceId) {
      for (const candidate of conflicts.values()) {
        if (candidate.link?.cloudWorkspaceId === cloudWorkspaceId) { entry = candidate; break; }
      }
    }
    const accountId = auth.getAccountId?.();
    if (!entry || !accountId || entry.link?.accountIdHash !== accountIdHash(accountId) || entry.loginGeneration !== auth.getLoginGeneration?.()) return null;
    const countLessons = ws => Array.isArray(ws?.lessons) ? ws.lessons.length : 0;
    const countProblems = ws => Array.isArray(ws?.lessons) ? ws.lessons.reduce((n, l) => n + (l.problems?.length || 0), 0) : 0;
    // The dialog lists what the online copy has compared with this PC, and who changed it.
    const CHANGES = {
      added_local: ['removed', '이 PC에서 추가함'],
      added_remote: ['added', '온라인에서 추가함'],
      deleted_local: ['added', '이 PC에서 삭제함'],
      deleted_remote: ['removed', '온라인에서 삭제함'],
      modified_both: ['modified', '양쪽에서 고침'],
      modified_local: ['modified', '이 PC에서 고침'],
      modified_remote: ['modified', '온라인에서 고침']
    };
    return {
      workspaceId: entry.link?.cloudWorkspaceId || cloudWorkspaceId || null,
      conflict: entry.conflict,
      local: {
        revision: entry.localRevision,
        updatedAt: entry.localSavedAt || null,
        lessonCount: countLessons(entry.localWorkspace),
        problemCount: countProblems(entry.localWorkspace),
        summary: entry.localWorkspace?.title || ''
      },
      cloud: {
        revision: entry.conflict?.remoteDraftRevision ?? null,
        updatedAt: entry.remoteWorkspace?.updatedAt || null,
        lessonCount: countLessons(entry.remoteWorkspace),
        problemCount: countProblems(entry.remoteWorkspace),
        summary: entry.remoteWorkspace?.title || ''
      },
      diffs: (entry.conflict?.items || []).map(item => {
        const [change, who] = CHANGES[item.status] || ['modified', ''];
        const detail = item.kind === 'workspace' ? '강의 제목 또는 설정이 다름' : [item.lessonTitle, who].filter(Boolean).join(' · ');
        return { id: item.id, title: item.title, lessonTitle: item.lessonTitle, change, detail };
      })
    };
  }

  async function deleteCloudWorkspace({ cloudWorkspaceId } = {}) {
    requireConfigured(); requireAccount();
    return workspaces.deleteWorkspace({ workspaceId: cloudWorkspaceId });
  }

  async function restoreCloudWorkspace({ cloudWorkspaceId } = {}) {
    requireConfigured(); requireAccount();
    return workspaces.restoreWorkspace({ workspaceId: cloudWorkspaceId });
  }

  async function purgeCloudWorkspace({ cloudWorkspaceId } = {}) {
    requireConfigured(); requireAccount();
    try { return await workspaces.purgeWorkspace({ workspaceId: cloudWorkspaceId }); }
    catch (error) {
      // Also the answer of a server that does not have this function yet.
      if (error?.code === 'not_found') throw new CloudError('not_found', { message: '영구 삭제하지 못했습니다. 이미 지운 강의이거나 서버가 아직 영구 삭제를 지원하지 않습니다.' });
      throw error;
    }
  }

  async function listVersions({ cloudWorkspaceId, cursor, limit } = {}) {
    requireConfigured(); requireAccount();
    return workspaces.listVersions({ workspaceId: cloudWorkspaceId, cursor, limit });
  }

  async function createVersion({ cloudWorkspaceId, filename, label } = {}) {
    requireConfigured();
    requireAccount();
    if (collaborationReview === true) {
      await requireReviewOwner(cloudWorkspaceId);
      let revision;
      if (filename) {
        const localState=readLocalState(filename);
        if(localState.link?.accountIdHash!==accountIdHash(auth.getAccountId())||
           localState.link?.cloudWorkspaceId!==cloudWorkspaceId) throw new CloudError('account_mismatch');
        if(localState.digest!==localState.link.lastSyncedDigest) throw new CloudError('state_conflict',{message:'먼저 수업을 동기화해 주세요.'});
        revision=localState.link.lastSyncedRevision;
      } else {
        const remote=await workspaces.getWorkspace({workspaceId:cloudWorkspaceId});
        revision=remote.workspace?.draftRevision;
      }
      checkOperation();
      if(!Number.isSafeInteger(revision)||revision<1) throw new CloudError('state_conflict');
      const result=await workspaces.createVersion({workspaceId:cloudWorkspaceId,label,ifMatch:revision});
      checkOperation();
      return result;
    }
    let manifestObjectId;
    let ifMatch;
    if (filename) {
      const localState = readLocalState(filename);
      ifMatch = localState.link?.lastSyncedRevision;
      const manifestBuf = Buffer.from(JSON.stringify({
        format: 'classtime.manifest',
        version: 1,
        kind: 'workspace_version',
        workspaceId: localState.workspace.id,
        revision: localState.revision,
        createdAt: new Date(now()).toISOString()
      }));
      const stored = await storage.uploadBlob({ purpose: 'workspace_version', buffer: manifestBuf, scope: { workspaceId: cloudWorkspaceId }, skipDedup: false });
      checkOperation();
      manifestObjectId = stored.objectId;
    }
    if (!ifMatch) {
      const remote = await workspaces.getWorkspace({ workspaceId: cloudWorkspaceId });
      ifMatch = remote.workspace?.draftRevision || 1;
    }
    return workspaces.createVersion({ workspaceId: cloudWorkspaceId, label, objectId: manifestObjectId, ifMatch });
  }

  async function listBackups({ cloudWorkspaceId, cursor, limit } = {}) {
    requireConfigured(); requireAccount();
    await requireReviewOwner(cloudWorkspaceId);
    return workspaces.listBackups({ workspaceId: cloudWorkspaceId, cursor, limit });
  }

  async function createBackup({ cloudWorkspaceId, filename } = {}) {
    requireConfigured();
    requireAccount();
    await requireReviewOwner(cloudWorkspaceId);
    // Do not upload a metadata stub as if it were a recoverable archive.
    if (collaborationReview === true) throw new CloudError('state_conflict', { message: '복구 가능한 클라우드 백업 생성은 아직 사용할 수 없습니다.' });
    let manifestObjectId;
    if (filename) {
      const localState = readLocalState(filename);
      const manifestBuf = Buffer.from(JSON.stringify({
        format: 'classtime.manifest',
        version: 1,
        kind: 'backup',
        workspaceId: localState.workspace.id,
        revision: localState.revision,
        createdAt: new Date(now()).toISOString()
      }));
      const stored = await storage.uploadBlob({ purpose: 'backup', buffer: manifestBuf, scope: { workspaceId: cloudWorkspaceId }, skipDedup: collaborationReview === true });
      checkOperation();
      manifestObjectId = stored.objectId;
    }
    await requireReviewOwner(cloudWorkspaceId);
    return workspaces.createBackup({ workspaceId: cloudWorkspaceId, manifestObjectId });
  }

  async function getStorageUsage() {
    requireConfigured(); requireAccount();
    return storage.getStorageUsage();
  }

  async function deleteStorageObject({ objectId } = {}) {
    requireConfigured(); requireAccount();
    return storage.deleteObject({ objectId });
  }

  function getQueueSummary() {
    const accountId = auth.getAccountId?.();
    if (!accountId) return { available: true, pending: 0 };
    return { available: true, pending: queue.countPending({ accountIdHash: accountIdHash(accountId) }) };
  }

  function getQueueState() {
    const accountId = auth.getAccountId?.();
    if (!accountId) return { items: [], pending: 0 };
    const accHash = accountIdHash(accountId);
    const items = queue.list({ accountIdHash: accHash });
    return { items, pending: queue.countPending({ accountIdHash: accHash }) };
  }

  function enqueueSync(filename, { digest = null, cloudWorkspaceId = null } = {}) {
    const { accountId } = requireAccount();
    const accHash = accountIdHash(accountId);
    const localState = readLocalState(filename);
    if ((digest && digest !== localState.digest) || (cloudWorkspaceId && cloudWorkspaceId !== localState.link?.cloudWorkspaceId)) return null;
    if (!localState.link || localState.link.accountIdHash !== accHash) return null;
    const item = queue.enqueue({
      kind: 'draft_sync',
      resourceKey: localState.link.cloudWorkspaceId,
      workspacePath: filename,
      cloudWorkspaceId: localState.link.cloudWorkspaceId,
      payloadRef: filename,
      payloadHash: localState.digest,
      accountIdHash: accHash
    });
    emit('queue_updated', {});
    return item;
  }

  function notifyLocalSave({ filename, reason } = {}) {
    if (!operationCurrent() || !autoSync.enabled || !filename || reason === 'cloud-pull' || reason === 'cloud-download') return;
    const accountId = auth.getAccountId?.();
    if (!accountId) return;
    let localState;
    try { localState = readLocalState(filename); } catch { return; }
    const accHash = accountIdHash(accountId);
    if (!localState.link || localState.link.accountIdHash !== accHash) return;
    if (localState.digest === localState.link.lastSyncedDigest) return;

    const guard = captureListAccount();
    const prev = debounceTimers.get(filename);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      debounceTimers.delete(filename);
      if (closed) return;
      try {
        guard.assertCurrent();
        enqueueSync(filename, { digest: localState.digest, cloudWorkspaceId: localState.link.cloudWorkspaceId });
        if (!status?.systemOffline?.()) void flushQueue();
      } catch (err) { logger(`자동 동기화 예약 실패: ${err.code || err.message}`); }
    }, autoSync.debounceMs);
    debounceTimers.set(filename, timer);
  }

  // A failed transfer waits in the queue with a back-off time; nothing else wakes it when the teacher stops editing.
  function scheduleRetry(accHash) {
    clearTimeout(retryTimer); retryTimer = null;
    if (closed || !autoSync.enabled) return;
    const times = queue.list({ accountIdHash: accHash, status: 'pending' }).map(item => item.nextAttemptAt);
    if (!times.length) return;
    retryTimer = setTimeout(() => { retryTimer = null; if (!closed) void flushQueue(); }, Math.max(1000, Math.min(...times) - now()));
    retryTimer.unref?.();
  }

  async function flushQueue() {
    if (!operationCurrent() || flushing || !api || !workspaces) return { processed: 0 };
    const accountId = auth.getAccountId?.();
    if (!accountId || status?.systemOffline?.()) return { processed: 0 };
    const accHash = accountIdHash(accountId);
    const guard = captureListAccount();
    const current = () => { try { guard.assertCurrent(); return true; } catch { return false; } };
    flushing = true;
    let processed = 0;
    try {
      const running = new Set();
      for (;;) {
        if (!current() || status?.systemOffline?.()) break;
        const item = queue.claimNext({ accountIdHash: accHash, maxGlobal: 2 });
        if (!item) {
          if (running.size === 0) break;
          await Promise.race(running);
          continue;
        }
        const task = (async () => {
          try {
            if (!fs.existsSync(item.workspacePath)) {
              queue.markCompleted(item.id);
              return;
            }
            const res = await operations.run(guard, () => syncWorkspace({ filename: item.workspacePath, background: true }));
            if (!current()) return;
            if (res.status === 'conflict') {
              queue.markPaused(item.id, { status: 'conflict', errorCode: 'revision_conflict', errorMessage: '원격 변경 사항과 충돌했습니다.' });
            } else {
              queue.markCompleted(item.id);
            }
            processed++;
          } catch (error) {
            if (!current()) return;
            const code = error?.code || 'internal';
            if (['unauthorized', 'session_expired', 'session_revoked'].includes(code)) {
              queue.pauseAccountForAuth(accHash);
            } else if (['network_unavailable', 'network_timeout', 'rate_limited', 'upstream_unavailable', 'upstream_timeout'].includes(code)) {
              queue.markRetryableFailure(item.id, { errorCode: code, errorMessage: error.message, retryAfterMs: error.retryAfterMs });
            } else {
              queue.markPaused(item.id, { status: 'failed', errorCode: code, errorMessage: error.message });
            }
          } finally {
            if (current()) emit('queue_updated', {});
          }
        })();
        running.add(task);
        task.finally(() => running.delete(task));
        if (running.size >= 2) await Promise.race(running);
      }
      if (running.size > 0) await Promise.all(running);
      return { processed };
    } finally { flushing = false; scheduleRetry(accHash); }
  }

  function retryQueue({ id = null } = {}) {
    const { accountId } = requireAccount();
    const changed = queue.retryPaused({ accountIdHash: accountIdHash(accountId), id });
    emit('queue_updated', {});
    return { retried: changed };
  }

  function setAutoSync({ enabled, debounceMs } = {}) {
    if (typeof enabled === 'boolean') autoSync.enabled = enabled;
    if (Number.isInteger(debounceMs) && debounceMs >= 100 && debounceMs <= 60_000) autoSync.debounceMs = debounceMs;
    return { ...autoSync };
  }

  function getAutoSync() {
    return { ...autoSync };
  }

  function recoverOnStartup() {
    const resetCount = queue.resetInFlightOnStartup();
    const accountId = auth.getAccountId?.();
    const journals = accountId ? cache.listJournals(accountId) : [];
    return { resetInFlight: resetCount, pendingJournals: journals.length };
  }

  function handleAccountChange(nextAccountId) {
    const nextGeneration = auth.getLoginGeneration?.();
    const changed = lastAccountId !== (nextAccountId || null) || lastLoginGeneration !== nextGeneration;
    if (changed) {
      accountGeneration++;
      if (lastAccountId) queue.pauseAccountForAuth(accountIdHash(lastAccountId));
      for (const timer of debounceTimers.values()) clearTimeout(timer);
      debounceTimers.clear();
      for (const entry of activeTransfers.values()) entry.controller.abort();
      conflicts.clear();
      storage?.clearKnownObjects();
    }
    lastLoginGeneration = nextGeneration;
    if (nextAccountId) {
      queue.resumeAccountAfterAuth(accountIdHash(nextAccountId));
    }
    lastAccountId = nextAccountId || null;
    emit('queue_updated', {});
  }

  function handleConnectivityChange(connectivity) {
    if (operationCurrent() && connectivity === 'online' && auth.getAccountId?.()) {
      void flushQueue();
    }
  }

  function busyReason() {
    if (activeTransfers.size > 0) return '강의를 온라인에 저장하고 있습니다.';
    return null;
  }

  function close() {
    closed = true;
    clearTimeout(retryTimer);
    for (const timer of debounceTimers.values()) clearTimeout(timer);
    debounceTimers.clear();
    for (const entry of activeTransfers.values()) entry.controller.abort();
    activeTransfers.clear();
    queue.close();
  }

  return {
    getStatus,
    listCloudWorkspaces,
    listCloudTrash,
    createCloudWorkspace: accountOperation(createCloudWorkspace),
    openCloudWorkspace: accountOperation(openCloudWorkspace),
    renameCloudWorkspace: accountOperation(renameCloudWorkspace),
    duplicateCloudWorkspace: accountOperation(duplicateCloudWorkspace),
    importLocalFile: accountOperation(importLocalFile),
    getConflictDetail,
    uploadWorkspace: accountOperation(uploadWorkspace),
    syncWorkspace: accountOperation(syncWorkspace),
    pullWorkspace: accountOperation(pullWorkspace),
    downloadWorkspace: accountOperation(downloadWorkspace),
    exportWorkspace: accountOperation(exportWorkspace),
    resolveConflict: accountOperation(resolveConflict),
    cancelTransfer,
    unlinkWorkspace,
    deleteCloudWorkspace: accountOperation(deleteCloudWorkspace),
    restoreCloudWorkspace: accountOperation(restoreCloudWorkspace),
    purgeCloudWorkspace: accountOperation(purgeCloudWorkspace),
    listVersions: accountOperation(listVersions),
    createVersion: accountOperation(createVersion),
    listBackups: accountOperation(listBackups),
    createBackup: accountOperation(createBackup),
    getStorageUsage: accountOperation(getStorageUsage),
    deleteStorageObject: accountOperation(deleteStorageObject),
    getQueueSummary,
    getQueueState,
    enqueueSync,
    notifyLocalSave,
    flushQueue,
    retryQueue,
    setAutoSync,
    getAutoSync,
    recoverOnStartup,
    handleAccountChange,
    handleConnectivityChange,
    busyReason,
    close
  };
}

module.exports = { createCloudWorkspaceSyncEngine, MAX_CONCURRENT_BLOB_UPLOADS };

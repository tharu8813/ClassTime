'use strict';
// Teacher-only cloud:workspace-* IPC handlers (electron/ipc-security.cjs enforces teacher boundary).
const path = require('node:path');
const { CloudError, toPublicError } = require('../errors.cjs');
const { CONFLICT_STRATEGIES } = require('./conflict.cjs');

const WORKSPACE_CLOUD_CHANNELS = Object.freeze([
  'cloud:workspace-status',
  'cloud:workspace-sync-status',
  'cloud:workspace-list',
  'cloud:workspace-trash',
  'cloud:workspace-create',
  'cloud:workspace-open',
  'cloud:workspace-rename',
  'cloud:workspace-duplicate',
  'cloud:workspace-upload',
  'cloud:workspace-sync',
  'cloud:workspace-pull',
  'cloud:workspace-download',
  'cloud:workspace-export',
  'cloud:workspace-export-local',
  'cloud:workspace-import-local',
  'cloud:workspace-conflict-detail',
  'cloud:workspace-conflict-resolve',
  'cloud:workspace-cancel',
  'cloud:workspace-unlink',
  'cloud:workspace-delete',
  'cloud:workspace-restore',
  'cloud:workspace-purge',
  'cloud:workspace-versions',
  'cloud:workspace-version-create',
  'cloud:workspace-backups',
  'cloud:workspace-backup-create',
  'cloud:workspace-storage-usage',
  'cloud:workspace-quota',
  'cloud:workspace-queue-state',
  'cloud:workspace-queue-retry',
  'cloud:workspace-queue-flush',
  'cloud:workspace-auto-sync'
]);

const CONFLICT_STRATEGY_ALIASES = Object.freeze({
  keep_local: 'force_push_local_over_remote',
  use_cloud: 'replace_local_with_remote',
  save_copy: 'save_local_copy_and_pull'
});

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
  if (error instanceof CloudError) return { ok: false, error: toPublicError(error) };
  // The lock message names the local file path and is too long for the generic case below, which used
  // to turn it into '서버에서 문제가 생겼습니다' although the server answered normally.
  if (error?.code === 'CLASSTIME_WORKSPACE_LOCKED') return { ok: false, error: toPublicError(new CloudError('workspace_locked')) };
  if (error && typeof error.message === 'string' && error.message.length <= 200 && !/[\u0000-\u001f<>]/.test(error.message)) {
    return { ok: false, error: { code: 'invalid_request', message: error.message } };
  }
  return { ok: false, error: toPublicError(error) };
}

function registerCloudWorkspaceHandlers(ipc, { engine, workspaceApi, dialog = null, reviewAuth = null } = {}) {
  if (!engine || !workspaceApi) throw new TypeError('engine and workspaceApi are required');

  const openFilename = () => workspaceApi.hasOpenWorkspace() ? workspaceApi.getFilename() : null;
  function captureDialogLogin(){
    if(!reviewAuth)return ()=>{};
    const id=reviewAuth.getAccountId(),generation=reviewAuth.getLoginGeneration();
    if(!id)throw new CloudError('unauthorized');
    return ()=>{if(reviewAuth.getAccountId()!==id||reviewAuth.getLoginGeneration()!==generation)throw new CloudError('sync_cancelled');};
  }

  async function chooseTargetPath(defaultName = 'ClassTime') {
    if (!dialog) throw new CloudError('invalid_request', { message: '저장 경로가 필요합니다.' });
    const safe = String(defaultName || 'ClassTime').trim().slice(0, 120).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'ClassTime';
    const res = await dialog.showSaveDialog({
      title: '워크스페이스 저장 위치 선택',
      defaultPath: `${safe}.classworkspace`,
      filters: [{ name: 'ClassTime 교사 워크스페이스', extensions: ['classworkspace'] }]
    });
    if (res.canceled || !res.filePath) return null;
    return res.filePath.toLowerCase().endsWith('.classworkspace') ? res.filePath : `${res.filePath}.classworkspace`;
  }

  ipc.handle('cloud:workspace-status', async (_e, payload) => {
    try {
      assertKeys(payload, []);
      return { ok: true, status: engine.getStatus(openFilename()) };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-sync-status', async (_e, payload) => {
    try {
      assertKeys(payload, ['workspaceId']);
      return { ok: true, status: engine.getStatus(openFilename()) };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-list', async (_e, payload) => {
    try {
      assertKeys(payload, ['cursor', 'limit', 'q', 'organizationId']);
      const res = await engine.listCloudWorkspaces({ cursor: payload?.cursor, limit: payload?.limit, q: payload?.q, organizationId: payload?.organizationId });
      return { ok: true, ...res };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-trash', async (_e, payload) => {
    try {
      assertKeys(payload, ['cursor', 'limit']);
      const res = await engine.listCloudTrash({ cursor: payload?.cursor, limit: payload?.limit });
      return { ok: true, ...res };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-create', async (_e, payload) => {
    try {
      assertKeys(payload, ['title', 'description', 'settings', 'organizationId']);
      const created = await engine.createCloudWorkspace({
        title: payload?.title,
        description: payload?.description,
        settings: payload?.settings,
        organizationId: payload?.organizationId
      });
      const opened = workspaceApi.openPath ? await workspaceApi.openPath(created.targetPath) : {};
      return { ok: true, ...opened, cloud: { workspaceId: created.cloudWorkspaceId, draftRevision: created.draftRevision } };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-open', async (_e, payload) => {
    try {
      assertKeys(payload, ['workspaceId', 'cloudWorkspaceId']);
      const cloudWorkspaceId = assertUuid(payload?.cloudWorkspaceId || payload?.workspaceId);
      const res = await engine.openCloudWorkspace({ cloudWorkspaceId });
      const opened = workspaceApi.openPath ? await workspaceApi.openPath(res.targetPath) : {};
      return { ok: true, ...opened, cloud: { workspaceId: cloudWorkspaceId, draftRevision: res.draftRevision ?? res.link?.lastSyncedRevision ?? 1 } };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-rename', async (_e, payload) => {
    try {
      assertKeys(payload, ['workspaceId', 'cloudWorkspaceId', 'title']);
      const cloudWorkspaceId = assertUuid(payload?.cloudWorkspaceId || payload?.workspaceId);
      const workspace = await engine.renameCloudWorkspace({ cloudWorkspaceId, title: payload?.title });
      return { ok: true, workspace };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-duplicate', async (_e, payload) => {
    try {
      assertKeys(payload, ['workspaceId', 'cloudWorkspaceId', 'title']);
      const cloudWorkspaceId = assertUuid(payload?.cloudWorkspaceId || payload?.workspaceId);
      const res = await engine.duplicateCloudWorkspace({ cloudWorkspaceId, title: payload?.title });
      return { ok: true, ...res };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-upload', async (_e, payload) => {
    try {
      assertKeys(payload, ['title', 'organizationId', 'transferId']);
      const filename = workspaceApi.getFilename();
      return { ok: true, ...(await engine.uploadWorkspace({ filename, title: payload?.title, organizationId: payload?.organizationId, transferId: payload?.transferId })) };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-sync', async (_e, payload) => {
    try {
      assertKeys(payload, ['force', 'transferId', 'workspaceId', 'workspace', 'revision']);
      const filename = workspaceApi.getFilename();
      // The lecture is open in the editor: a newer server copy is reported (remote_newer), never written under it.
      return { ok: true, ...(await engine.syncWorkspace({ filename, force: payload?.force === true, transferId: payload?.transferId, background: true })) };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-pull', async (_e, payload) => {
    try {
      assertKeys(payload, ['transferId']);
      const filename = workspaceApi.getFilename();
      return { ok: true, ...(await engine.pullWorkspace({ filename, transferId: payload?.transferId })) };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-download', async (_e, payload) => {
    try {
      assertKeys(payload, ['cloudWorkspaceId', 'targetPath', 'title', 'transferId']);
      const cloudWorkspaceId = assertUuid(payload?.cloudWorkspaceId);
      const current=captureDialogLogin();
      const targetPath = typeof payload?.targetPath === 'string' && payload.targetPath ? path.resolve(payload.targetPath) : await chooseTargetPath(payload?.title);
      current();
      if (!targetPath) return { ok: true, canceled: true };
      return { ok: true, ...(await engine.downloadWorkspace({ cloudWorkspaceId, targetPath, linkToCloud: true, transferId: payload?.transferId })) };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-export', async (_e, payload) => {
    try {
      assertKeys(payload, ['cloudWorkspaceId', 'workspaceId', 'targetPath', 'title', 'transferId']);
      const cloudWorkspaceId = assertUuid(payload?.cloudWorkspaceId || payload?.workspaceId);
      const current=captureDialogLogin();
      const targetPath = typeof payload?.targetPath === 'string' && payload.targetPath ? path.resolve(payload.targetPath) : await chooseTargetPath(payload?.title);
      current();
      if (!targetPath) return { ok: true, canceled: true };
      const res = await engine.exportWorkspace({ cloudWorkspaceId, targetPath, transferId: payload?.transferId });
      return { ok: true, path: res.targetPath, ...res };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-export-local', async (_e, payload) => {
    try {
      assertKeys(payload, ['cloudWorkspaceId', 'workspaceId', 'targetPath', 'title', 'transferId']);
      const cloudWorkspaceId = assertUuid(payload?.cloudWorkspaceId || payload?.workspaceId);
      const current=captureDialogLogin();
      const targetPath = typeof payload?.targetPath === 'string' && payload.targetPath ? path.resolve(payload.targetPath) : await chooseTargetPath(payload?.title);
      current();
      if (!targetPath) return { ok: true, canceled: true };
      const res = await engine.exportWorkspace({ cloudWorkspaceId, targetPath, transferId: payload?.transferId });
      return { ok: true, path: res.targetPath, ...res };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-import-local', async (_e, payload) => {
    try {
      assertKeys(payload, ['step', 'path', 'filePath', 'title', 'organizationId', 'duplicateMode', 'transferId']);
      const current=captureDialogLogin();
      if (payload?.step === 'pick') {
        if (!dialog?.showOpenDialog) throw new CloudError('invalid_request', { message: '파일 선택 창을 열 수 없습니다.' });
        const picked = await dialog.showOpenDialog({
          title: '가져올 .classworkspace 파일 선택',
          filters: [{ name: 'ClassTime 교사 워크스페이스', extensions: ['classworkspace'] }],
          properties: ['openFile']
        });
        current();
        if (picked.canceled || !picked.filePaths?.length) return { ok: true, canceled: true };
        const filePath = reviewAuth ? workspaceApi.assertStandaloneSource(picked.filePaths[0]) : picked.filePaths[0];
        const { WorkspaceStore } = require('../../../core/workspace-store.cjs');
        const store = new WorkspaceStore(filePath, { readOnly: true });
        try {
          const loaded = store.load();
          const lessons = loaded.workspace?.lessons || [];
          return {
            ok: true,
            canceled: false,
            path: filePath,
            title: loaded.workspace?.title || path.basename(filePath, '.classworkspace'),
            lessonCount: lessons.length,
            problemCount: lessons.reduce((n, l) => n + (l.problems?.length || 0), 0)
          };
        } finally { store.close(); }
      }
      // Import always creates a new cloud workspace. Refuse a mode it would silently ignore.
      if (payload?.duplicateMode !== undefined && payload.duplicateMode !== 'create_copy') {
        throw new CloudError('invalid_request', { message: '지원하지 않는 중복 처리 방식입니다.' });
      }
      const sourcePath = payload?.path || payload?.filePath;
      const transferId = payload?.transferId === undefined ? undefined : assertUuid(payload.transferId);
      const res = await engine.importLocalFile({ sourcePath, title: payload?.title, organizationId: payload?.organizationId, transferId });
      return { ok: true, ...res };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-conflict-detail', async (_e, payload) => {
    try {
      assertKeys(payload, ['workspaceId', 'cloudWorkspaceId']);
      const detail = engine.getConflictDetail({ filename: openFilename(), cloudWorkspaceId: payload?.cloudWorkspaceId || payload?.workspaceId });
      return { ok: true, conflict: detail };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-conflict-resolve', async (_e, payload) => {
    try {
      assertKeys(payload, ['strategy', 'workspaceId', 'cloudWorkspaceId', 'copyTargetPath', 'transferId']);
      const strategy = CONFLICT_STRATEGY_ALIASES[payload?.strategy] || payload?.strategy;
      if (!CONFLICT_STRATEGIES.includes(strategy)) throw new CloudError('invalid_request');
      const filename = workspaceApi.getFilename();
      const current=captureDialogLogin();
      let copyTargetPath = typeof payload?.copyTargetPath === 'string' && payload.copyTargetPath ? path.resolve(payload.copyTargetPath) : null;
      if (['keep_local_save_remote_copy', 'save_local_copy_and_pull'].includes(strategy) && !copyTargetPath) {
        copyTargetPath = await chooseTargetPath(`${path.basename(filename, '.classworkspace')}_copy`);
        if (!copyTargetPath) return { ok: true, canceled: true };
      }
      current();
      if(workspaceApi.getFilename()!==filename)throw new CloudError('sync_cancelled');
      const resolved = await engine.resolveConflict({ filename, strategy, copyTargetPath, transferId: payload?.transferId });
      if (!resolved.localChanged) return { ok: true, ...resolved };
      // The file now holds the server copy: hand it to the editor, which still shows the old content.
      const opened = (workspaceApi.openPath && await workspaceApi.openPath(filename)) || { workspace: resolved.saved.workspace, revision: resolved.saved.revision };
      return { ok: true, ...resolved, ...opened, cloud: { workspaceId: resolved.cloudWorkspaceId } };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-cancel', async (_e, payload) => {
    try {
      assertKeys(payload, ['transferId']);
      if (typeof payload?.transferId !== 'string' || !payload.transferId) throw new CloudError('invalid_request');
      return { ok: true, cancelled: engine.cancelTransfer({ transferId: payload.transferId }) };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-unlink', async (_e, payload) => {
    try {
      assertKeys(payload, []);
      return { ok: true, ...engine.unlinkWorkspace({ filename: workspaceApi.getFilename() }) };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-delete', async (_e, payload) => {
    try {
      assertKeys(payload, ['cloudWorkspaceId', 'workspaceId']);
      return { ok: true, data: await engine.deleteCloudWorkspace({ cloudWorkspaceId: assertUuid(payload?.cloudWorkspaceId || payload?.workspaceId) }) };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-restore', async (_e, payload) => {
    try {
      assertKeys(payload, ['cloudWorkspaceId', 'workspaceId']);
      return { ok: true, data: await engine.restoreCloudWorkspace({ cloudWorkspaceId: assertUuid(payload?.cloudWorkspaceId || payload?.workspaceId) }) };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-purge', async (_e, payload) => {
    try {
      assertKeys(payload, ['cloudWorkspaceId', 'workspaceId']);
      return { ok: true, data: await engine.purgeCloudWorkspace({ cloudWorkspaceId: assertUuid(payload?.cloudWorkspaceId || payload?.workspaceId) }) };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-versions', async (_e, payload) => {
    try {
      assertKeys(payload, ['cloudWorkspaceId', 'cursor', 'limit']);
      return { ok: true, ...(await engine.listVersions({ cloudWorkspaceId: assertUuid(payload?.cloudWorkspaceId), cursor: payload?.cursor, limit: payload?.limit })) };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-version-create', async (_e, payload) => {
    try {
      assertKeys(payload, ['cloudWorkspaceId', 'label']);
      return { ok: true, data: await engine.createVersion({ cloudWorkspaceId: assertUuid(payload?.cloudWorkspaceId), filename: openFilename(), label: payload?.label }) };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-backups', async (_e, payload) => {
    try {
      assertKeys(payload, ['cloudWorkspaceId', 'cursor', 'limit']);
      return { ok: true, ...(await engine.listBackups({ cloudWorkspaceId: assertUuid(payload?.cloudWorkspaceId), cursor: payload?.cursor, limit: payload?.limit })) };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-backup-create', async (_e, payload) => {
    try {
      assertKeys(payload, ['cloudWorkspaceId']);
      return { ok: true, data: await engine.createBackup({ cloudWorkspaceId: assertUuid(payload?.cloudWorkspaceId), filename: openFilename() }) };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-storage-usage', async (_e, payload) => {
    try {
      assertKeys(payload, []);
      return { ok: true, usage: await engine.getStorageUsage() };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-quota', async (_e, payload) => {
    try {
      assertKeys(payload, []);
      return { ok: true, usage: await engine.getStorageUsage() };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-queue-state', async (_e, payload) => {
    try {
      assertKeys(payload, []);
      return { ok: true, ...engine.getQueueState() };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-queue-retry', async (_e, payload) => {
    try {
      assertKeys(payload, ['id']);
      return { ok: true, ...engine.retryQueue({ id: payload?.id }) };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-queue-flush', async (_e, payload) => {
    try {
      assertKeys(payload, []);
      return { ok: true, ...(await engine.flushQueue()) };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-auto-sync', async (_e, payload) => {
    try {
      assertKeys(payload, ['enabled', 'debounceMs']);
      if (payload && ('enabled' in payload || 'debounceMs' in payload)) {
        return { ok: true, autoSync: engine.setAutoSync({ enabled: payload.enabled, debounceMs: payload.debounceMs }) };
      }
      return { ok: true, autoSync: engine.getAutoSync() };
    } catch (error) { return failure(error); }
  });
}

module.exports = { WORKSPACE_CLOUD_CHANNELS, registerCloudWorkspaceHandlers };

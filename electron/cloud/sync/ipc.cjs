'use strict';
// Teacher-only cloud:workspace-* IPC handlers (electron/ipc-security.cjs enforces teacher boundary).
const path = require('node:path');
const { CloudError, toPublicError } = require('../errors.cjs');
const { CONFLICT_STRATEGIES } = require('./conflict.cjs');

const WORKSPACE_CLOUD_CHANNELS = Object.freeze([
  'cloud:workspace-status',
  'cloud:workspace-list',
  'cloud:workspace-upload',
  'cloud:workspace-sync',
  'cloud:workspace-pull',
  'cloud:workspace-download',
  'cloud:workspace-export',
  'cloud:workspace-conflict-resolve',
  'cloud:workspace-cancel',
  'cloud:workspace-unlink',
  'cloud:workspace-delete',
  'cloud:workspace-restore',
  'cloud:workspace-versions',
  'cloud:workspace-version-create',
  'cloud:workspace-backups',
  'cloud:workspace-backup-create',
  'cloud:workspace-storage-usage',
  'cloud:workspace-queue-state',
  'cloud:workspace-queue-retry',
  'cloud:workspace-queue-flush',
  'cloud:workspace-auto-sync'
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
  if (error instanceof CloudError) return { ok: false, error: toPublicError(error) };
  if (error && typeof error.message === 'string' && error.message.length <= 200 && !/[\u0000-\u001f<>]/.test(error.message)) {
    return { ok: false, error: { code: 'invalid_request', message: error.message } };
  }
  return { ok: false, error: toPublicError(error) };
}

function registerCloudWorkspaceHandlers(ipc, { engine, workspaceApi, dialog = null } = {}) {
  if (!engine || !workspaceApi) throw new TypeError('engine and workspaceApi are required');

  const openFilename = () => workspaceApi.hasOpenWorkspace() ? workspaceApi.getFilename() : null;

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

  ipc.handle('cloud:workspace-list', async (_e, payload) => {
    try {
      assertKeys(payload, ['cursor', 'limit']);
      const res = await engine.listCloudWorkspaces({ cursor: payload?.cursor, limit: payload?.limit });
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
      assertKeys(payload, ['force', 'transferId']);
      const filename = workspaceApi.getFilename();
      return { ok: true, ...(await engine.syncWorkspace({ filename, force: payload?.force === true, transferId: payload?.transferId })) };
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
      const targetPath = typeof payload?.targetPath === 'string' && payload.targetPath ? path.resolve(payload.targetPath) : await chooseTargetPath(payload?.title);
      if (!targetPath) return { ok: true, canceled: true };
      return { ok: true, ...(await engine.downloadWorkspace({ cloudWorkspaceId, targetPath, linkToCloud: true, transferId: payload?.transferId })) };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-export', async (_e, payload) => {
    try {
      assertKeys(payload, ['cloudWorkspaceId', 'targetPath', 'title', 'transferId']);
      const cloudWorkspaceId = assertUuid(payload?.cloudWorkspaceId);
      const targetPath = typeof payload?.targetPath === 'string' && payload.targetPath ? path.resolve(payload.targetPath) : await chooseTargetPath(payload?.title);
      if (!targetPath) return { ok: true, canceled: true };
      return { ok: true, ...(await engine.exportWorkspace({ cloudWorkspaceId, targetPath, transferId: payload?.transferId })) };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-conflict-resolve', async (_e, payload) => {
    try {
      assertKeys(payload, ['strategy', 'copyTargetPath', 'transferId']);
      if (!CONFLICT_STRATEGIES.includes(payload?.strategy)) throw new CloudError('invalid_request');
      const filename = workspaceApi.getFilename();
      let copyTargetPath = typeof payload?.copyTargetPath === 'string' && payload.copyTargetPath ? path.resolve(payload.copyTargetPath) : null;
      if (['keep_local_save_remote_copy', 'save_local_copy_and_pull'].includes(payload.strategy) && !copyTargetPath) {
        copyTargetPath = await chooseTargetPath(`${path.basename(filename, '.classworkspace')}_copy`);
        if (!copyTargetPath) return { ok: true, canceled: true };
      }
      return { ok: true, ...(await engine.resolveConflict({ filename, strategy: payload.strategy, copyTargetPath, transferId: payload?.transferId })) };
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
      assertKeys(payload, ['cloudWorkspaceId']);
      return { ok: true, data: await engine.deleteCloudWorkspace({ cloudWorkspaceId: assertUuid(payload?.cloudWorkspaceId) }) };
    } catch (error) { return failure(error); }
  });

  ipc.handle('cloud:workspace-restore', async (_e, payload) => {
    try {
      assertKeys(payload, ['cloudWorkspaceId']);
      return { ok: true, data: await engine.restoreCloudWorkspace({ cloudWorkspaceId: assertUuid(payload?.cloudWorkspaceId) }) };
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

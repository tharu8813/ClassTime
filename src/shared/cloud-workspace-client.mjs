// Phase 4C: Cloud workspace client, quota/plan summaries, sync state descriptors, and list helpers.
// Keeps pure formatting/filtering logic decoupled from Electron IPC so it is easy to test and reuse.
import { api } from './dom.mjs';

export const PLAN_POLICIES = Object.freeze({
  free: { code: 'free', label: 'Free', storageBytes: 3 * 1024 ** 3, shared: false, maxWorkspaces: null },
  pro: { code: 'pro', label: 'Pro', storageBytes: 10 * 1024 ** 3, shared: false, maxWorkspaces: null },
  education: { code: 'education', label: 'Education', storageBytes: 50 * 1024 ** 3, shared: true, maxWorkspaces: null }
});

const ACCESS_LABELS = Object.freeze({
  free: '무료 플랜',
  active: '구독 이용 중',
  organization_grace: '기관 유예 기간',
  read_only: '읽기 전용'
});

export const SYNC_STATES = Object.freeze([
  'saved', 'saving', 'syncing', 'offline', 'pending', 'failed', 'conflict', 'auth_expired', 'removed'
]);
// Sync answers that mean the lecture is gone for this account (deleted elsewhere or access removed): retrying cannot help.
export const REMOVED_CODES = Object.freeze(['not_found', 'gone', 'forbidden']);

const stripIpcPrefix = message => String(message || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function formatBytes(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = n / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index++;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(value >= 10 ? 1 : 2).replace(/\.00$/, '')} ${units[index]}`;
}

export function formatDateTime(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${d} ${hh}:${mm}`;
}

export function formatRelativeTime(iso, now = Date.now()) {
  if (!iso) return '—';
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) return '—';
  const diffSec = Math.round((now - ms) / 1000);
  if (diffSec < 60) return '방금 전';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}분 전`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}시간 전`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return `${diffDay}일 전`;
  return formatDateTime(iso);
}

export const FREE_LAUNCH_DEFAULTS = Object.freeze({
  storageBytes: 200_000_000,
  maxWorkspaceStorageBytes: 50_000_000,
  maxFileBytes: 10_000_000,
  maxPublishedWorkspaces: 5,
  maxStudentsPerWorkspace: 40,
  maxWorkspaces: null
});

export function computeQuotaSummary(entitlements, usage) {
  const serviceMode = entitlements?.serviceMode === 'free_open_launch' ? 'free_open_launch' : 'standard';
  const isFreeLaunch = serviceMode === 'free_open_launch';
  const rawPlan = String(entitlements?.planCode || usage?.planCode || 'free').toLowerCase();
  const policy = PLAN_POLICIES[rawPlan] || PLAN_POLICIES.free;
  const limitFromEntitlements = Number(entitlements?.limits?.storageBytes);
  const limitFromUsage = Number(usage?.limitBytes);
  const fallbackBytes = isFreeLaunch ? FREE_LAUNCH_DEFAULTS.storageBytes : policy.storageBytes;
  const limitBytes = Number.isFinite(limitFromEntitlements) && limitFromEntitlements > 0
    ? limitFromEntitlements
    : (Number.isFinite(limitFromUsage) && limitFromUsage > 0 ? limitFromUsage : fallbackBytes);
  const usedBytes = Math.max(0, Number(usage?.usedBytes ?? usage?.storageUsedBytes ?? 0) || 0);
  const remainingBytes = Math.max(0, limitBytes - usedBytes);
  const percent = limitBytes > 0 ? Math.min(100, Math.round((usedBytes / limitBytes) * 100)) : 0;
  const warningLevel = usedBytes >= limitBytes ? 'exceeded' : percent >= 85 ? 'near' : 'normal';
  const accessState = entitlements?.accessState || (policy.code === 'free' ? 'free' : 'active');
  const accessLabel = isFreeLaunch ? '무료 교육 정책 적용' : (ACCESS_LABELS[accessState] || '무료 플랜');
  const canWrite = entitlements?.canWrite !== false;

  const numOrNull = value => {
    if (value === null || value === undefined) return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  };

  return {
    serviceMode,
    isFreeLaunch,
    launchNotice: entitlements?.launchNotice || null,
    planCode: policy.code,
    planLabel: isFreeLaunch ? '무료 교육' : policy.label,
    isShared: isFreeLaunch ? false : policy.shared,
    usedBytes,
    limitBytes,
    remainingBytes,
    percent,
    warningLevel,
    accessState,
    accessLabel,
    accessEnd: entitlements?.accessEnd || null,
    canWrite,
    upgradeComingSoon: !isFreeLaunch,
    maxWorkspacesUnlimited: entitlements?.limits?.maxWorkspaces == null,
    maxWorkspaces: numOrNull(entitlements?.limits?.maxWorkspaces),
    maxPublishedWorkspaces: numOrNull(entitlements?.limits?.maxPublishedWorkspaces) ?? (isFreeLaunch ? FREE_LAUNCH_DEFAULTS.maxPublishedWorkspaces : null),
    maxStudentsPerWorkspace: numOrNull(entitlements?.limits?.maxStudentsPerWorkspace) ?? (isFreeLaunch ? FREE_LAUNCH_DEFAULTS.maxStudentsPerWorkspace : null),
    maxWorkspaceStorageBytes: numOrNull(entitlements?.limits?.maxWorkspaceStorageBytes) ?? (isFreeLaunch ? FREE_LAUNCH_DEFAULTS.maxWorkspaceStorageBytes : null),
    maxFileBytes: numOrNull(entitlements?.limits?.maxFileBytes) ?? (isFreeLaunch ? FREE_LAUNCH_DEFAULTS.maxFileBytes : null)
  };
}

export function describeSyncState(state, { isCloud = true, pendingCount = 0, lastError = '' } = {}) {
  const code = SYNC_STATES.includes(state) ? state : (isCloud ? 'saved' : 'saved');
  switch (code) {
    case 'saving':
      return {
        code: 'saving',
        label: '저장 중…',
        shortLabel: '저장 중…',
        tone: 'info',
        icon: 'refresh',
        detail: '이 PC에 저장하고 있습니다.',
        actionable: false
      };
    case 'syncing':
      return {
        code: 'syncing',
        label: '온라인에 저장하는 중…',
        shortLabel: '저장하는 중…',
        tone: 'info',
        icon: 'cloud',
        detail: '고친 내용을 온라인에 저장하고 있습니다.',
        actionable: false
      };
    case 'offline':
      return {
        code: 'offline',
        label: '오프라인 · 이 PC에 저장됨',
        shortLabel: '오프라인',
        tone: 'warn',
        icon: 'cloudOff',
        detail: '인터넷에 연결되어 있지 않습니다. 계속 편집할 수 있고, 연결되면 온라인에 저장합니다.',
        actionable: false
      };
    case 'pending':
      return {
        code: 'pending',
        label: '온라인 저장 대기',
        shortLabel: '온라인 저장 대기',
        tone: 'info',
        icon: 'cloud',
        detail: pendingCount > 1 ? `아직 온라인에 저장하지 않은 변경이 ${pendingCount}건 있습니다. 누르면 지금 저장합니다.` : '아직 온라인에 저장하지 않은 변경이 있습니다. 누르면 지금 저장합니다.',
        actionable: true
      };
    case 'failed':
      return {
        code: 'failed',
        label: '온라인에 저장하지 못함',
        shortLabel: '저장하지 못함',
        tone: 'err',
        icon: 'error',
        detail: `${lastError || '온라인에 저장하지 못했습니다.'} 이 PC에는 저장되어 있습니다. 누르면 다시 시도합니다.`,
        actionable: true
      };
    case 'conflict':
      return {
        code: 'conflict',
        label: '온라인 내용과 다름',
        shortLabel: '온라인 내용과 다름',
        tone: 'warn',
        icon: 'warning',
        detail: '다른 곳에서 고친 내용이 있습니다. 누르면 어느 내용을 쓸지 고를 수 있습니다.',
        actionable: true
      };
    case 'auth_expired':
      return {
        code: 'auth_expired',
        label: '로그인 만료 · 이 PC에 저장됨',
        shortLabel: '로그인 만료',
        tone: 'warn',
        icon: 'lock',
        detail: '작업 내용은 이 PC에 저장되어 있습니다. 다시 로그인하면 온라인에 저장합니다.',
        actionable: true
      };
    case 'removed':
      return {
        code: 'removed',
        label: '온라인 강의 없음 · 이 PC에 저장됨',
        shortLabel: '온라인 강의 없음',
        tone: 'err',
        icon: 'warning',
        detail: '이 강의가 다른 곳에서 삭제되었거나 접근 권한이 없어졌습니다. 작업 내용은 이 PC에 남아 있습니다. 누르면 할 일을 고를 수 있습니다.',
        actionable: true
      };
    case 'saved':
    default:
      return {
        code: 'saved',
        label: isCloud ? '온라인에 저장됨' : '저장됨',
        shortLabel: '저장됨',
        tone: 'ok',
        icon: 'checkCircle',
        detail: isCloud ? '이 PC와 온라인에 모두 저장되었습니다.' : '이 PC에 저장되었습니다.',
        actionable: false
      };
  }
}

export function filterAndSortWorkspaces(items, { query = '', sortBy = 'updatedDesc', includeDeleted = false } = {}) {
  const list = Array.isArray(items) ? items : [];
  const q = String(query || '').trim().toLocaleLowerCase();
  const filtered = list.filter(item => {
    if (!item || typeof item !== 'object') return false;
    const deleted = Boolean(item.deletedAt);
    if (includeDeleted ? !deleted : deleted) return false;
    if (!q) return true;
    const title = String(item.title || '').toLocaleLowerCase();
    const desc = String(item.description || '').toLocaleLowerCase();
    return title.includes(q) || desc.includes(q);
  });

  const time = value => {
    const ms = value ? new Date(value).getTime() : 0;
    return Number.isFinite(ms) ? ms : 0;
  };
  return filtered.sort((a, b) => {
    if (sortBy === 'createdDesc') return time(b.createdAt) - time(a.createdAt);
    if (sortBy === 'titleAsc') return String(a.title || '').localeCompare(String(b.title || ''), 'ko');
    if (sortBy === 'sizeDesc') return (Number(b.sizeBytes) || 0) - (Number(a.sizeBytes) || 0);
    return time(b.updatedAt) - time(a.updatedAt);
  });
}

export function createCloudWorkspaceClient({
  invoke = (...args) => api.invoke?.(...args),
  onCloudChange = cb => (typeof api.onCloudChange === 'function' ? api.onCloudChange(cb) : () => {}),
  onCloudWorkspaceChange = cb => (typeof api.onCloudWorkspaceChange === 'function' ? api.onCloudWorkspaceChange(cb) : () => {})
} = {}) {
  const call = async (channel, payload) => {
    if (typeof invoke !== 'function') {
      return { ok: false, error: { code: 'not_ready', message: '온라인 강의를 사용할 수 없는 환경입니다.' } };
    }
    try {
      const result = await invoke(channel, payload);
      return result === undefined ? { ok: true } : result;
    } catch (error) {
      const raw = stripIpcPrefix(error?.message);
      if (/No handler registered/i.test(raw)) {
        return { ok: false, error: { code: 'not_ready', message: '온라인 강의를 준비하고 있습니다. 잠시 후 다시 시도하세요.' } };
      }
      return { ok: false, error: { code: error?.code || 'internal', message: raw || '요청을 처리하지 못했습니다.' } };
    }
  };

  // The server names a trashed lecture by workspaceId; the lists and their actions use id everywhere.
  const trashRows = result => (Array.isArray(result?.items)
    ? { ...result, items: result.items.map(item => ({ ...item, id: item.id ?? item.workspaceId })) } : result);

  return {
    getAuthState: () => call('cloud:auth-state'),
    getStatus: opts => call('cloud:status', opts),
    getEntitlements: () => call('cloud:entitlements'),
    getQuota: () => call('cloud:workspace-quota'),
    listWorkspaces: opts => call('cloud:workspace-list', opts),
    listTrash: async opts => trashRows(await call('cloud:workspace-trash', opts)),
    createWorkspace: payload => call('cloud:workspace-create', payload),
    openWorkspace: payload => call('cloud:workspace-open', payload),
    renameWorkspace: payload => call('cloud:workspace-rename', payload),
    duplicateWorkspace: payload => call('cloud:workspace-duplicate', payload),
    deleteWorkspace: payload => call('cloud:workspace-delete', payload),
    restoreWorkspace: payload => call('cloud:workspace-restore', payload),
    purgeWorkspace: payload => call('cloud:workspace-purge', payload),
    importLocalWorkspace: payload => call('cloud:workspace-import-local', payload),
    exportLocalWorkspace: payload => call('cloud:workspace-export-local', payload),
    syncNow: payload => call('cloud:workspace-sync', payload),
    getSyncStatus: payload => call('cloud:workspace-sync-status', payload),
    getConflictDetail: payload => call('cloud:workspace-conflict-detail', payload),
    resolveConflict: payload => call('cloud:workspace-conflict-resolve', payload),
    subscribe(callback) {
      const stopAuth = onCloudChange(payload => callback?.({ type: 'cloud', payload }));
      const stopWs = onCloudWorkspaceChange(payload => callback?.({ type: 'workspace', payload }));
      return () => { stopAuth?.(); stopWs?.(); };
    }
  };
}

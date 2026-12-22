// Phase 4C: Cloud Workspace Manager, Storage Quota Card, Local Import Dialog, and Sync Conflict Dialog.
import { el, action, clear, labeled, closeDialog, confirmAction, toast } from './dom.mjs';
import { svgIcon } from './icons.mjs';
import { languageBar } from './language-bar.mjs';
import { createOnlineDialog, emptyState, loadingState, moreMenu, pill as createPill, section } from './online-ui.mjs';
import { collaborationCapabilities, filterCollaborationScope } from './cloud-collaboration-review.mjs';
import { bindCollaborationReview } from './cloud-collaboration-session.mjs';
import { createCollaborationDialogs } from './cloud-collaboration-dialogs.mjs';
import { setTeacherInboxSource } from './notification-center.mjs';
import {
  createCloudWorkspaceClient,
  computeQuotaSummary,
  describeSyncState,
  filterAndSortWorkspaces,
  formatBytes,
  formatDateTime,
  formatRelativeTime
} from './cloud-workspace-client.mjs';

const SORT_OPTIONS = Object.freeze([
  ['updatedDesc', '최근 수정 순'],
  ['createdDesc', '최근 만든 순'],
  ['titleAsc', '이름 순']
]);

// After one of these the rest of a batch would fail the same way, so it stops there.
const BATCH_STOP_CODES = new Set(['network_unavailable', 'network_timeout', 'unauthorized', 'session_expired', 'account_mismatch', 'sync_cancelled', 'rate_limited', 'upstream_unavailable', 'maintenance', 'not_ready']);
const LIST_PAGES = 20;

/** Every page of a server list as one answer. A page that fails fails the list: a short list must not look complete. */
async function listAll(request) {
  const first = await request();
  if (!Array.isArray(first?.items)) return first;
  const items = [...first.items];
  let cursor = first.page?.nextCursor;
  for (let page = 1; cursor && page < LIST_PAGES; page++) {
    const next = await request({ cursor });
    if (next?.ok === false) return next;
    items.push(...(next?.items || []));
    cursor = next?.page?.nextCursor;
  }
  return { ...first, items };
}

/** 「가」, 「나」, 「다」 외 2개 */
function titleList(items) {
  const names = items.slice(0, 3).map(item => `「${item.title || '제목 없는 강의'}」`).join(', ');
  return items.length > 3 ? `${names} 외 ${items.length - 3}개` : names;
}

function promptRenameDialog(currentTitle) {
  return new Promise(resolve => {
    const previous = document.activeElement;
    const ui = createOnlineDialog({ id: 'cloud-rename-title', title: '강의 이름 바꾸기', className: 'cloud-rename-dialog', compact: true, form: true });
    const { dialog, shell: form, body } = ui;
    const name = labeled('강의 이름', currentTitle || '');
    name.input.required = true;
    name.input.maxLength = 150;
    name.input.autocomplete = 'off';
    const notice = el('p', 'field-warning');
    notice.setAttribute('role', 'alert');
    notice.hidden = true;
    body.append(name.wrap, notice);
    const submit = el('button', 'button primary', '바꾸기');
    submit.type = 'submit';
    ui.setFooter({ buttons: [action('취소', () => finish(null), 'button subtle'), submit] });

    let closed = false;
    function finish(value) {
      if (closed) return;
      closed = true;
      closeDialog(dialog, previous);
      resolve(value);
    }
    form.addEventListener('submit', event => {
      event.preventDefault();
      const next = name.input.value.trim();
      if (!next) {
        notice.textContent = '강의 이름을 입력하세요.';
        notice.hidden = false;
        name.input.focus?.();
        return;
      }
      finish(next);
    });
    dialog.addEventListener('cancel', event => { event.preventDefault(); finish(null); });
    dialog.addEventListener('close', () => finish(null));
    ui.open();
    name.input.focus?.();
    name.input.select?.();
  });
}

// ---------------------------------------------------------------------------
// Storage Quota & Subscription Card (STEP 8)
// ---------------------------------------------------------------------------
export function renderStorageQuotaCard(host, quotaInput, { compact = false, onRefresh } = {}) {
  clear(host);
  const quota = quotaInput || computeQuotaSummary(null, null);
  const card = el('section', `cloud-quota-card${compact ? ' is-compact' : ''}`);
  card.setAttribute('aria-label', '온라인 저장 공간');

  const top = el('div', 'cloud-quota-head');
  // Private classroom use: storage is a working limit, not a plan to buy.
  top.append(el('strong', 'cloud-quota-plan', '저장 공간'));
  if (typeof onRefresh === 'function') top.append(action('새로 고침', onRefresh, 'button subtle compact', 'refresh'));
  card.append(top);

  const meterWrap = el('div', 'cloud-quota-meter-wrap');
  const meterTrack = el('div', 'cloud-quota-meter-track');
  meterTrack.setAttribute('role', 'progressbar');
  meterTrack.setAttribute('aria-label', '저장 공간 사용률');
  meterTrack.setAttribute('aria-valuemin', '0');
  meterTrack.setAttribute('aria-valuemax', '100');
  meterTrack.setAttribute('aria-valuenow', String(quota.percent));
  const meterFill = el('div', `cloud-quota-meter-fill is-${quota.warningLevel}`);
  meterFill.style.width = `${quota.percent}%`;
  meterTrack.append(meterFill);
  meterWrap.append(meterTrack);

  const stats = el('div', 'cloud-quota-stats');
  stats.append(
    el('span', 'cloud-quota-stat-used', `${formatBytes(quota.limitBytes)} 중 ${formatBytes(quota.usedBytes)} 사용 (${quota.percent}%)`),
    el('span', 'cloud-quota-stat-rem', `${formatBytes(quota.remainingBytes)} 남음`)
  );
  card.append(meterWrap, stats);

  if (!compact) {
    const limitParts = [];
    if (quota.maxWorkspaceStorageBytes) limitParts.push(`강의 하나 ${formatBytes(quota.maxWorkspaceStorageBytes)}`);
    if (quota.maxPublishedWorkspaces != null) limitParts.push(`동시 게시 ${quota.maxPublishedWorkspaces}개`);
    if (quota.maxStudentsPerWorkspace != null) limitParts.push(`강의당 학생 ${quota.maxStudentsPerWorkspace}명`);
    if (quota.maxFileBytes) limitParts.push(`파일 하나 ${formatBytes(quota.maxFileBytes)}`);
    if (limitParts.length) card.append(el('p', 'small-muted cloud-quota-policy', `최대 한도: ${limitParts.join(' · ')}`));
    if (quota.launchNotice) card.append(el('p', 'small-muted cloud-quota-notice', quota.launchNotice));
  }

  if (quota.warningLevel === 'exceeded') {
    const warn = el('p', 'warning-note cloud-quota-warning',
      '저장 공간이 가득 차서 온라인에 더 저장할 수 없습니다. 쓰지 않는 강의를 휴지통에서 영구 삭제하면 서버가 파일을 정리한 뒤 공간이 늘어납니다. 이 PC에 저장하는 것은 한도 없이 계속할 수 있습니다.');
    warn.setAttribute('role', 'status');
    card.append(warn);
  } else if (quota.warningLevel === 'near') {
    const warn = el('p', 'small-muted cloud-quota-near',
      '저장 공간이 거의 찼습니다. 쓰지 않는 강의를 휴지통에서 영구 삭제하면 서버가 파일을 정리한 뒤 공간이 늘어납니다.');
    card.append(warn);
  }

  if (quota.accessState === 'read_only') {
    const ro = el('p', 'warning-note cloud-quota-warning',
      '지금 이 계정은 온라인 강의를 고칠 수 없습니다. 열어 보거나 PC 파일로 저장하는 것은 할 수 있습니다.');
    card.append(ro);
  }

  host.append(card);
  return card;
}

// ---------------------------------------------------------------------------
// Local .classworkspace Import Dialog (STEP 9)
// ---------------------------------------------------------------------------
export function openCloudImportDialog({ client = createCloudWorkspaceClient(), onImported } = {}) {
  return new Promise(resolve => {
    const previous = document.activeElement;
    const ui = createOnlineDialog({
      id: 'cloud-import-title', title: 'PC 파일을 온라인 강의로 올리기', className: 'cloud-import-dialog', compact: true, form: true,
      subtitle: '파일 내용으로 새 온라인 강의를 만듭니다. 원본 파일은 이 PC에 그대로 남습니다.'
    });
    const { dialog, shell: form, body } = ui;

    const pickRow = el('div', 'workspace-create-path');
    const fileLabel = labeled('워크스페이스 파일', '');
    fileLabel.input.readOnly = true;
    fileLabel.input.placeholder = '.classworkspace 파일을 고르세요';
    let selectedPath = '';
    const pickBtn = action('파일 선택', () => runTask(async () => {
      const picked = await client.importLocalWorkspace({ step: 'pick' });
      if (!picked || picked.canceled) return;
      if (picked.ok === false) {
        showErrorText(picked.error?.message || '파일을 선택하지 못했습니다.');
        return;
      }
      if (picked.path) {
        selectedPath = picked.path;
        fileLabel.input.value = picked.path;
        if (!titleInput.input.value.trim() && picked.title) titleInput.input.value = picked.title;
      }
    }), 'button subtle', 'folderOpen');
    pickRow.append(fileLabel.wrap, pickBtn);

    const titleInput = labeled('강의 이름 (선택)', '');
    titleInput.input.maxLength = 150;
    titleInput.input.placeholder = '비워 두면 파일에 있는 이름을 씁니다';

    // Import always creates a new lecture; linking to an existing one is not implemented.
    const duplicateMsg = el('p', 'warning-note');
    duplicateMsg.setAttribute('role', 'alert');
    duplicateMsg.hidden = true;

    const progressBox = el('div', 'cloud-import-progress cloud-import-progress-detail');
    progressBox.hidden = true;
    const progressHead = el('div', 'cloud-import-progress-head');
    const progressText = el('strong', '', '올리는 중…');
    progressText.setAttribute('role', 'status');
    const percentText = el('strong', 'cloud-import-percent', '');
    progressHead.append(svgIcon('cloud'), progressText, percentText);
    const meter = el('progress', 'cloud-import-meter');
    meter.max = 100;
    meter.setAttribute('aria-label', '파일 처리 진행률');
    const metrics = el('div', 'cloud-import-metrics');
    function metric(label) {
      const item = el('div', 'cloud-import-metric');
      const value = el('strong', '', '—');
      item.append(el('span', 'small-muted', label), value);
      metrics.append(item);
      return value;
    }
    const filesValue = metric('처리한 파일');
    const bytesValue = metric('용량');
    const speedValue = metric('속도');
    const etaValue = metric('남은 시간');
    const detailText = el('p', 'small-muted cloud-import-progress-note');
    const timeText = el('p', 'small-muted cloud-import-progress-note');
    progressBox.append(progressHead, meter, metrics, detailText, timeText);

    let activeTransfer = null, stopProgress = null, progressTimer = null;
    let startedAt = 0, blobStartedAt = null, lastEventAt = 0;
    let latest = null;
    function duration(ms) {
      const sec = Math.max(0, Math.ceil(ms / 1000));
      return sec >= 60 ? Math.floor(sec / 60) + '분 ' + (sec % 60) + '초' : sec + '초';
    }
    function updateClock() {
      if (!activeTransfer) return;
      timeText.textContent = '경과 시간 ' + duration(Date.now() - startedAt) +
        (Date.now() - lastEventAt > 8000 ? ' · 서버의 응답을 기다리고 있습니다.' : '');
    }
    function renderMetrics(event) {
      if (!Number.isSafeInteger(event.blobsCompleted) || !Number.isSafeInteger(event.blobTotal) ||
          !Number.isSafeInteger(event.bytesCompleted) || !Number.isSafeInteger(event.bytesTotal) ||
          !Number.isSafeInteger(event.bytesUploaded)) return;
      if (blobStartedAt === null) blobStartedAt = Date.now();
      if (latest && event.blobsCompleted < latest.blobsCompleted) return;
      latest = event;
      const n = event.blobTotal;
      const pct = n ? Math.min(100, Math.floor(event.blobsCompleted / n * 100)) : 100;
      meter.value = pct;
      percentText.textContent = pct + '%';
      filesValue.textContent = event.blobsCompleted + ' / ' + n + '개';
      bytesValue.textContent = formatBytes(event.bytesCompleted) + ' / ' + formatBytes(event.bytesTotal);
      const elapsed = (Date.now() - blobStartedAt) / 1000;
      const speed = elapsed > 0 ? event.bytesUploaded / elapsed : 0;
      speedValue.textContent = elapsed >= 1 && speed > 0 ? formatBytes(speed) + '/s' : '—';
      // Estimate from logical completion, including dedup; not a physical network speed or final save ETA.
      etaValue.textContent = event.blobsCompleted >= n ? '거의 끝남' : elapsed >= 1 && event.bytesCompleted > 0
        ? '약 ' + duration((event.bytesTotal - event.bytesCompleted) / event.bytesCompleted * elapsed * 1000) : '계산 중…';
      detailText.textContent = event.deduplicatedCount ? '이미 올라가 있는 파일 ' + event.deduplicatedCount + '개는 건너뜁니다.' : '';
    }
    function endProgress() {
      activeTransfer = null;
      if (progressTimer !== null) clearInterval(progressTimer);
      progressTimer = null;
      stopProgress?.();
      stopProgress = null;
    }
    function beginProgress() {
      endProgress();
      activeTransfer = globalThis.crypto.randomUUID();
      startedAt = lastEventAt = Date.now();
      blobStartedAt = null;
      latest = null;
      meter.removeAttribute('value');
      percentText.textContent = '';
      filesValue.textContent = bytesValue.textContent = speedValue.textContent = etaValue.textContent = '—';
      detailText.textContent = '';
      updateClock();
      progressTimer = setInterval(updateClock, 1000);
      progressTimer.unref?.();
      stopProgress = client.subscribe?.(event => {
        const p = event?.payload;
        if (!activeTransfer || event?.type !== 'workspace' || p?.type !== 'transfer_progress' || p.transferId !== activeTransfer) return;
        lastEventAt = Date.now();
        updateClock();
        if (p.phase === 'uploading_blobs') {
          progressText.textContent = '파일을 올리는 중…';
          renderMetrics(p);
        } else if (p.phase === 'uploading') {
          if (p.step === 1) progressText.textContent = '온라인 강의를 준비하는 중…';
          if (p.step === 2) progressText.textContent = '파일 목록을 확인하는 중…';
          if (p.step >= 3) {
            progressText.textContent = '수업과 문제 정보를 저장하는 중…';
            meter.removeAttribute('value');
            percentText.textContent = '';
            etaValue.textContent = '최종 저장 중';
          }
        }
      });
      return activeTransfer;
    }

    const notice = el('p', 'field-warning');
    notice.setAttribute('role', 'alert');
    notice.hidden = true;

    body.append(pickRow, titleInput.wrap, duplicateMsg, progressBox, notice);

    const cancelBtn = action('취소', () => finish(null), 'button subtle');
    const submitBtn = el('button', 'button primary', '온라인 강의로 올리기');
    submitBtn.type = 'submit';
    ui.setFooter({ buttons: [cancelBtn, submitBtn] });

    let pending = false;
    let closed = false;
    let duplicateDetected = false;

    function showErrorText(msg) {
      notice.textContent = msg || '';
      notice.hidden = !msg;
    }

    function finish(result) {
      if (closed) return;
      closed = true;
      endProgress();
      closeDialog(dialog, previous);
      resolve(result);
    }

    async function runTask(task) {
      if (pending || closed) return;
      pending = true;
      cancelBtn.disabled = submitBtn.disabled = pickBtn.disabled = true;
      showErrorText('');
      try {
        await task();
      } finally {
        pending = false;
        if (!closed) cancelBtn.disabled = submitBtn.disabled = pickBtn.disabled = false;
      }
    }

    form.addEventListener('submit', event => {
      event.preventDefault();
      runTask(async () => {
        progressBox.hidden = false;
        progressText.textContent = '파일을 확인하는 중…';
        const transferId = beginProgress();
        try {
          // Keys must match the main-process allowlist (electron/cloud/sync/ipc.cjs). An extra key such as the
          // old `onDuplicate` made every import fail with invalid_request before anything was sent.
          const payload = {
            path: selectedPath || undefined,
            title: titleInput.input.value.trim() || undefined,
            transferId,
            ...(duplicateDetected ? { duplicateMode: 'create_copy' } : {})
          };
          const res = await client.importLocalWorkspace(payload);
          if (!res || res.canceled) {
            progressBox.hidden = true;
            return;
          }
          if (res.ok === false) {
            progressBox.hidden = true;
            if (res.error?.code === 'duplicate_workspace') {
              duplicateDetected = true;
              duplicateMsg.hidden = false;
              duplicateMsg.textContent = '이미 올린 파일이거나 같은 이름의 강의가 있습니다. 계속하면 기존 강의는 그대로 두고 새 강의를 하나 더 만듭니다.';
              submitBtn.textContent = '새 강의로 올리기';
              return;
            }
            showErrorText(res.error?.message || '파일을 올리지 못했습니다.');
            return;
          }
          toast('온라인 강의를 만들었습니다.', 'success');
          onImported?.(res);
          finish(res);
        } catch (error) {
          progressBox.hidden = true;
          showErrorText(error?.message || '파일을 올리지 못했습니다.');
        } finally {
          endProgress();
        }
      });
    });

    dialog.addEventListener('cancel', event => { event.preventDefault(); if (!pending) finish(null); });
    dialog.addEventListener('close', () => finish(null));
    ui.open();
    pickBtn.focus?.();
  });
}

// ---------------------------------------------------------------------------
// Sync Conflict Resolution Dialog (STEP 7)
// ---------------------------------------------------------------------------
export function openSyncConflictDialog(conflict, { client = createCloudWorkspaceClient(), onResolved, canSaveCopy = true, isCurrent = () => true } = {}) {
  return new Promise(resolve => {
    const previous = document.activeElement;
    const ui = createOnlineDialog({
      id: 'cloud-conflict-title', title: '어느 내용을 쓸까요?', className: 'cloud-version-dialog',
      subtitle: '이 PC와 다른 곳에서 같은 강의를 따로 고쳤습니다. 고르기 전에는 아무 내용도 바뀌지 않습니다.'
    });
    const { dialog, body } = ui;

    const versionCard = (label, info, effect, button) => {
      const card = el('section', 'cloud-version-card');
      const list = el('dl', 'cloud-conflict-meta');
      const add = (k, v) => { list.append(el('dt', '', k), el('dd', '', v)); };
      if (info.updatedAt) add('마지막 수정', formatDateTime(info.updatedAt));
      if (info.lessonCount !== undefined || info.problemCount !== undefined) add('내용', `수업 ${info.lessonCount ?? 0}개, 문제 ${info.problemCount ?? 0}개`);
      if (info.summary) add('제목', info.summary);
      card.append(el('h3', '', label), list, el('p', 'small-muted', effect), button);
      return card;
    };
    // Replacing what others may have saved online is the one choice that keeps no copy.
    const keepLocalBtn = action('이 PC의 내용 사용', async () => {
      if (pending || !await confirmAction('온라인 내용을 이 PC의 내용으로 바꿀까요?', '온라인 내용 바꾸기', {
        detail: '다른 곳에서 고쳐 온라인에 저장한 내용은 사라집니다.', warning: true })) return;
      await choose('keep_local', '이 PC의 내용을 온라인에 저장했습니다.');
    }, 'button');
    const useCloudBtn = action('온라인 내용 사용', () => choose('use_cloud', '온라인 내용을 불러왔습니다.'), 'button');
    const compareGrid = el('div', 'cloud-version-compare');
    compareGrid.append(
      versionCard('이 PC의 내용', conflict?.local || {}, '온라인에 저장된 내용을 이 PC의 내용으로 바꿉니다.', keepLocalBtn),
      versionCard('온라인에 저장된 내용', conflict?.cloud || {}, '이 PC의 내용을 백업한 뒤 온라인 내용으로 바꿉니다.', useCloudBtn)
    );
    body.append(compareGrid);

    const diffs = Array.isArray(conflict?.diffs) ? conflict.diffs : [];
    if (diffs.length) {
      const diffSection = section('다른 부분', { detail: '이 PC의 내용과 비교한 온라인 내용입니다.' });
      const diffList = el('div', 'online-list');
      const CHANGE_LABELS = { added: '추가됨', modified: '다름', removed: '없음' };
      for (const item of diffs) {
        const row = el('div', 'online-row'), main = el('div', 'online-row-main');
        main.append(el('span', 'online-row-title', item.title || item.lessonTitle || item.id || '항목'));
        if (item.detail) main.append(el('span', 'small-muted', item.detail));
        row.append(main, createPill(CHANGE_LABELS[item.change] || '다름', item.change === 'removed' ? 'warn' : 'info'));
        diffList.append(row);
      }
      diffSection.append(diffList);
      body.append(diffSection);
    }
    body.append(el('p', 'small-muted', canSaveCopy
      ? '둘 다 남기면 이 PC의 내용은 새 파일로 저장하고, 강의는 온라인 내용으로 엽니다.'
      : '공동 관리 강의에서는 별도 복사본을 만들 수 없습니다.'));

    let pending = false;
    let closed = false;

    function finish(result) {
      if (closed) return;
      closed = true;
      closeDialog(dialog, previous);
      resolve(result);
    }

    const buttons = [];
    async function choose(strategy, done) {
      if (pending || closed) return;
      if (!isCurrent()) { finish(null); return; }
      pending = true;
      for (const b of buttons) b.disabled = true;
      ui.clearError();
      try {
        const res = await client.resolveConflict({
          workspaceId: conflict?.workspaceId,
          strategy
        });
        if (!isCurrent()) { finish(null); return; }
        if (res && res.ok === false) {
          ui.showError('처리하지 못했습니다', res.error?.message || '잠시 후 다시 시도하세요.');
          return;
        }
        if (res?.canceled) return; // no file was chosen for the copy: nothing was resolved
        toast(done, 'success');
        onResolved?.({ strategy, result: res });
        finish({ strategy, result: res });
      } catch (error) {
        if (!isCurrent()) { finish(null); return; }
        ui.showError('처리하지 못했습니다', error?.message || '잠시 후 다시 시도하세요.');
      } finally {
        pending = false;
        if (!closed) for (const b of buttons) b.disabled = false;
      }
    }

    const saveCopyBtn = canSaveCopy ? action('둘 다 남기기', () => choose('save_copy', '이 PC의 내용을 파일로 저장하고 온라인 내용을 불러왔습니다.'), 'button primary', 'copy') : null;
    const cancelBtn = action('나중에 결정', () => finish(null), 'button subtle');
    buttons.push(...[keepLocalBtn, useCloudBtn, cancelBtn, saveCopyBtn].filter(Boolean));
    ui.setFooter({ buttons: [cancelBtn, saveCopyBtn] });

    dialog.addEventListener('cancel', event => { event.preventDefault(); if (!pending) finish(null); });
    dialog.addEventListener('close', () => finish(null));
    ui.open();
    cancelBtn.focus?.();
  });
}

// ---------------------------------------------------------------------------
// Cloud Workspace Manager (STEP 3)
// ---------------------------------------------------------------------------
// Sync events that do not change the lecture list. An upload sends transfer_progress for every blob batch;
// reloading the list (list + entitlements + usage) on each one used up the per-user request limit and
// slowed or failed the upload itself.
const LIST_NEUTRAL_EVENTS = new Set(['transfer_progress', 'queue_updated', 'transfer_cancelled']);
export function renderCloudWorkspaceManager(host, {
  client = createCloudWorkspaceClient(),
  initialTab = 'active',
  onOpenWorkspace,
  onCreateNew,
  onBack,
  onOpenAccount,
  onImportLocal,
  backLabel = '뒤로',
  backIcon = 'back',
  showTitle = true,
  collaborationReview = null
} = {}) {
  clear(host);
  let activeTab = initialTab === 'trash' ? 'trash' : 'active';
  let query = '';
  let sortBy = 'updatedDesc';
  const review = collaborationReview?.enabled === true;
  const boundReview = review && typeof collaborationReview.invoke === 'function';
  let reviewPort = null, reviewDialogs = null, inboxBtn = null, withdrawInbox = () => {};
  const dialogs = () => boundReview ? reviewDialogs : collaborationReview;
  function clearReviewBinding() {
    withdrawInbox();withdrawInbox=()=>{};
    reviewDialogs?.dispose();reviewPort?.dispose();reviewDialogs=null;reviewPort=null;
    if (!boundReview && review) collaborationReview.dispose?.();
  }
  let scope = 'all';
  let items = [];
  let authState = null;
  let statusState = null;
  let entitlements = null;
  let usage = null;
  let loading = true;
  let loadError = '';
  let busyId = null;
  let opening = null; // the lecture being downloaded and opened
  // Checked rows of the current tab, and the progress of a batch over them.
  const selected = new Set();
  let batch = null, shown = [], rowChecks = new Map();
  let disposed = false;
  let loadGeneration = 0, accountGeneration = 0;
  const accountKey = a => a?.signedIn ? JSON.stringify([a.loginGeneration??null,a.email??null]) : 'signed-out';
  const currentAccount = g => !disposed && g === accountGeneration;
  function invalidateAccount(next){
    accountGeneration++;loadGeneration++;items=[];entitlements=null;usage=null;busyId=null;opening=null;batch=null;selected.clear();
    authState=next;loadError='';loading=false;
    if(review) clearReviewBinding();
    paintQuota();paintList();
  }

  const container = el('section', 'cloud-manager view-enter');
  container.setAttribute('aria-label', '온라인 강의 관리');

  // Header
  const header = el('header', 'cloud-manager-header');
  const titleGroup = el('div', 'cloud-manager-title-group');
  if (typeof onBack === 'function') {
    titleGroup.append(action(backLabel, onBack, 'button subtle compact', backIcon));
  }
  if (showTitle) titleGroup.append(el('h1', '', '온라인 강의'));

  const headerActions = el('div', 'row-buttons cloud-manager-actions');
  const createBtn = action('새 강의', () => onCreateNew?.(), 'button primary compact', 'plus');
  const importBtn = action('PC 파일 올리기', () => {
    if (typeof onImportLocal === 'function') onImportLocal();
    else openCloudImportDialog({ client, onImported: () => void load() });
  }, 'button subtle compact', 'import');
  const refreshBtn = action('새로 고침', () => void load({ checkStatus: true }), 'button subtle compact', 'refresh');
  headerActions.append(createBtn, importBtn, refreshBtn);
  header.append(titleGroup, headerActions);

  // 내 강의 / 휴지통: a filter of the same list, at the start of its toolbar.
  const tabBar = el('div', 'online-segmented');
  tabBar.setAttribute('role', 'group');
  tabBar.setAttribute('aria-label', '온라인 강의 보기');
  const activeTabBtn = el('button', 'online-segment', '내 강의');
  activeTabBtn.type = 'button';
  const trashTabBtn = el('button', 'online-segment', '휴지통');
  trashTabBtn.type = 'button';
  tabBar.append(activeTabBtn, trashTabBtn);

  // Quota host
  const quotaHost = el('div', 'cloud-manager-quota-host');

  // Offline / warning banner
  const bannerHost = el('div', 'cloud-manager-banner');
  bannerHost.hidden = true;

  // Search & Sort toolbar
  const toolbar = el('div', 'cloud-manager-toolbar');
  toolbar.append(tabBar);
  const searchWrap = el('div', 'cloud-manager-search-wrap');
  const searchInput = el('input', 'field-input cloud-manager-search');
  searchInput.type = 'search';
  searchInput.placeholder = '강의 이름 검색';
  searchInput.setAttribute('aria-label', '온라인 강의 검색');
  searchInput.addEventListener('input', () => {
    query = searchInput.value;
    paintList();
  });
  searchWrap.append(searchInput);

  const sortSelect = el('select', 'field-input cloud-manager-sort');
  sortSelect.setAttribute('aria-label', '정렬 기준');
  for (const [value, label] of SORT_OPTIONS) {
    const opt = el('option', '', label);
    opt.value = value;
    sortSelect.append(opt);
  }
  sortSelect.value = sortBy;
  sortSelect.addEventListener('change', () => {
    sortBy = sortSelect.value;
    paintList();
  });
  toolbar.append(searchWrap, sortSelect);
  if (review) {
    const scopeSelect = el('select', 'field-input cloud-manager-sort');
    scopeSelect.setAttribute('aria-label', '강의 소유 구분');
    for (const [value,label] of [['all','모든 강의'],['owned','내 강의'],['shared','공동 관리 강의'],['unknown','권한 확인 필요']]) {
      const option = el('option','',label); option.value=value; scopeSelect.append(option);
    }
    scopeSelect.value = scope;
    scopeSelect.addEventListener('change',()=>{scope=scopeSelect.value;paintList();});
    toolbar.append(scopeSelect);
    if (boundReview || typeof collaborationReview.onInbox === 'function') {
      inboxBtn=action('교사 초대함',()=>{if(!disposed&&!loading&&authState?.signedIn&&!loadError)dialogs()?.onInbox?.();},'button subtle compact');
      headerActions.append(inboxBtn);
    }
  }

  const selectionHost = el('div', 'cloud-selection-bar');
  selectionHost.hidden = true;
  const listHost = el('div', 'cloud-manager-list-host');
  container.append(header, bannerHost, toolbar, selectionHost, listHost, quotaHost);
  host.append(container);

  function syncTabButtons() {
    activeTabBtn.setAttribute('aria-pressed', String(activeTab === 'active'));
    trashTabBtn.setAttribute('aria-pressed', String(activeTab === 'trash'));
  }

  activeTabBtn.addEventListener('click', () => { if (activeTab !== 'active') { activeTab = 'active'; items = []; selected.clear(); void load(); } });
  trashTabBtn.addEventListener('click', () => { if (activeTab !== 'trash') { activeTab = 'trash'; items = []; selected.clear(); void load(); } });

  function paintBanner() {
    clear(bannerHost);
    if (statusState?.connectivity === 'offline') {
      bannerHost.hidden = false;
      bannerHost.append(
        svgIcon('cloudOff'),
        el('span', '', '인터넷에 연결되어 있지 않습니다. 목록이 최신이 아닐 수 있습니다. 열어 둔 강의는 계속 편집할 수 있습니다.')
      );
      return;
    }
    bannerHost.hidden = true;
  }

  function paintQuota() {
    if (!authState?.configured || !authState?.signedIn) {
      clear(quotaHost);
      return;
    }
    renderStorageQuotaCard(quotaHost, computeQuotaSummary(entitlements, usage), { compact: true });
  }

  async function runRowAction(item, task) {
    if (busyId || batch || disposed || loading || !authState?.signedIn || !items.includes(item)) return;
    const g=accountGeneration;
    const current=()=>currentAccount(g);
    busyId=item.id;
    paintList();
    try { if(current()) await task(current); }
    finally { if(current()){busyId=null;paintList();} }
  }

  // The four actions a selection can have. `allowed` mirrors the buttons of a single row.
  const capability = (item, name) => !review || Boolean(collaborationCapabilities(item)[name]);
  const restorable = item => review ? item.canRestore === true : item.canRestore !== false;
  const BATCH = {
    duplicate: { label: '복제', icon: 'copy', run: item => client.duplicateWorkspace({ workspaceId: item.id }), allowed: item => capability(item, 'clone'),
      working: '복제하는 중', done: n => `강의 ${n}개를 복제했습니다.`, denied: '복제할 수 없는 강의가 선택되어 있습니다.' },
    trash: { label: '휴지통으로 옮기기', icon: 'trash', danger: true, run: item => client.deleteWorkspace({ workspaceId: item.id }), allowed: item => capability(item, 'remove'),
      working: '휴지통으로 옮기는 중', done: n => `강의 ${n}개를 휴지통으로 옮겼습니다.`, denied: '옮길 수 없는 강의가 선택되어 있습니다.',
      ask: list => [`강의 ${list.length}개를 휴지통으로 옮길까요?`, '휴지통으로 옮기기', `${titleList(list)}\n\n게시한 강의는 학생이 열 수 없게 됩니다. 휴지통에서 되돌릴 수 있으며, 이 PC에 저장한 파일은 지워지지 않습니다.`] },
    restore: { label: '되돌리기', icon: 'history', run: item => client.restoreWorkspace({ workspaceId: item.id }), allowed: restorable,
      working: '되돌리는 중', done: n => `강의 ${n}개를 되돌렸습니다.`, denied: '되돌릴 수 있는 기간이 지난 강의가 선택되어 있습니다.' },
    purge: { label: '영구 삭제', icon: 'trash', danger: true, run: item => client.purgeWorkspace({ workspaceId: item.id }), allowed: () => true,
      working: '영구 삭제하는 중', done: n => `강의 ${n}개를 영구 삭제했습니다.`,
      ask: list => [list.length === 1 ? `「${list[0].title}」 강의를 영구 삭제할까요?` : `강의 ${list.length}개를 영구 삭제할까요?`, '영구 삭제',
        `${list.length === 1 ? '' : `${titleList(list)}\n\n`}수업과 문제, 학생 참여 기록, 제출한 코드와 성적이 온라인에서 모두 지워지며 되돌릴 수 없습니다. 이 PC에 저장한 파일은 지워지지 않습니다.`] }
  };

  /** One question for the whole batch, then one lecture at a time. Lectures that failed stay selected. */
  async function runBatch(name, targets) {
    const job = BATCH[name];
    if (busyId || batch || disposed || loading || !authState?.signedIn || !targets.length) return;
    if (!targets.every(item => items.includes(item) && job.allowed(item))) return;
    const g = accountGeneration, current = () => currentAccount(g);
    batch = { name, done: 0, total: targets.length, asking: Boolean(job.ask) };
    paintList();
    let finished = 0, firstError = '';
    try {
      if (job.ask) {
        const [message, label, detail] = job.ask(targets);
        if (!await confirmAction(message, label, { detail, warning: true }) || !current()) return;
        batch.asking = false;
        paintSelection();
      }
      for (const item of targets) {
        const res = await job.run(item);
        if (!current()) return;
        if (res?.ok === false) {
          firstError ||= res.error?.message || '요청을 처리하지 못했습니다.';
          if (BATCH_STOP_CODES.has(res.error?.code)) break;
        } else { finished++; selected.delete(item.id); }
        batch.done++;
        paintSelection();
      }
      if (firstError) toast(finished ? `${targets.length}개 중 ${finished}개만 처리했습니다. ${firstError}` : firstError, finished ? 'warning' : 'error');
      else toast(job.done(finished), 'success');
    } finally {
      if (current()) {
        batch = null;
        if (finished) await load(); else paintList();
      }
    }
  }

  // Painted on its own so that checking a row keeps the keyboard focus on its checkbox.
  function paintSelection() {
    clear(selectionHost);
    selectionHost.hidden = !shown.length;
    if (!shown.length) return;
    const targets = shown.filter(item => selected.has(item.id));
    for (const [id, { check, row }] of rowChecks) {
      check.checked = selected.has(id);
      if (row.classList.contains('is-selected') !== check.checked) row.classList.toggle('is-selected', check.checked);
    }
    const all = el('label', 'cloud-selection-all'), box = el('input');
    box.type = 'checkbox';
    box.checked = targets.length === shown.length;
    box.indeterminate = targets.length > 0 && !box.checked;
    box.disabled = loading || Boolean(batch || busyId);
    box.setAttribute('aria-label', '보이는 강의 모두 선택');
    box.addEventListener('change', () => {
      for (const item of shown) { if (box.checked) selected.add(item.id); else selected.delete(item.id); }
      paintSelection();
      selectionHost.querySelector?.('input')?.focus();
    });
    const count = el('span', 'cloud-selection-count', batch && !batch.asking ? `${BATCH[batch.name].working}… ${batch.done}/${batch.total}`
      : targets.length ? `${targets.length}개 선택` : '전체 선택');
    count.setAttribute('role', 'status');
    all.append(box, count);
    selectionHost.append(all);
    if (!targets.length) return;
    const buttons = el('div', 'cloud-selection-actions');
    for (const name of activeTab === 'trash' ? ['restore', 'purge'] : ['duplicate', 'trash']) {
      const job = BATCH[name], button = action(job.label, () => runBatch(name, targets), `button subtle compact${job.danger ? ' danger' : ''}`, job.icon);
      const denied = !targets.every(job.allowed);
      button.disabled = denied || box.disabled;
      if (denied) button.title = job.denied;
      buttons.append(button);
    }
    const clearBtn = action('선택 해제', () => { selected.clear(); paintSelection(); }, 'button subtle compact', 'close');
    clearBtn.disabled = box.disabled;
    buttons.append(clearBtn);
    selectionHost.append(buttons);
  }

  function paintList() {
    shown = []; rowChecks = new Map();
    paintRows();
    if (!disposed) paintSelection();
  }

  function paintRows() {
    if (disposed) return;
    syncTabButtons();
    if(inboxBtn)inboxBtn.disabled=loading||!authState?.signedIn||Boolean(loadError)||(boundReview&&!reviewPort?.isCurrent());
    paintBanner();
    clear(listHost);

    // A reload keeps the list in place (its buttons wait); only the first load shows the skeleton.
    if (opening) { listHost.append(loadingState(`「${opening.title || '온라인 강의'}」 강의를 여는 중…`, { shape: 'workspace', caption: true })); return; }
    if (loading && !items.length) { listHost.append(loadingState('온라인 강의를 불러오는 중…')); return; }

    if (authState && !authState.configured) {
      listHost.append(emptyState('이 버전에서는 온라인 강의를 쓸 수 없습니다.', '이 PC의 파일로 수업을 만들고 채점하는 기능은 그대로 쓸 수 있습니다.'));
      return;
    }
    if (authState && !authState.signedIn) {
      listHost.append(emptyState('ClassTime 계정에 로그인하면 온라인 강의를 만들고 관리할 수 있습니다.', '로그인하지 않아도 이 PC의 파일로 수업을 만들고 나눠 줄 수 있습니다.',
        typeof onOpenAccount === 'function' ? action('ClassTime 계정 로그인', onOpenAccount, 'button primary', 'user') : null));
      return;
    }
    if (loadError) {
      const box = emptyState('온라인 강의 목록을 불러오지 못했습니다.', loadError, action('다시 시도', () => void load({ checkStatus: true }), 'button', 'refresh'));
      box.setAttribute('role', 'alert');
      listHost.append(box);
      return;
    }

    const visible = filterAndSortWorkspaces(review && activeTab === 'active' ? filterCollaborationScope(items,scope) : items, {
      query,
      sortBy,
      includeDeleted: activeTab === 'trash'
    });

    if (!visible.length) {
      if (query.trim()) listHost.append(emptyState('검색 결과가 없습니다.', `‘${query.trim()}’이(가) 들어간 강의를 찾지 못했습니다.`));
      else if (review && activeTab === 'active' && scope !== 'all') listHost.append(emptyState('이 구분에 해당하는 강의가 없습니다.'));
      else if (activeTab === 'trash') listHost.append(emptyState('휴지통이 비어 있습니다.', '삭제한 강의는 여기에서 되돌릴 수 있습니다.'));
      else listHost.append(emptyState('아직 온라인 강의가 없습니다.', '새 강의를 만들거나 이 PC의 .classworkspace 파일을 올려 시작하세요.',
        onCreateNew ? action('첫 강의 만들기', () => onCreateNew(), 'button primary', 'plus') : null));
      return;
    }

    const list = el('div', 'cloud-workspace-list is-lectures');
    // A row hidden by the search or a filter must not be part of a batch the teacher cannot see.
    shown = visible;
    for (const id of [...selected]) if (!visible.some(item => item.id === id)) selected.delete(id);
    for (const item of visible) {
      const row = el('article', 'cloud-workspace-row');
      row.dataset.workspaceId = item.id;
      const rowBusy = loading || Boolean(batch) || busyId === item.id;
      const cap = review ? collaborationCapabilities(item) : null;
      const check = el('input', 'cloud-workspace-check');
      check.type = 'checkbox';
      check.disabled = rowBusy;
      check.setAttribute('aria-label', `「${item.title || '제목 없는 강의'}」 선택`);
      check.addEventListener('change', () => { if (check.checked) selected.add(item.id); else selected.delete(item.id); paintSelection(); });
      rowChecks.set(item.id, { check, row });

      const main = el('div', 'cloud-workspace-row-main');
      const titleRow = el('div', 'cloud-workspace-row-title');
      // Every row here is an online lecture; no per-row "클라우드" badge.
      titleRow.append(el('h3', '', item.title || '제목 없는 강의'));
      if (activeTab === 'active') {
        if (cap) titleRow.append(createPill(cap.label,cap.scope==='unknown'?'warn':'info'));
        const sync = describeSyncState(item.syncState || 'saved', {
          isCloud: true,
          pendingCount: item.pendingCount || 0,
          lastError: item.lastError || ''
        });
        // Saved is the normal state; only what needs attention is marked.
        if (sync.code !== 'saved') {
          const syncPill = createPill(sync.shortLabel, sync.tone, sync.icon);
          syncPill.title = sync.detail;
          titleRow.append(syncPill);
        }
      }
      main.append(titleRow);

      if (item.description) {
        main.append(el('p', 'small-muted cloud-workspace-desc', item.description));
      }

      const meta = el('div', 'cloud-workspace-row-meta');
      if (item.lessonCount != null && item.problemCount != null) meta.append(el('span', '', `수업 ${item.lessonCount}개 · 문제 ${item.problemCount}개`));
      if (activeTab === 'trash') {
        if (item.deletedAt) meta.append(el('span', '', `${formatDateTime(item.deletedAt)} 삭제`));
        if (item.canRestore === false) meta.append(el('span', '', '되돌릴 수 있는 기간이 지남'));
        else if (item.retainUntil) meta.append(el('span', '', `${formatDateTime(item.retainUntil)}까지 되돌릴 수 있음`));
      } else meta.append(el('span', '', `${formatRelativeTime(item.updatedAt)} 수정`));
      if (item.sizeBytes != null) meta.append(el('span', '', formatBytes(item.sizeBytes)));
      main.append(meta);
      const languages = languageBar(item.languages);
      if (languages) main.append(languages);

      const rowActions = el('div', 'cloud-workspace-row-actions');
      if (activeTab === 'active') {
        const openBtn = action('열기', () => runRowAction(item, async (current) => {
          if (cap && !cap.open) return;
          opening = item; paintList();
          const res = await client.openWorkspace({ workspaceId: item.id }).finally(() => { opening = null; });
          if (!current()) return;
          if (res?.ok === false) { toast(res.error?.message || '강의를 열지 못했습니다.', 'error'); return; }
          await onOpenWorkspace?.(res);
        }), 'button compact', 'folderOpen');
        if (busyId === item.id) openBtn.textContent = '처리하는 중…';

        const renameBtn = action('이름 바꾸기', () => runRowAction(item, async (current) => {
          if (cap && !cap.edit) return;
          const nextTitle = await promptRenameDialog(item.title);
          if (!current() || !nextTitle || nextTitle === item.title) return;
          const res = await client.renameWorkspace({ workspaceId: item.id, title: nextTitle });
          if (!current()) return;
          if (res?.ok === false) { toast(res.error?.message || '이름을 바꾸지 못했습니다.', 'error'); return; }
          item.title = nextTitle;
          item.updatedAt = new Date().toISOString();
          toast('강의 이름을 바꿨습니다.', 'success');
        }), 'button subtle compact', 'edit');

        const dupBtn = action('복제', () => runRowAction(item, async (current) => {
          if (cap && !cap.clone) return;
          const res = await client.duplicateWorkspace({ workspaceId: item.id });
          if (!current()) return;
          if (res?.ok === false) { toast(res.error?.message || '강의를 복제하지 못했습니다.', 'error'); return; }
          toast('강의를 복제했습니다.', 'success');
          await load();
        }), 'button subtle compact', 'copy');

        const exportBtn = action('PC 파일로 저장', () => runRowAction(item, async (current) => {
          if (cap && !cap.export) return;
          const res = await client.exportLocalWorkspace({ workspaceId: item.id });
          if (!current()) return;
          if (res?.canceled) return;
          if (res?.ok === false) { toast(res.error?.message || '파일로 저장하지 못했습니다.', 'error'); return; }
          toast(res?.path ? `PC 파일로 저장했습니다: ${res.path}` : 'PC 파일로 저장했습니다.', 'success');
        }), 'button subtle compact', 'export');

        const delBtn = action('삭제', () => runRowAction(item, async (current) => {
          if (cap && !cap.remove) return;
          if (!await confirmAction(`「${item.title}」 강의를 휴지통으로 옮길까요?`, '휴지통으로 옮기기', {
            detail: '게시한 강의는 학생이 열 수 없게 됩니다. 휴지통에서 되돌릴 수 있으며, 이 PC에 저장한 파일은 지워지지 않습니다.',
            warning: true
          }) || !current()) return;
          const res = await client.deleteWorkspace({ workspaceId: item.id });
          if (!current()) return;
          if (res?.ok === false) { toast(res.error?.message || '삭제하지 못했습니다.', 'error'); return; }
          toast('휴지통으로 옮겼습니다.', 'success');
          await load();
        }), 'button subtle danger compact', 'trash');

        for (const b of [openBtn, renameBtn, dupBtn, exportBtn, delBtn]) b.disabled = rowBusy;
        if (cap) {
          openBtn.disabled ||= !cap.open;
          renameBtn.disabled ||= !cap.edit;
          dupBtn.disabled ||= !cap.clone;
          exportBtn.disabled ||= !cap.export;
          delBtn.disabled ||= !cap.remove;
        }
        // One main action per row; the rest sit in a keyboard-reachable disclosure.
        const rowDialogs=dialogs();
        const teacherBtn=(label,open)=>{
          const button=action(label,()=>runRowAction(item,()=>open({workspaceId:item.id,title:item.title})),'button subtle compact','user');
          button.disabled=rowBusy;
          return button;
        };
        rowActions.append(openBtn, moreMenu(`${item.title || '강의'} 작업 더 보기`, [
          renameBtn, dupBtn, exportBtn,
          cap?.invite && typeof rowDialogs?.onInvite === 'function' && teacherBtn('교사 초대', rowDialogs.onInvite),
          cap?.invite && typeof rowDialogs?.onRoster === 'function' && teacherBtn('공동 관리 교사', rowDialogs.onRoster),
          delBtn
        ]));
      } else {
        const restoreBtn = action('되돌리기', () => runRowAction(item, async (current) => {
          if (!restorable(item)) return;
          const res = await client.restoreWorkspace({ workspaceId: item.id });
          if (!current()) return;
          if (res?.ok === false) { toast(res.error?.message || '강의를 되돌리지 못했습니다.', 'error'); return; }
          toast('강의를 되돌렸습니다.', 'success');
          await load();
        }), 'button compact', 'history');
        restoreBtn.disabled = rowBusy || !restorable(item);
        const purgeBtn = action('영구 삭제', () => runBatch('purge', [item]), 'button subtle danger compact', 'trash');
        purgeBtn.disabled = rowBusy;
        rowActions.append(restoreBtn, purgeBtn);
      }

      row.append(check, main, rowActions);
      list.append(row);
    }
    listHost.append(list);
  }

  async function load({ checkStatus = false } = {}) {
    if (disposed) return;
    const requestGeneration=++loadGeneration;
    const current=()=>!disposed&&requestGeneration===loadGeneration;
    loading = true;
    loadError = '';
    if(review) items=[];
    if(boundReview)clearReviewBinding();
    paintList();
    try {
      const [nextAuth, nextStatus] = await Promise.all([
        client.getAuthState(),
        client.getStatus(checkStatus ? { check: true } : undefined)
      ]);
      if (!current()) return;
      if(authState && accountKey(authState)!==accountKey(nextAuth)){
        accountGeneration++;items=[];entitlements=null;usage=null;busyId=null;opening=null;batch=null;selected.clear();
        if(review) clearReviewBinding();
      }
      authState = nextAuth;
      statusState = nextStatus;

      if (!authState?.configured || !authState?.signedIn) {
        items = [];
        entitlements = null;
        usage = null;
        paintQuota();
        return;
      }

      if(boundReview){
        if(nextStatus?.connectivity==='offline'){items=[];entitlements=null;usage=null;loadError='공동 관리 권한은 온라인에서 다시 확인해야 합니다.';paintQuota();return;}
        const loginGeneration=nextAuth.loginGeneration;
        const port=await bindCollaborationReview({review:true,invoke:collaborationReview.invoke,loginGeneration,isCurrent:()=>current()&&authState?.signedIn===true&&authState.loginGeneration===loginGeneration});
        if(!current()){port?.dispose();return;}
        if(!port){items=[];entitlements=null;usage=null;loadError='공동 관리 세션을 확인하지 못했습니다. 새로 고침하거나 다시 로그인하세요.';paintQuota();return;}
        reviewPort=port;
        // The bell (알림 센터) lists invitations through this same session; it never binds one of its own,
        // which would replace this lease in the main process.
        withdrawInbox();
        withdrawInbox=setTeacherInboxSource(()=>port.isCurrent()?port.invoke('cloud:workspace-collaboration-inbox',{}):null);
        reviewDialogs=createCollaborationDialogs({review:true,invoke:port.invoke,isCurrent:port.isCurrent,onChanged:message=>{
          if(!port.isCurrent())return;
          void load();
          toast(message || '공동 관리 상태가 변경되었습니다. 목록을 갱신합니다.',message ? 'success' : 'info');
        }});
      }
      const [listRes, entRes, quotaRes] = await Promise.all([
        listAll(activeTab === 'trash' ? client.listTrash : client.listWorkspaces),
        client.getEntitlements().catch(() => null),
        client.getQuota().catch(() => null)
      ]);
      if (!current()) return;
      if(boundReview&&!reviewPort?.isCurrent()){items=[];loadError='공동 관리 세션이 변경되었습니다. 다시 확인하세요.';return;}
      if (review && listRes?.cached===true) {items=[];entitlements=null;usage=null;loadError='공동 관리 권한은 온라인에서 다시 확인해야 합니다.';paintQuota();return;}
      if (entRes?.ok !== false) entitlements = entRes?.entitlements || entRes?.data || entRes || null;
      if (quotaRes?.ok !== false) usage = quotaRes?.usage || quotaRes?.data || quotaRes || null;
      paintQuota();

      if (listRes?.ok === false) {
        loadError = listRes.error?.message || '목록을 불러오지 못했습니다.';
        items = [];
      } else {
        items = Array.isArray(listRes?.items) ? listRes.items
          : (Array.isArray(listRes?.data) ? listRes.data : (Array.isArray(listRes) ? listRes : []));
      }
    } catch (error) {
      if (current()) {items=[];loadError = error?.message || '목록을 불러오지 못했습니다.';}
    } finally {
      if (current()) {
        if(boundReview&&loadError)clearReviewBinding();
        loading = false;
        paintList();
      }
    }
  }

  const unsubscribe = client.subscribe(event => {
    if (disposed) return;
    if (event?.type === 'cloud') {
      if (event.payload?.account) {
        const next=event.payload.account;
        if(accountKey(authState)!==accountKey(next)){
          invalidateAccount(next);
          if(next.signedIn)void load();
        }else authState=next;
      }
      const previousConnectivity=statusState?.connectivity;
      if (event.payload?.status) statusState = event.payload.status;
      if(boundReview&&statusState?.connectivity==='offline'&&previousConnectivity!=='offline'){
        loadGeneration++;items=[];entitlements=null;usage=null;loading=false;
        clearReviewBinding();loadError='공동 관리 권한은 온라인에서 다시 확인해야 합니다.';
        paintList();
      }else if(boundReview&&previousConnectivity==='offline'&&statusState?.connectivity==='online'&&authState?.signedIn&&!loading){
        void load();
      }
      paintQuota();
      paintBanner();
    } else if (event?.type === 'workspace' && !loading && !LIST_NEUTRAL_EVENTS.has(event.payload?.type)) {
      void load();
    }
  });

  void load();

  return {
    refresh: () => load({ checkStatus: true }),
    setTab(tab) {
      activeTab = tab === 'trash' ? 'trash' : 'active';
      void load();
    },
    dispose() {
      disposed = true;loadGeneration++;accountGeneration++;
      if (review) clearReviewBinding();
      unsubscribe?.();
    }
  };
}

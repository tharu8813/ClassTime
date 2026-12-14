// Phase 4C: Cloud Workspace Manager, Storage Quota Card, Local Import Dialog, and Sync Conflict Dialog.
import { el, action, clear, labeled, createDialog, closeDialog, confirmAction, toast } from './dom.mjs';
import { svgIcon } from './icons.mjs';
import { collaborationCapabilities, filterCollaborationScope } from './cloud-collaboration-review.mjs';
import { bindCollaborationReview } from './cloud-collaboration-session.mjs';
import { createCollaborationDialogs } from './cloud-collaboration-dialogs.mjs';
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
  ['updatedDesc', '최근 수정순'],
  ['createdDesc', '생성 시간순'],
  ['titleAsc', '이름순'],
  ['sizeDesc', '저장 용량순']
]);

function createPill(text, tone = '', iconName = '') {
  const pill = el('span', `pill cloud-ws-pill${tone ? ` ${tone}` : ''}`);
  if (iconName) pill.append(svgIcon(iconName, 'cloud-ws-pill-icon'));
  pill.append(el('span', '', text));
  return pill;
}

function promptRenameDialog(currentTitle) {
  return new Promise(resolve => {
    const previous = document.activeElement;
    const dialog = createDialog('app-settings-dialog cloud-rename-dialog', { labelledBy: 'cloud-rename-title' });
    const form = el('form', 'lesson-settings-form');
    const header = el('header', 'add-problem-head');
    const heading = el('h2', '', '워크스페이스 이름 변경');
    heading.id = 'cloud-rename-title';
    header.append(heading);

    const body = el('div', 'lesson-settings-body');
    const name = labeled('새 이름', currentTitle || '');
    name.input.required = true;
    name.input.maxLength = 150;
    name.input.autocomplete = 'off';
    const notice = el('p', 'field-warning');
    notice.setAttribute('role', 'alert');
    notice.hidden = true;
    body.append(name.wrap, notice);

    const footer = el('footer', 'lesson-settings-foot');
    const buttons = el('div', 'row-buttons');
    const cancel = action('취소', () => finish(null), 'button subtle');
    const submit = el('button', 'button primary', '변경');
    submit.type = 'submit';
    buttons.append(cancel, submit);
    footer.append(buttons);
    form.append(header, body, footer);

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
        notice.textContent = '워크스페이스 이름을 입력하세요.';
        notice.hidden = false;
        name.input.focus?.();
        return;
      }
      finish(next);
    });
    dialog.addEventListener('cancel', event => { event.preventDefault(); finish(null); });
    dialog.addEventListener('close', () => finish(null));
    dialog.append(form);
    document.body.append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.open = true;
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
  card.setAttribute('aria-label', quota.isFreeLaunch ? '클라우드 저장 용량 및 무료 교육 한도' : '클라우드 저장 용량 및 구독');

  const top = el('div', 'cloud-quota-head');
  const titleWrap = el('div', 'cloud-quota-title-wrap');
  if (quota.isFreeLaunch) {
    // Private classroom use: storage is a working limit, not a plan to buy.
    titleWrap.append(el('strong', 'cloud-quota-plan', '저장 공간'));
  } else {
    titleWrap.append(
      el('strong', 'cloud-quota-plan', `${quota.planLabel} 플랜`),
      createPill(quota.accessLabel, quota.accessState === 'read_only' ? 'warn' : (quota.accessState === 'active' ? 'success' : ''))
    );
    if (quota.isShared) titleWrap.append(createPill('기관 공유 50 GB', 'info'));
  }
  top.append(titleWrap);

  const actionsWrap = el('div', 'cloud-quota-head-actions');
  if (!quota.isFreeLaunch) {
    actionsWrap.append(el('span', 'cloud-quota-upgrade-badge', '플랜 업그레이드 · 출시 예정'));
  }
  if (typeof onRefresh === 'function') {
    const refreshBtn = action('새로 고침', onRefresh, 'button subtle compact', 'refresh');
    actionsWrap.append(refreshBtn);
  }
  top.append(actionsWrap);
  card.append(top);

  const meterWrap = el('div', 'cloud-quota-meter-wrap');
  const meterTrack = el('div', 'cloud-quota-meter-track');
  meterTrack.setAttribute('role', 'progressbar');
  meterTrack.setAttribute('aria-label', '클라우드 저장 용량 사용률');
  meterTrack.setAttribute('aria-valuemin', '0');
  meterTrack.setAttribute('aria-valuemax', '100');
  meterTrack.setAttribute('aria-valuenow', String(quota.percent));
  const meterFill = el('div', `cloud-quota-meter-fill is-${quota.warningLevel}`);
  meterFill.style.width = `${quota.percent}%`;
  meterTrack.append(meterFill);
  meterWrap.append(meterTrack);

  const stats = el('div', 'cloud-quota-stats');
  stats.append(
    el('span', 'cloud-quota-stat-used', `사용 중 ${formatBytes(quota.usedBytes)} / 최대 ${formatBytes(quota.limitBytes)} (${quota.percent}%)`),
    el('span', 'cloud-quota-stat-rem', `남은 용량 ${formatBytes(quota.remainingBytes)}`)
  );
  card.append(meterWrap, stats);

  if (!compact) {
    if (quota.isFreeLaunch) {
      const limitParts = [];
      if (quota.maxWorkspaceStorageBytes) limitParts.push(`워크스페이스당 최대 ${formatBytes(quota.maxWorkspaceStorageBytes)}`);
      if (quota.maxPublishedWorkspaces != null) limitParts.push(`동시 게시 ${quota.maxPublishedWorkspaces}개`);
      if (quota.maxStudentsPerWorkspace != null) limitParts.push(`수업당 학생 ${quota.maxStudentsPerWorkspace}명`);
      if (quota.maxFileBytes) limitParts.push(`파일당 최대 ${formatBytes(quota.maxFileBytes)}`);
      if (limitParts.length) {
        card.append(el('p', 'small-muted cloud-quota-policy', `무료 교육 기본 한도: ${limitParts.join(' · ')}`));
      }
      if (quota.launchNotice) {
        card.append(el('p', 'small-muted cloud-quota-notice', quota.launchNotice));
      }
    } else {
      const policyList = el('p', 'small-muted cloud-quota-policy',
        '워크스페이스 생성 수: Free · Pro · Education 모두 무제한 · 기본 용량(Free 3GB · Pro 10GB · Education 기관 공유 50GB)');
      card.append(policyList);
    }
  }

  if (quota.warningLevel === 'exceeded') {
    const warn = el('p', 'warning-note cloud-quota-warning',
      '클라우드 저장 용량이 가득 찼습니다. 불필요한 클라우드 워크스페이스나 휴지통을 정리해 공간을 확보하세요. 기존 로컬 편집(.classtime/.classworkspace)과 오프라인 저장은 한도 없이 계속 사용할 수 있습니다.');
    warn.setAttribute('role', 'status');
    card.append(warn);
  } else if (quota.warningLevel === 'near') {
    const warn = el('p', 'small-muted cloud-quota-near',
      `저장 용량의 ${quota.percent}%를 사용 중입니다. 불필요한 클라우드 워크스페이스를 휴지통에서 정리하면 공간을 확보할 수 있습니다.`);
    card.append(warn);
  }

  if (quota.accessState === 'read_only') {
    const ro = el('p', 'warning-note cloud-quota-warning',
      '현재 계정은 읽기 전용 상태입니다. 클라우드 워크스페이스 읽기 및 로컬 내보내기는 계속 가능합니다.');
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
    const dialog = createDialog('app-settings-dialog cloud-import-dialog', { labelledBy: 'cloud-import-title' });
    const form = el('form', 'lesson-settings-form');

    const header = el('header', 'add-problem-head');
    const heading = el('h2', '', '기존 워크스페이스 가져오기');
    heading.id = 'cloud-import-title';
    header.append(heading, el('p', 'small-muted', '컴퓨터의 .classworkspace 파일을 클라우드로 가져옵니다. 원본 로컬 파일은 수정되거나 삭제되지 않고 그대로 보존됩니다.'));

    const body = el('div', 'lesson-settings-body cloud-import-body');
    const preserveNote = el('p', 'small-muted cloud-import-preserve',
      '가져오기 후에도 원래 .classworkspace 파일은 PC에 그대로 유지됩니다.');

    const pickRow = el('div', 'workspace-create-path');
    const fileLabel = labeled('선택된 로컬 파일', '');
    fileLabel.input.readOnly = true;
    fileLabel.input.placeholder = '.classworkspace 파일을 선택하세요';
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

    const titleInput = labeled('클라우드 워크스페이스 이름 (선택)', '');
    titleInput.input.maxLength = 150;
    titleInput.input.placeholder = '비워 두면 파일 안의 이름을 사용합니다';

    const duplicateBox = el('div', 'cloud-import-duplicate');
    duplicateBox.hidden = true;
    const duplicateMsg = el('p', 'warning-note');
    const duplicateMode = el('select', 'field-input');
    // Import always creates a new cloud workspace; linking to an existing one is not implemented.
    for (const [val, label] of [
      ['create_copy', '새 이름으로 클라우드에 가져오기 (원본 유지)']
    ]) {
      const opt = el('option', '', label);
      opt.value = val;
      duplicateMode.append(opt);
    }
    const duplicateWrap = el('label', 'field');
    duplicateWrap.append(el('span', 'field-label', '중복 워크스페이스 처리'), duplicateMode);
    duplicateBox.append(duplicateMsg, duplicateWrap);

    const progressBox = el('div', 'cloud-import-progress');
    progressBox.hidden = true;
    progressBox.setAttribute('role', 'status');
    const progressText = el('span', '', '클라우드로 가져오는 중…');
    progressBox.append(svgIcon('cloud'), progressText);

    const notice = el('p', 'field-warning');
    notice.setAttribute('role', 'alert');
    notice.hidden = true;

    body.append(preserveNote, pickRow, titleInput.wrap, duplicateBox, progressBox, notice);

    const footer = el('footer', 'lesson-settings-foot');
    const buttons = el('div', 'row-buttons');
    const cancelBtn = action('취소', () => finish(null), 'button subtle');
    const submitBtn = el('button', 'button primary', '클라우드로 가져오기');
    submitBtn.type = 'submit';
    buttons.append(cancelBtn, submitBtn);
    footer.append(buttons);
    form.append(header, body, footer);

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
        progressText.textContent = '워크스페이스를 검증하고 클라우드로 업로드하는 중…';
        try {
          // Keys must match the main-process allowlist (electron/cloud/sync/ipc.cjs). An extra key such as the
          // old `onDuplicate` made every import fail with invalid_request before anything was sent.
          const payload = {
            path: selectedPath || undefined,
            title: titleInput.input.value.trim() || undefined,
            ...(duplicateDetected ? { duplicateMode: duplicateMode.value } : {})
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
              duplicateBox.hidden = false;
              duplicateMsg.textContent = res.error?.message || '같은 이름 또는 ID의 워크스페이스가 클라우드에 이미 있습니다.';
              submitBtn.textContent = '선택한 방식으로 다시 가져오기';
              return;
            }
            showErrorText(res.error?.message || '워크스페이스 가져오기에 실패했습니다.');
            return;
          }
          toast('클라우드로 가져왔습니다. 원본 로컬 파일은 그대로 유지됩니다.', 'success');
          onImported?.(res);
          finish(res);
        } catch (error) {
          progressBox.hidden = true;
          showErrorText(error?.message || '가져오기 중 오류가 발생했습니다.');
        }
      });
    });

    dialog.addEventListener('cancel', event => { event.preventDefault(); if (!pending) finish(null); });
    dialog.addEventListener('close', () => finish(null));
    dialog.append(form);
    document.body.append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.open = true;
    pickBtn.focus?.();
  });
}

// ---------------------------------------------------------------------------
// Sync Conflict Resolution Dialog (STEP 7)
// ---------------------------------------------------------------------------
export function openSyncConflictDialog(conflict, { client = createCloudWorkspaceClient(), onResolved, canSaveCopy = true, isCurrent = () => true } = {}) {
  return new Promise(resolve => {
    const previous = document.activeElement;
    const dialog = createDialog('app-settings-dialog cloud-conflict-dialog', { labelledBy: 'cloud-conflict-title' });
    const wrap = el('div', 'lesson-settings-form cloud-conflict-wrap');

    const header = el('header', 'add-problem-head');
    const heading = el('h2', '', '동기화 충돌 해결');
    heading.id = 'cloud-conflict-title';
    header.append(
      heading,
      el('p', 'small-muted', '다른 기기에서 워크스페이스가 변경되었습니다. 교사의 데이터가 확인 없이 덮어써지지 않으므로 유지할 버전을 직접 선택해 주세요.')
    );

    const body = el('div', 'lesson-settings-body cloud-conflict-body');

    const localInfo = conflict?.local || {};
    const cloudInfo = conflict?.cloud || {};
    const compareGrid = el('div', 'cloud-conflict-compare');

    const renderVersionCard = (label, badgeText, info, cardClass) => {
      const card = el('section', `cloud-conflict-card ${cardClass}`);
      const cardHead = el('div', 'cloud-conflict-card-head');
      cardHead.append(el('h3', '', label), createPill(badgeText, cardClass === 'is-local' ? 'info' : 'warn'));
      const list = el('dl', 'cloud-conflict-meta');
      const add = (k, v) => { list.append(el('dt', '', k), el('dd', '', v)); };
      add('리비전', info.revision !== undefined && info.revision !== null ? `저장본 ${info.revision}` : '—');
      add('수정 시각', formatDateTime(info.updatedAt));
      add('구성', `수업 ${info.lessonCount ?? 0}개 · 문제 ${info.problemCount ?? 0}개`);
      if (info.summary) add('요약', info.summary);
      card.append(cardHead, list);
      return card;
    };

    compareGrid.append(
      renderVersionCard('로컬 버전 (이 PC)', '현재 작업본', localInfo, 'is-local'),
      renderVersionCard('클라우드 버전', '다른 기기 변경본', cloudInfo, 'is-cloud')
    );
    body.append(compareGrid);

    const diffs = Array.isArray(conflict?.diffs) ? conflict.diffs : [];
    const diffSection = el('section', 'cloud-conflict-diffs');
    diffSection.append(el('h3', 'cloud-conflict-subhead', '변경 사항 비교'));
    if (!diffs.length) {
      diffSection.append(el('p', 'small-muted', '수업·문제 메타데이터 또는 본문이 서로 다릅니다. 원하는 보존 방식을 선택하세요.'));
    } else {
      const diffList = el('ul', 'cloud-conflict-diff-list');
      const CHANGE_LABELS = { added: '추가됨', modified: '수정됨', removed: '삭제됨' };
      for (const item of diffs) {
        const li = el('li', `cloud-conflict-diff-item is-${item.change || 'modified'}`);
        li.append(
          createPill(CHANGE_LABELS[item.change] || item.change || '변경', item.change === 'removed' ? 'warn' : 'info'),
          el('span', 'cloud-conflict-diff-title', item.title || item.lessonTitle || item.id || '항목'),
          ...(item.detail ? [el('span', 'small-muted', item.detail)] : [])
        );
        diffList.append(li);
      }
      diffSection.append(diffList);
    }
    body.append(diffSection);

    const safetyNote = el('p', 'small-muted cloud-conflict-safety',
      '클라우드 버전을 불러오더라도 현재 로컬 작업본은 덮어쓰기 전에 자동으로 로컬 백업으로 안전하게 보관됩니다.');
    body.append(safetyNote);
    if (!canSaveCopy) body.append(el('p', 'small-muted', '공동 관리 워크스페이스에서는 별도 복사본을 만들 수 없습니다.'));

    const notice = el('p', 'field-warning');
    notice.setAttribute('role', 'alert');
    notice.hidden = true;
    body.append(notice);

    const footer = el('footer', 'lesson-settings-foot cloud-conflict-footer');
    let pending = false;
    let closed = false;

    function finish(result) {
      if (closed) return;
      closed = true;
      closeDialog(dialog, previous);
      resolve(result);
    }

    const buttons = [];
    async function choose(strategy, label) {
      if (pending || closed) return;
      if (!isCurrent()) { finish(null); return; }
      pending = true;
      for (const b of buttons) b.disabled = true;
      notice.hidden = true;
      try {
        const res = await client.resolveConflict({
          workspaceId: conflict?.workspaceId,
          strategy
        });
        if (!isCurrent()) { finish(null); return; }
        if (res && res.ok === false) {
          notice.textContent = res.error?.message || `${label} 처리에 실패했습니다. 다시 시도해 주세요.`;
          notice.hidden = false;
          return;
        }
        toast(`${label} 완료`, 'success');
        onResolved?.({ strategy, result: res });
        finish({ strategy, result: res });
      } catch (error) {
        if (!isCurrent()) { finish(null); return; }
        notice.textContent = error?.message || `${label} 처리에 실패했습니다.`;
        notice.hidden = false;
      } finally {
        pending = false;
        if (!closed) for (const b of buttons) b.disabled = false;
      }
    }

    const keepLocalBtn = action('로컬 버전 보존', () => choose('keep_local', '로컬 버전 보존'), 'button primary');
    const useCloudBtn = action('클라우드 버전 불러오기', () => choose('use_cloud', '클라우드 버전 불러오기'), 'button');
    const saveCopyBtn = canSaveCopy ? action('별도 복사본 저장', () => choose('save_copy', '별도 복사본 저장'), 'button subtle', 'copy') : null;
    const cancelBtn = action('나중에 결정', () => finish(null), 'button subtle');
    buttons.push(keepLocalBtn, useCloudBtn, cancelBtn);
    if (saveCopyBtn) buttons.push(saveCopyBtn);

    const actionGroup = el('div', 'row-buttons cloud-conflict-actions');
    actionGroup.append(cancelBtn);
    if (saveCopyBtn) actionGroup.append(saveCopyBtn);
    actionGroup.append(useCloudBtn, keepLocalBtn);
    footer.append(actionGroup);
    wrap.append(header, body, footer);

    dialog.addEventListener('cancel', event => { event.preventDefault(); if (!pending) finish(null); });
    dialog.addEventListener('close', () => finish(null));
    dialog.append(wrap);
    document.body.append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.open = true;
    keepLocalBtn.focus?.();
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
  collaborationReview = null
} = {}) {
  clear(host);
  let activeTab = initialTab === 'trash' ? 'trash' : 'active';
  let query = '';
  let sortBy = 'updatedDesc';
  const review = collaborationReview?.enabled === true;
  const boundReview = review && typeof collaborationReview.invoke === 'function';
  let reviewPort = null, reviewDialogs = null, inboxBtn = null;
  const dialogs = () => boundReview ? reviewDialogs : collaborationReview;
  function clearReviewBinding() {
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
  let disposed = false;
  let loadGeneration = 0, accountGeneration = 0;
  const accountKey = a => a?.signedIn ? JSON.stringify([a.loginGeneration??null,a.email??null]) : 'signed-out';
  const currentAccount = g => !disposed && g === accountGeneration;
  function invalidateAccount(next){
    accountGeneration++;loadGeneration++;items=[];entitlements=null;usage=null;busyId=null;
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
  titleGroup.append(el('h1', '', '온라인 강의'));

  const headerActions = el('div', 'row-buttons cloud-manager-actions');
  const createBtn = action('새 강의', () => onCreateNew?.(), 'button primary compact', 'plus');
  const importBtn = action('PC 파일 가져오기', () => {
    if (typeof onImportLocal === 'function') onImportLocal();
    else openCloudImportDialog({ client, onImported: () => void load() });
  }, 'button subtle compact', 'import');
  const refreshBtn = action('새로 고침', () => void load({ checkStatus: true }), 'button subtle compact', 'refresh');
  headerActions.append(createBtn, importBtn, refreshBtn);
  header.append(titleGroup, headerActions);

  // Tabs (내 워크스페이스 / 휴지통)
  const tabBar = el('div', 'cloud-manager-tabs');
  tabBar.setAttribute('role', 'tablist');
  tabBar.setAttribute('aria-label', '온라인 강의 보기');
  const activeTabBtn = el('button', 'cloud-manager-tab', '내 강의');
  activeTabBtn.type = 'button';
  activeTabBtn.setAttribute('role', 'tab');
  const trashTabBtn = el('button', 'cloud-manager-tab', '휴지통');
  trashTabBtn.type = 'button';
  trashTabBtn.setAttribute('role', 'tab');
  trashTabBtn.append(svgIcon('trash'));
  tabBar.append(activeTabBtn, trashTabBtn);

  // Quota host
  const quotaHost = el('div', 'cloud-manager-quota-host');

  // Offline / warning banner
  const bannerHost = el('div', 'cloud-manager-banner');
  bannerHost.hidden = true;

  // Search & Sort toolbar
  const toolbar = el('div', 'cloud-manager-toolbar');
  const searchWrap = el('div', 'cloud-manager-search-wrap');
  const searchInput = el('input', 'field-input cloud-manager-search');
  searchInput.type = 'search';
  searchInput.placeholder = '강의 검색…';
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

  const listHost = el('div', 'cloud-manager-list-host');
  container.append(header, tabBar, quotaHost, bannerHost, toolbar, listHost);
  host.append(container);

  function syncTabButtons() {
    activeTabBtn.classList.toggle('active', activeTab === 'active');
    activeTabBtn.setAttribute('aria-selected', String(activeTab === 'active'));
    trashTabBtn.classList.toggle('active', activeTab === 'trash');
    trashTabBtn.setAttribute('aria-selected', String(activeTab === 'trash'));
  }

  activeTabBtn.addEventListener('click', () => { if (activeTab !== 'active') { activeTab = 'active'; void load(); } });
  trashTabBtn.addEventListener('click', () => { if (activeTab !== 'trash') { activeTab = 'trash'; void load(); } });

  function paintBanner() {
    clear(bannerHost);
    if (statusState?.connectivity === 'offline') {
      bannerHost.hidden = false;
      bannerHost.append(
        svgIcon('cloudOff'),
        el('span', '', '현재 오프라인 상태입니다. 강의 목록을 새로 가져오지 못할 수 있으며, 열려 있는 강의 편집은 계속 저장됩니다.')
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
    renderStorageQuotaCard(quotaHost, computeQuotaSummary(entitlements, usage), {
      compact: true,
      onRefresh: () => void load({ checkStatus: true })
    });
  }

  async function runRowAction(item, task) {
    if (busyId || disposed || loading || !authState?.signedIn || !items.includes(item)) return;
    const g=accountGeneration;
    const current=()=>currentAccount(g);
    busyId=item.id;
    paintList();
    try { if(current()) await task(current); }
    finally { if(current()){busyId=null;paintList();} }
  }

  function paintList() {
    if (disposed) return;
    syncTabButtons();
    if(inboxBtn)inboxBtn.disabled=loading||!authState?.signedIn||Boolean(loadError)||(boundReview&&!reviewPort?.isCurrent());
    paintBanner();
    clear(listHost);

    if (loading) {
      const loadingBox = el('div', 'empty-message cloud-manager-loading');
      loadingBox.setAttribute('role', 'status');
      loadingBox.append(el('strong', '', '온라인 강의를 불러오는 중…'),
        el('p', 'small-muted', '잠시만 기다려 주세요.'));
      listHost.append(loadingBox);
      return;
    }

    if (authState && !authState.configured) {
      const box = el('div', 'empty-message cloud-manager-empty');
      box.append(
        el('strong', '', '이 버전에서는 아직 온라인 계정이 설정되지 않았습니다'),
        el('p', 'small-muted', '로컬 워크스페이스(.classworkspace) 만들기·열기·채점 등 모든 오프라인 기능은 그대로 사용할 수 있습니다.')
      );
      listHost.append(box);
      return;
    }

    if (authState && !authState.signedIn) {
      const box = el('div', 'empty-message cloud-manager-empty');
      box.append(
        el('strong', '', 'ClassTime 계정에 로그인하면 온라인 강의를 만들고 관리할 수 있습니다'),
        el('p', 'small-muted', '로그인하지 않아도 로컬 파일로 수업을 만들고 학생에게 배포할 수 있습니다.'),
        ...(typeof onOpenAccount === 'function'
          ? [action('ClassTime 계정 로그인', onOpenAccount, 'button primary', 'user')]
          : [])
      );
      listHost.append(box);
      return;
    }

    if (loadError) {
      const errBox = el('div', 'empty-message cloud-manager-error');
      errBox.setAttribute('role', 'alert');
      errBox.append(
        el('strong', '', '온라인 강의 목록을 불러오지 못했습니다'),
        el('p', 'small-muted', loadError),
        action('다시 시도', () => void load({ checkStatus: true }), 'button primary compact', 'refresh')
      );
      listHost.append(errBox);
      return;
    }

    const visible = filterAndSortWorkspaces(review && activeTab === 'active' ? filterCollaborationScope(items,scope) : items, {
      query,
      sortBy,
      includeDeleted: activeTab === 'trash'
    });

    if (!visible.length) {
      const empty = el('div', 'empty-message cloud-manager-empty');
      if (review && activeTab === 'active' && scope !== 'all') {
        empty.append(el('strong','','해당 구분의 강의가 없습니다'));
      } else if (query.trim()) {
        empty.append(
          el('strong', '', '검색 결과가 없습니다'),
          el('p', 'small-muted', `‘${query.trim()}’과 일치하는 워크스페이스를 찾지 못했습니다.`)
        );
      } else if (activeTab === 'trash') {
        empty.append(
          el('strong', '', '휴지통이 비어 있습니다'),
          el('p', 'small-muted', '삭제한 강의는 휴지통에 보관되며 여기에서 복구할 수 있습니다.')
        );
      } else {
        empty.append(
          el('strong', '', '아직 온라인 강의가 없습니다'),
          el('p', 'small-muted', '[새 강의]로 강의를 만들거나, 이 PC의 .classworkspace 파일을 가져와 온라인 강의로 바꿀 수 있습니다.')
        );
      }
      listHost.append(empty);
      return;
    }

    const list = el('div', 'cloud-workspace-list');
    for (const item of visible) {
      const row = el('article', 'cloud-workspace-row');
      row.dataset.workspaceId = item.id;
      const rowBusy = busyId === item.id;
      const cap = review ? collaborationCapabilities(item) : null;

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
        const syncPill = createPill(sync.shortLabel, sync.tone, sync.icon);
        syncPill.title = sync.detail;
        titleRow.append(syncPill);
      } else {
        titleRow.append(createPill('휴지통', 'warn', 'trash'));
      }
      main.append(titleRow);

      if (item.description) {
        main.append(el('p', 'small-muted cloud-workspace-desc', item.description));
      }

      const meta = el('div', 'cloud-workspace-row-meta');
      meta.append(
        el('span', '', `수업 ${item.lessonCount ?? 0} · 문제 ${item.problemCount ?? 0}`),
        el('span', '', formatBytes(item.sizeBytes ?? 0)),
        el('span', '', `수정 ${formatRelativeTime(item.updatedAt)}`),
        el('span', '', `생성 ${formatDateTime(item.createdAt)}`)
      );
      if (activeTab === 'trash' && item.deletedAt) {
        meta.append(el('span', '', `삭제 ${formatDateTime(item.deletedAt)}`));
      }
      main.append(meta);

      const rowActions = el('div', 'cloud-workspace-row-actions');
      if (activeTab === 'active') {
        const openBtn = action('열기', () => runRowAction(item, async (current) => {
          if (cap && !cap.open) return;
          const res = await client.openWorkspace({ workspaceId: item.id });
          if (!current()) return;
          if (res?.ok === false) { toast(res.error?.message || '워크스페이스를 열지 못했습니다.', 'error'); return; }
          await onOpenWorkspace?.(res);
        }), 'button primary compact', 'folderOpen');

        const renameBtn = action('이름 변경', () => runRowAction(item, async (current) => {
          if (cap && !cap.edit) return;
          const nextTitle = await promptRenameDialog(item.title);
          if (!current() || !nextTitle || nextTitle === item.title) return;
          const res = await client.renameWorkspace({ workspaceId: item.id, title: nextTitle });
          if (!current()) return;
          if (res?.ok === false) { toast(res.error?.message || '이름을 변경하지 못했습니다.', 'error'); return; }
          item.title = nextTitle;
          item.updatedAt = new Date().toISOString();
          toast('워크스페이스 이름을 변경했습니다.', 'success');
        }), 'button subtle compact', 'edit');

        const dupBtn = action('복제', () => runRowAction(item, async (current) => {
          if (cap && !cap.clone) return;
          const res = await client.duplicateWorkspace({ workspaceId: item.id });
          if (!current()) return;
          if (res?.ok === false) { toast(res.error?.message || '워크스페이스를 복제하지 못했습니다.', 'error'); return; }
          toast('워크스페이스를 복제했습니다.', 'success');
          await load();
        }), 'button subtle compact', 'copy');

        const exportBtn = action('로컬 내보내기', () => runRowAction(item, async (current) => {
          if (cap && !cap.export) return;
          const res = await client.exportLocalWorkspace({ workspaceId: item.id });
          if (!current()) return;
          if (res?.canceled) return;
          if (res?.ok === false) { toast(res.error?.message || '내보내기에 실패했습니다.', 'error'); return; }
          toast(res?.path ? `.classworkspace 파일로 내보냈습니다: ${res.path}` : '.classworkspace 파일로 내보냈습니다.', 'success');
        }), 'button subtle compact', 'export');

        const delBtn = action('삭제', () => runRowAction(item, async (current) => {
          if (cap && !cap.remove) return;
          if (!await confirmAction(`‘${item.title}’ 워크스페이스를 휴지통으로 이동할까요?`, '휴지통으로 이동', {
            detail: '휴지통에서 복구할 수 있습니다. 로컬에 이미 내려받은 파일은 삭제되지 않습니다.',
            warning: true
          }) || !current()) return;
          const res = await client.deleteWorkspace({ workspaceId: item.id });
          if (!current()) return;
          if (res?.ok === false) { toast(res.error?.message || '삭제하지 못했습니다.', 'error'); return; }
          toast('휴지통으로 이동했습니다.', 'info');
          await load();
        }), 'button danger compact', 'trash');

        for (const b of [openBtn, renameBtn, dupBtn, exportBtn, delBtn]) b.disabled = rowBusy;
        if (cap) {
          openBtn.disabled ||= !cap.open;
          renameBtn.disabled ||= !cap.edit;
          dupBtn.disabled ||= !cap.clone;
          exportBtn.disabled ||= !cap.export;
          delBtn.disabled ||= !cap.remove;
        }
        // One primary action per row; the rest sit in a keyboard-reachable disclosure.
        const more = el('details', 'cloud-row-more');
        const moreSummary = el('summary', 'button subtle compact', '더 보기');
        moreSummary.setAttribute('aria-label', `${item.title || '강의'} 작업 더 보기`);
        const moreMenu = el('div', 'cloud-row-more-menu');
        moreMenu.append(renameBtn, dupBtn, exportBtn, delBtn);
        more.append(moreSummary, moreMenu);
        moreMenu.addEventListener('click', () => { more.open = false; });
        more.addEventListener('focusout', event => { if (!more.contains?.(event.relatedTarget)) more.open = false; });
        more.addEventListener('keydown', event => { if (event.key === 'Escape' && more.open) { more.open = false; moreSummary.focus?.(); } });
        rowActions.append(openBtn, more);
        const rowDialogs=dialogs();
        if (cap?.invite && typeof rowDialogs?.onInvite === 'function') {
          const inviteBtn = action('교사 초대',()=>runRowAction(item,()=>rowDialogs.onInvite({workspaceId:item.id,title:item.title})),'button subtle compact');
          inviteBtn.disabled=rowBusy;
          rowActions.append(inviteBtn);
        }
        if (cap?.invite && typeof rowDialogs?.onRoster === 'function') {
          const rosterBtn = action('공동 관리 교사',()=>runRowAction(item,()=>rowDialogs.onRoster({workspaceId:item.id,title:item.title})),'button subtle compact');
          rosterBtn.disabled=rowBusy;
          rowActions.append(rosterBtn);
        }
      } else {
        const restoreBtn = action('복구', () => runRowAction(item, async (current) => {
          if (review && item.canRestore !== true) return;
          const res = await client.restoreWorkspace({ workspaceId: item.id });
          if (!current()) return;
          if (res?.ok === false) { toast(res.error?.message || '복구하지 못했습니다.', 'error'); return; }
          toast('워크스페이스를 복구했습니다.', 'success');
          await load();
        }), 'button primary compact', 'history');
        restoreBtn.disabled = rowBusy || (review && item.canRestore !== true);
        rowActions.append(restoreBtn);
      }

      row.append(main, rowActions);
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
        accountGeneration++;items=[];entitlements=null;usage=null;busyId=null;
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
        reviewDialogs=createCollaborationDialogs({review:true,invoke:port.invoke,isCurrent:port.isCurrent,onChanged:message=>{
          if(!port.isCurrent())return;
          void load();
          toast(message || '공동 관리 상태가 변경되었습니다. 목록을 갱신합니다.',message ? 'success' : 'info');
        }});
      }
      const [listRes, entRes, quotaRes] = await Promise.all([
        activeTab === 'trash' ? client.listTrash() : client.listWorkspaces(),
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

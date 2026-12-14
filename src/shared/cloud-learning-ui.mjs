// Phase 6B: Student online learning controls, conflict resolution modal,
// online submit review modal, submission history viewer, and announcements dialog.
import {
  el,
  action,
  clear,
  createDialog,
  closeDialog,
  removeDialog,
  toast,
  formatWhen
} from './dom.mjs';
import {
  formatLearningError,
  describeAutosaveState,
  describeSubmissionProblem,
  filterPublicTests
} from './cloud-learning-client.mjs';

function makePill(text, tone = '') {
  return el('span', `pill${tone ? ` ${tone}` : ''}`, text);
}

export function mountCloudLearningControls(container, {
  onOpenSubmit,
  onOpenHistory,
  onOpenAnnouncements,
  onRetryQueue,
  onOpenConflicts,
  onRetrySave,
  // Secondary actions (e.g. the offline submission file) go into the "더 보기" menu with the history.
  extraMenuItems = []
} = {}) {
  if (!container) return { update: () => {}, dispose: () => {} };

  const statusPill = makePill('클라우드 대기', '');
  const conflictBtn = action('충돌 해결', () => { void onOpenConflicts?.(); }, 'button subtle compact', 'warning');
  conflictBtn.hidden = true;
  const retrySaveBtn = action('다시 저장', () => { void onRetrySave?.(); }, 'button subtle compact', 'refresh');
  retrySaveBtn.hidden = true;
  const submitBtn = action('제출', async () => {
    if (submitBtn.disabled) return;
    submitBtn.disabled = true;
    const children = [...submitBtn.childNodes];
    submitBtn.textContent = '제출 준비 중…';
    try { await onOpenSubmit?.(); }
    finally {
      submitBtn.replaceChildren(...children);
      submitBtn.disabled = false;
    }
  }, 'button primary compact', 'export');
  submitBtn.title = '선생님께 답안을 제출합니다. 이 PC에도 제출 파일 백업을 함께 저장합니다.';
  const historyBtn = action('제출 기록과 채점 결과', () => { void onOpenHistory?.(); }, 'button subtle compact', 'history');
  const announceBtn = action('공지', () => { void onOpenAnnouncements?.(); }, 'button subtle compact', 'book');
  const retryBtn = action('보내지 못한 기록 보내기', () => { void onRetryQueue?.(); }, 'button subtle compact', 'refresh');
  retryBtn.hidden = true;
  // One primary action (제출) and the notices stay visible; the rest is one disclosure away.
  const more = el('details', 'student-more-actions');
  const moreSummary = el('summary', 'button subtle compact', '더 보기');
  moreSummary.setAttribute('aria-label', '학습 작업 더 보기');
  const moreMenu = el('div', 'student-more-menu');
  moreMenu.append(historyBtn, ...extraMenuItems.filter(Boolean));
  more.append(moreSummary, moreMenu);
  moreMenu.addEventListener('click', () => { more.open = false; });
  more.addEventListener('focusout', event => { if (!more.contains?.(event.relatedTarget)) more.open = false; });
  more.addEventListener('keydown', event => { if (event.key === 'Escape' && more.open) { more.open = false; moreSummary.focus?.(); } });

  container.append(statusPill, conflictBtn, retrySaveBtn, retryBtn, submitBtn, announceBtn, more);

  function update(state = {}) {
    const desc = describeAutosaveState(state);
    statusPill.textContent = desc.label;
    statusPill.className = `pill${desc.tone ? ` ${desc.tone}` : ''}`;
    const conflictCount = Number.isSafeInteger(state.conflictCount) ? state.conflictCount : (state.status === 'conflict' ? 1 : 0);
    conflictBtn.hidden = !(onOpenConflicts && conflictCount > 0);
    if (conflictCount > 0) {
      conflictBtn.textContent = `충돌 해결 (${conflictCount})`;
    }
    retrySaveBtn.hidden = !(onRetrySave && (state.status === 'error' || state.status === 'offline'));
    const pending = Number.isSafeInteger(state.pending) ? state.pending : 0;
    retryBtn.hidden = pending <= 0;
    if (pending > 0) {
      retryBtn.textContent = `보내지 못한 기록 보내기 (${pending})`;
    }
  }

  return {
    update,
    dispose() {
      statusPill.remove();
      conflictBtn.remove();
      retrySaveBtn.remove();
      retryBtn.remove();
      submitBtn.remove();
      announceBtn.remove();
      more.remove();
    }
  };
}

export function openConflictResolveDialog({
  problemTitle = '문제',
  serverRevision,
  serverUpdatedAt = null,
  onResolve
} = {}) {
  const previous = document.activeElement;
  const dialog = createDialog('student-cloud-dialog', { label: '클라우드 충돌 해결' });
  const title = el('h2', '', '다른 PC와 작업 충돌이 발생했습니다');
  const desc = el(
    'p',
    'small-muted',
    `「${problemTitle}」에 서버의 더 최신 초안(리비전 ${serverRevision ?? '?'}${serverUpdatedAt ? `, ${formatWhen(serverUpdatedAt)}` : ''})이 있습니다. 로컬 코드를 자동으로 덮어쓰지 않았습니다.`
  );
  const note = el('p', 'small-muted', '클라우드 코드를 적용해도 현재 로컬 .classtime 스냅샷이 먼저 자동 백업됩니다.');
  const actionsRow = el('div', 'row-buttons');
  let busy = false;

  const keepLocalBtn = action('내 로컬 코드 유지', async () => {
    if (busy) return;
    busy = true;
    keepLocalBtn.disabled = useCloudBtn.disabled = cancelBtn.disabled = true;
    try {
      await onResolve?.('keep-local');
      removeDialog(dialog, previous);
    } catch (error) {
      toast(formatLearningError(error), 'error');
      busy = false;
      keepLocalBtn.disabled = useCloudBtn.disabled = cancelBtn.disabled = false;
    }
  }, 'button subtle');

  const useCloudBtn = action('클라우드 코드 적용 (로컬 스냅샷 백업)', async () => {
    if (busy) return;
    busy = true;
    keepLocalBtn.disabled = useCloudBtn.disabled = cancelBtn.disabled = true;
    try {
      await onResolve?.('use-cloud');
      removeDialog(dialog, previous);
    } catch (error) {
      toast(formatLearningError(error), 'error');
      busy = false;
      keepLocalBtn.disabled = useCloudBtn.disabled = cancelBtn.disabled = false;
    }
  }, 'button primary');

  const cancelBtn = action('나중에 결정', () => {
    if (!busy) closeDialog(dialog, previous);
  }, 'button subtle');

  actionsRow.append(keepLocalBtn, useCloudBtn, cancelBtn);
  dialog.append(title, desc, note, actionsRow);
  dialog.addEventListener('cancel', event => {
    if (busy) event.preventDefault();
    else closeDialog(dialog, previous);
  });
  document.body.append(dialog);
  dialog.showModal();
  keepLocalBtn.focus();
  return dialog;
}

const DIFF_STATUS_META = Object.freeze({
  same: { label: '같음', tone: '' },
  modified: { label: '다름', tone: 'warn' },
  local_only: { label: '내 PC에만 있음', tone: 'info' },
  cloud_only: { label: '클라우드에만 있음', tone: 'info' }
});
// Monaco language ids by file extension (the same ids as editor-style.mjs, which cannot load outside the app).
const CODE_LANGUAGES = Object.freeze({ java: 'java', py: 'python', cs: 'csharp', c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', sql: 'sql' });
const isResolved = item => item.status === 'keep-local' || item.status === 'use-cloud';
const RESOLVED_LABEL = { 'keep-local': '내 PC 코드 유지함', 'use-cloud': '클라우드 코드 적용함' };

/**
 * Cloud conflict dialog: problems on the left, the selected problem's code side by side on the right
 * (클라우드 | 내 PC, changed lines highlighted by the Monaco diff editor), and the choice under the code.
 */
export function openMultiConflictResolveDialog({
  conflicts = [],
  client = null,
  enrollmentId = null,
  monaco = null,
  onResolveOne,
  onClose
} = {}) {
  const previous = document.activeElement;
  const dialog = createDialog('app-settings-dialog student-cloud-dialog cloud-conflict-dialog', { label: '클라우드 답안 비교' });
  const heading = el('h2', '', conflicts.length > 1 ? `다른 PC와 답안이 다른 문제 ${conflicts.length}개` : '다른 PC와 답안이 다릅니다');
  const intro = el('p', 'small-muted', '문제마다 남길 코드를 고르세요. 클라우드 코드를 적용하면 지금 내 PC 코드는 먼저 백업됩니다.');

  const items = conflicts.map(c => ({
    ...c,
    status: 'pending', // 'pending' | 'keep-local' | 'use-cloud' | 'error'
    errorMessage: '',
    comparison: null,
    compareError: '',
    loading: null,
    fileIndex: 0
  }));
  let selected = 0, busy = false, closed = false;
  // Models replaced in the diff editor are disposed only after its next diff is ready: disposing them while a
  // diff is still being computed makes Monaco throw "no diff result available".
  let diffEditor = null, diffModels = [], retiredModels = [];
  const canCompare = Boolean(client?.compareConflict && enrollmentId);

  const listHost = el('div', 'cloud-conflict-list');
  listHost.setAttribute('role', 'list');
  const compareHost = el('section', 'cloud-conflict-compare');
  const layout = el('div', items.length > 1 ? 'cloud-conflict-layout' : 'cloud-conflict-layout single');
  layout.append(...(items.length > 1 ? [listHost] : []), compareHost);

  // The compare panel keeps one Monaco diff editor; only its contents change between problems and files.
  const compareTitle = el('h3', '');
  const compareStatus = el('span', 'pill');
  const compareHeader = el('div', 'cloud-conflict-compare-header');
  compareHeader.append(compareTitle, compareStatus);
  const sides = el('div', 'cloud-conflict-sides');
  const cloudSide = el('span', '');
  const localSide = el('span', '');
  sides.append(cloudSide, localSide);
  const fileTabs = el('div', 'cloud-conflict-files');
  const diffHost = el('div', 'cloud-conflict-diff');
  const message = el('div', 'cloud-conflict-message');
  const note = el('p', 'small-muted');
  const choiceRow = el('div', 'row-buttons cloud-conflict-choice');
  const localBtn = action('내 PC 코드 유지', () => { void resolveSingle(items[selected], 'keep-local'); }, 'button subtle');
  const cloudBtn = action('클라우드 코드 적용', () => { void resolveSingle(items[selected], 'use-cloud'); }, 'button primary');
  choiceRow.append(localBtn, cloudBtn);
  compareHost.append(compareHeader, sides, fileTabs, message, diffHost, note, choiceRow);

  const summaryPill = makePill(`미해결 ${items.length}건`, 'warn');
  summaryPill.setAttribute('role', 'status');
  const batchLocalBtn = action('남은 문제 모두 내 PC 코드 유지', () => { void resolveRemaining('keep-local'); }, 'button subtle');
  const batchCloudBtn = action('남은 문제 모두 클라우드 적용', () => { void resolveRemaining('use-cloud'); }, 'button subtle');
  const laterBtn = action('나중에 결정', () => { if (!busy) close(); }, 'button subtle');
  const footer = el('div', 'row-buttons cloud-conflict-footer');
  footer.append(summaryPill, el('span', 'cloud-conflict-spacer'));
  if (items.length > 1) footer.append(batchLocalBtn, batchCloudBtn);
  footer.append(laterBtn);

  function close() {
    if (closed) return;
    closed = true;
    disposeDiff();
    const remaining = items.filter(i => !isResolved(i));
    removeDialog(dialog, previous);
    onClose?.(remaining);
  }

  function disposeRetired() {
    for (const model of retiredModels) model.dispose?.();
    retiredModels = [];
  }

  function disposeDiff() {
    diffEditor?.dispose?.();
    diffEditor = null;
    retiredModels.push(...diffModels);
    diffModels = [];
    disposeRetired();
  }

  function statusPill(item) {
    if (isResolved(item)) return ['완료', 'success'];
    if (item.status === 'error') return ['오류', 'err'];
    return ['미해결', 'warn'];
  }

  function renderList() {
    clear(listHost);
    items.forEach((item, index) => {
      const row = el('button', `cloud-conflict-item${index === selected ? ' selected' : ''}`);
      row.type = 'button';
      row.setAttribute('role', 'listitem');
      if (index === selected) row.setAttribute('aria-current', 'true');
      const [label, tone] = statusPill(item);
      const top = el('span', 'cloud-conflict-item-title');
      top.append(el('strong', '', item.problemTitle || item.problemId), makePill(label, tone));
      row.append(top, el('span', 'small-muted', item.serverUpdatedAt ? `클라우드 저장 ${formatWhen(item.serverUpdatedAt)}` : '클라우드에 새 코드'));
      row.addEventListener('click', () => select(index));
      listHost.append(row);
    });
  }

  function updateSummary() {
    const unresolved = items.filter(i => !isResolved(i)).length;
    if (busy) {
      summaryPill.textContent = '답안 동기화 중…';
    } else if (unresolved === 0) {
      summaryPill.textContent = '모든 문제 해결됨';
      summaryPill.className = 'pill success';
      laterBtn.textContent = '닫기';
    } else {
      summaryPill.textContent = `미해결 ${unresolved}건`;
      summaryPill.className = 'pill warn';
    }
    batchLocalBtn.disabled = batchCloudBtn.disabled = busy || unresolved === 0;
    laterBtn.disabled = busy;
  }

  function showDiff(original, modified, filePath) {
    const language = CODE_LANGUAGES[String(filePath || '').split('.').at(-1).toLowerCase()] || 'plaintext';
    if (monaco?.editor?.createDiffEditor) {
      if (!diffEditor) {
        clear(diffHost);
        const editorHost = el('div', 'cloud-conflict-diff-editor');
        diffHost.append(editorHost);
        diffEditor = monaco.editor.createDiffEditor(editorHost, {
          readOnly: true, originalEditable: false, automaticLayout: true, renderSideBySide: true, useInlineViewWhenSpaceIsLimited: false, renderIndicators: true,
          ignoreTrimWhitespace: false, diffWordWrap: 'on', originalAriaLabel: '클라우드 코드', modifiedAriaLabel: '내 PC 코드',
          minimap: { enabled: false }, lineNumbersMinChars: 3, fontSize: 13, scrollBeyondLastLine: false,
          renderMarginRevertIcon: false, renderGutterMenu: false, renderOverviewRuler: false, stickyScroll: { enabled: false }
        });
        diffEditor.onDidUpdateDiff?.(disposeRetired);
      }
      const next = [monaco.editor.createModel(original, language), monaco.editor.createModel(modified, language)];
      diffEditor.setModel({ original: next[0], modified: next[1] });
      retiredModels.push(...diffModels);
      diffModels = next;
      return;
    }
    // Without Monaco: the two versions side by side as plain text.
    clear(diffHost);
    const grid = el('div', 'cloud-conflict-plain');
    grid.append(el('pre', 'code-preview', original), el('pre', 'code-preview', modified));
    diffHost.append(grid);
  }

  function renderCompare() {
    const item = items[selected];
    if (!item) return;
    compareTitle.textContent = item.problemTitle || item.problemId;
    const [label, tone] = statusPill(item);
    compareStatus.textContent = isResolved(item) ? RESOLVED_LABEL[item.status] : label;
    compareStatus.className = `pill ${tone}`;
    const comp = item.comparison;
    const cloudAt = comp?.serverUpdatedAt || item.serverUpdatedAt;
    const localAt = comp?.localSavedAt || item.localSavedAt;
    cloudSide.textContent = `클라우드 · 다른 PC에서 저장${cloudAt ? ` ${formatWhen(cloudAt)}` : ''}`;
    localSide.textContent = `내 PC${localAt ? ` · 마지막 동기화 ${formatWhen(localAt)}` : ''}`;
    clear(fileTabs);
    clear(message);
    note.textContent = '';
    diffHost.hidden = true;

    if (item.errorMessage) message.append(el('p', 'field-warning', item.errorMessage));
    if (!canCompare) {
      message.append(el('p', 'small-muted', '이 수업에서는 코드 비교를 열 수 없습니다. 남길 코드를 바로 고르세요.'));
    } else if (item.compareError) {
      message.append(el('p', 'field-warning', item.compareError), action('다시 불러오기', () => { item.compareError = ''; void loadComparison(item); }, 'button subtle compact'));
    } else if (!comp) {
      message.append(el('p', 'small-muted', '두 코드를 불러오는 중…'));
      void loadComparison(item);
    } else {
      const files = Array.isArray(comp.files) ? comp.files : [];
      const changed = files.filter(f => f.status !== 'same');
      const same = files.length - changed.length;
      if (!changed.length) {
        message.append(el('p', 'small-muted', '두 코드의 내용이 같습니다. 어느 쪽을 골라도 코드는 바뀌지 않습니다.'));
      } else {
        item.fileIndex = Math.min(item.fileIndex, changed.length - 1);
        if (changed.length > 1) {
          changed.forEach((file, index) => {
            const meta = DIFF_STATUS_META[file.status] || { label: file.status, tone: '' };
            const tab = action(file.path, () => { item.fileIndex = index; renderCompare(); }, `button subtle compact${index === item.fileIndex ? ' selected' : ''}`);
            tab.setAttribute('aria-pressed', String(index === item.fileIndex));
            tab.append(makePill(meta.label, meta.tone));
            fileTabs.append(tab);
          });
        }
        const file = changed[item.fileIndex];
        const meta = DIFF_STATUS_META[file.status] || { label: file.status, tone: '' };
        diffHost.hidden = false;
        showDiff(file.cloudContent ?? '', file.localContent ?? '', file.path);
        note.textContent = [
          `${file.path} · ${meta.label}`,
          same ? `같은 파일 ${same}개는 생략했습니다` : ''
        ].filter(Boolean).join(' · ');
      }
    }
    const resolved = isResolved(item);
    localBtn.disabled = cloudBtn.disabled = busy || resolved;
  }

  async function loadComparison(item) {
    if (!canCompare || item.comparison || item.loading) return item.loading;
    item.loading = client.compareConflict(enrollmentId, item.problemId).catch(error => ({ ok: false, error }));
    const res = await item.loading;
    item.loading = null;
    if (closed) return;
    if (res?.ok) item.comparison = res;
    else item.compareError = formatLearningError(res?.error);
    if (items[selected] === item) renderCompare();
  }

  function select(index) {
    if (index === selected || !items[index]) return;
    selected = index;
    renderList();
    renderCompare();
  }

  function render() {
    renderList();
    renderCompare();
    updateSummary();
  }

  function setBusy(nextBusy) {
    busy = nextBusy;
    listHost.setAttribute('aria-busy', String(busy));
    render();
  }

  async function resolveOne(item, resolution) {
    if (isResolved(item)) return true;
    try {
      await onResolveOne?.(item.problemId, resolution);
      item.status = resolution;
      item.errorMessage = '';
      return true;
    } catch (error) {
      item.status = 'error';
      item.errorMessage = formatLearningError(error);
      toast(item.errorMessage, 'error');
      return false;
    }
  }

  function selectNextUnresolved() {
    const next = items.findIndex((item, index) => index > selected && !isResolved(item));
    const any = next >= 0 ? next : items.findIndex(item => !isResolved(item));
    if (any >= 0) selected = any;
  }

  async function resolveSingle(item, resolution) {
    if (busy || !item || isResolved(item)) return;
    setBusy(true);
    try {
      const ok = await resolveOne(item, resolution);
      if (ok) selectNextUnresolved();
      if (ok && items.every(isResolved)) toast('모든 문제의 충돌을 해결했습니다.', 'success');
    } finally {
      setBusy(false);
    }
  }

  async function resolveRemaining(resolution) {
    if (busy) return;
    const targets = items.filter(i => !isResolved(i));
    if (!targets.length) return;
    setBusy(true);
    let succeeded = 0;
    try {
      for (const item of targets) if (await resolveOne(item, resolution)) succeeded++;
      selectNextUnresolved();
      const remaining = items.filter(i => !isResolved(i)).length;
      toast(
        remaining === 0 ? `${succeeded}개 문제의 충돌을 모두 해결했습니다.` : `${succeeded}건 해결, ${remaining}건은 오류가 있어 남아 있습니다.`,
        remaining === 0 ? 'success' : 'warning'
      );
    } finally {
      setBusy(false);
    }
  }

  dialog.append(heading, intro, layout, footer);
  dialog.addEventListener('cancel', event => {
    event.preventDefault?.();
    if (!busy) close();
  });
  document.body.append(dialog);
  render();
  dialog.showModal();
  return dialog;
}

export async function openOnlineSubmitDialog({
  client,
  enrollmentId,
  currentProblemId = null,
  onSubmitted
} = {}) {
  const previous = document.activeElement;
  const dialog = createDialog('student-cloud-dialog', { label: '온라인 제출 검토' });
  const heading = el('h2', '', '온라인 제출 전 검토');
  const subtitle = el('p', 'small-muted', '제출할 문제를 선택하세요. 온라인 제출과 함께 로컬 .classresult 백업 파일도 저장됩니다.');
  const body = el('div', 'stack-gap');
  const statusLine = el('p', 'small-muted', '제출 가능한 문제 상태를 불러오는 중…');
  body.append(statusLine);

  const backupLabel = el('label', 'row-buttons');
  const backupCheckbox = el('input', '');
  backupCheckbox.type = 'checkbox';
  backupCheckbox.checked = true;
  backupLabel.append(backupCheckbox, el('span', 'small-muted', '로컬 .classresult 백업 파일 함께 저장'));

  const footer = el('div', 'row-buttons');
  const submitCurrentBtn = action('현재 문제만 제출', () => { void runSubmit('single'); }, 'button subtle');
  const submitAllBtn = action('선택한 문제 제출', () => { void runSubmit('batch'); }, 'button primary');
  const closeBtn = action('닫기', () => { if (!submitting) removeDialog(dialog, previous); }, 'button subtle');
  submitCurrentBtn.disabled = true;
  submitAllBtn.disabled = true;
  footer.append(submitCurrentBtn, submitAllBtn, closeBtn);

  dialog.append(heading, subtitle, body, backupLabel, footer);
  document.body.append(dialog);
  dialog.showModal();

  let submitting = false;
  let preparedProblems = [];
  const checkboxes = new Map();

  async function loadPrepare() {
    const res = await client.prepareSubmit(enrollmentId);
    clear(body);
    if (!res?.ok) {
      body.append(el('p', 'field-warning', formatLearningError(res?.error)));
      return;
    }
    preparedProblems = res.problems || [];
    if (!preparedProblems.length) {
      body.append(el('p', 'small-muted', '제출할 수 있는 문제가 없습니다.'));
      return;
    }

    for (const item of preparedProblems) {
      const desc = describeSubmissionProblem(item);
      const row = el('div', 'start-recent-row');
      const left = el('label', 'row-buttons');
      const cb = el('input', '');
      cb.type = 'checkbox';
      cb.disabled = !item.canSubmit;
      cb.checked = item.canSubmit && (item.hasLocalChanges || !item.hasSubmission || item.hasOpenResubmission);
      checkboxes.set(item.problemId, cb);

      const titleSpan = el('strong', '', item.title || item.problemId);
      const pill = makePill(desc.statusLabel, desc.tone);
      left.append(cb, titleSpan, pill);
      if (item.hasLocalChanges) {
        left.append(makePill('변경됨', 'info'));
      }

      const rightText = item.dueAt ? `마감: ${formatWhen(item.dueAt)}` : '마감 없음';
      row.append(left, el('span', 'small-muted', rightText));
      body.append(row);
    }

    const currentItem = preparedProblems.find(p => p.problemId === currentProblemId);
    submitCurrentBtn.disabled = !(currentItem && currentItem.canSubmit);
    submitAllBtn.disabled = !preparedProblems.some(p => p.canSubmit);
  }

  async function runSubmit(mode) {
    if (submitting) return;
    const selectedIds = mode === 'single'
      ? (currentProblemId ? [currentProblemId] : [])
      : preparedProblems.filter(p => checkboxes.get(p.problemId)?.checked).map(p => p.problemId);

    if (!selectedIds.length) {
      toast('제출할 문제를 한 개 이상 선택하세요.', 'warning');
      return;
    }

    submitting = true;
    submitCurrentBtn.disabled = submitAllBtn.disabled = closeBtn.disabled = true;
    const alsoSaveLocalResult = backupCheckbox.checked;
    try {
      const res = selectedIds.length === 1 && mode === 'single'
        ? await client.submitProblem(enrollmentId, selectedIds[0], { alsoSaveLocalResult })
        : await client.submitLesson(enrollmentId, selectedIds, { alsoSaveLocalResult });

      if (!res?.ok) {
        toast(formatLearningError(res?.error), 'error');
        return;
      }

      if (mode === 'single') {
        toast(res.queued ? '오프라인 상태여서 제출 대기열에 저장했습니다.' : '온라인 제출을 완료했습니다.', res.queued ? 'warning' : 'success');
      } else {
        const msg = `총 ${res.total}건 중 완료 ${res.succeeded}건${res.queued ? ` · 대기열 ${res.queued}건` : ''}${res.failed?.length ? ` · 실패 ${res.failed.length}건` : ''}`;
        toast(msg, res.failed?.length ? 'warning' : 'success');
      }
      await onSubmitted?.(res);
      removeDialog(dialog, previous);
    } finally {
      submitting = false;
      submitCurrentBtn.disabled = submitAllBtn.disabled = closeBtn.disabled = false;
    }
  }

  dialog.addEventListener('cancel', event => {
    if (submitting) event.preventDefault();
    else removeDialog(dialog, previous);
  });

  void loadPrepare();
  return dialog;
}

export async function openSubmissionHistoryDialog({
  client,
  enrollmentId,
  problems = [],
  onResubmit
} = {}) {
  const previous = document.activeElement;
  const dialog = createDialog('student-cloud-dialog', { label: '내 제출 기록' });
  const heading = el('h2', '', '내 온라인 제출 기록');
  const titleMap = new Map(problems.map(p => [p.id, p.title]));
  const listHost = el('div', 'stack-gap');
  const detailHost = el('div', 'stack-gap');
  const closeBtn = action('닫기', () => removeDialog(dialog, previous), 'button subtle');
  dialog.append(heading, listHost, detailHost, closeBtn);
  document.body.append(dialog);
  dialog.showModal();

  async function showDetail(submissionId) {
    clear(detailHost);
    detailHost.append(el('p', 'small-muted', '제출 상세 정보를 불러오는 중…'));
    const res = await client.getSubmissionDetail(enrollmentId, submissionId);
    clear(detailHost);
    if (!res?.ok) {
      detailHost.append(el('p', 'field-warning', formatLearningError(res?.error)));
      return;
    }

    const card = el('section', 'answer-card');
    const sub = res.submission;
    card.append(el('h3', '', `${titleMap.get(sub.problemId) || '문제'} · #${sub.order}차 제출 (${formatWhen(sub.submittedAt)})`));

    if (sub.officialGrade) {
      const g = sub.officialGrade;
      card.append(makePill(`공식 성적: ${g.score ?? '-'} / ${g.maxPoints ?? '-'} (${g.passed ? '통과' : '미통과'})`, g.passed ? 'success' : 'warn'));
    } else {
      card.append(makePill('교사 채점 대기 중', ''));
    }

    if (res.resubmissionRequest && res.resubmissionRequest.status === 'open') {
      const reqCard = el('div', 'test-card');
      reqCard.append(
        el('strong', '', '선생님의 재제출 요청'),
        el('p', 'small-muted', res.resubmissionRequest.message || '코드를 수정한 뒤 다시 제출해 주세요.')
      );
      if (onResubmit) {
        reqCard.append(action('다시 제출하기', () => {
          removeDialog(dialog, previous);
          void onResubmit(sub.problemId);
        }, 'button primary compact'));
      }
      card.append(reqCard);
    }

    const publicTests = filterPublicTests(res.publicTests);
    if (publicTests.length) {
      const testsWrap = el('div', 'stack-gap');
      testsWrap.append(el('h4', '', '공개 테스트 결과'));
      for (const tc of publicTests) {
        const line = el('p', 'small-muted', `${tc.testRef}: ${tc.outcome}${tc.earnedPoints !== null ? ` (${tc.earnedPoints}/${tc.maxPoints ?? '-'})` : ''}`);
        testsWrap.append(line);
      }
      card.append(testsWrap);
    }

    if (Array.isArray(res.feedback) && res.feedback.length) {
      const fbWrap = el('div', 'stack-gap');
      fbWrap.append(el('h4', '', '교사 피드백'));
      for (const fb of res.feedback) {
        const loc = fb.filePath ? `${fb.filePath}${fb.lineStart ? `:${fb.lineStart}` : ''} · ` : '';
        fbWrap.append(el('p', 'small-muted', `${loc}${fb.body}`));
      }
      card.append(fbWrap);
    }

    if (Array.isArray(res.files) && res.files.length) {
      const filesWrap = el('div', 'stack-gap');
      filesWrap.append(el('h4', '', '제출 시점 코드 (읽기 전용)'));
      for (const file of res.files) {
        filesWrap.append(el('p', 'small-muted', file.path));
        filesWrap.append(el('pre', 'code-preview', file.content || ''));
      }
      card.append(filesWrap);
    }

    detailHost.append(card);
  }

  async function loadList() {
    clear(listHost);
    listHost.append(el('p', 'small-muted', '제출 이력을 불러오는 중…'));
    const res = await client.listSubmissions(enrollmentId);
    clear(listHost);
    if (!res?.ok) {
      listHost.append(el('p', 'field-warning', formatLearningError(res?.error)));
      return;
    }
    const items = res.items || [];
    if (!items.length) {
      listHost.append(el('p', 'small-muted', '아직 온라인으로 제출한 기록이 없습니다.'));
      return;
    }

    for (const item of items) {
      const row = el('div', 'start-recent-row');
      const left = el('div', 'row-buttons');
      left.append(
        el('strong', '', `${titleMap.get(item.problemId) || '문제'} · #${item.order}차`),
        el('span', 'small-muted', formatWhen(item.submittedAt))
      );
      if (item.officialGrade) {
        left.append(makePill(`${item.officialGrade.score ?? '-'}점`, item.officialGrade.passed ? 'success' : 'warn'));
      }
      if (item.hasFeedback) left.append(makePill('피드백', 'info'));
      if (item.openResubmission?.status === 'open') left.append(makePill('재제출 요청', 'warn'));
      row.append(left, action('상세 보기', () => { void showDetail(item.id); }, 'button subtle compact'));
      listHost.append(row);
    }
  }

  dialog.addEventListener('cancel', () => removeDialog(dialog, previous));
  void loadList();
  return dialog;
}

export async function openAnnouncementsDialog({ client, cloudWorkspaceId } = {}) {
  const previous = document.activeElement;
  const dialog = createDialog('student-cloud-dialog', { label: '수업 공지사항' });
  const heading = el('h2', '', '수업 공지사항');
  const listHost = el('div', 'stack-gap');
  const footer = el('div', 'row-buttons');
  const refreshBtn = action('새로 고침', () => { void loadAnnouncements(); }, 'button subtle compact', 'refresh');
  const closeBtn = action('닫기', () => removeDialog(dialog, previous), 'button subtle');
  footer.append(refreshBtn, closeBtn);
  dialog.append(heading, listHost, footer);
  document.body.append(dialog);
  dialog.showModal();

  async function loadAnnouncements() {
    clear(listHost);
    listHost.append(el('p', 'small-muted', '공지사항을 불러오는 중…'));
    refreshBtn.disabled = true;
    const res = await client.listAnnouncements(cloudWorkspaceId);
    refreshBtn.disabled = false;
    clear(listHost);
    if (!res?.ok) {
      listHost.append(el('p', 'field-warning', formatLearningError(res?.error)));
      listHost.append(action('다시 시도', () => { void loadAnnouncements(); }, 'button subtle compact', 'refresh'));
      return;
    }
    const activeItems = (res.items || []).filter(item => !item.withdrawnAt);
    if (!activeItems.length) {
      listHost.append(el('p', 'small-muted', '등록된 공지사항이 없습니다.'));
      return;
    }
    for (const item of activeItems) {
      const card = el('section', 'answer-card');
      card.append(
        el('strong', '', item.title || '공지'),
        el('p', 'small-muted', item.createdAt ? formatWhen(item.createdAt) : ''),
        el('p', '', item.body || '')
      );
      listHost.append(card);
    }
  }

  dialog.addEventListener('cancel', () => removeDialog(dialog, previous));
  await loadAnnouncements();
  return dialog;
}

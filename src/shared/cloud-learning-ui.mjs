// Phase 6B: Student online learning controls, conflict resolution modal,
// online submit review modal, submission history viewer, and announcements dialog.
import {
  el,
  action,
  clear,
  createDialog,
  removeDialog,
  toast,
  formatWhen
} from './dom.mjs';
import {
  formatLearningError,
  describeAutosaveProblem,
  describeAutosaveState,
  describeOutcome,
  describeSubmissionProblem,
  filterPublicTests
} from './cloud-learning-client.mjs';
import { createOnlineDialog, emptyState, loadingState, pill, section, table } from './online-ui.mjs';
import { skeleton } from './skeleton.mjs';

// Status text that changes in place: one text node, the tone as a pill colour class.
const PILL_TONE = { ok: 'success', success: 'success', err: 'danger', warn: 'warn', info: 'blue' };
const pillClass = tone => `pill${PILL_TONE[tone] ? ` ${PILL_TONE[tone]}` : ''}`;
function makePill(text, tone = '') {
  return el('span', pillClass(tone), text);
}

// Kept across problems: the controls are mounted again whenever the student opens another one.
let shownProblem = '';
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

  const statusPill = makePill('저장 준비됨', '');
  statusPill.setAttribute('role', 'status');
  const conflictBtn = action('답안 비교', () => { void onOpenConflicts?.(); }, 'button compact', 'warning');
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
  submitBtn.title = '제출할 문제를 고르고 선생님에게 보냅니다.';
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
    const problem = describeAutosaveProblem(state);
    statusPill.title = problem;
    // Said once per problem: the autosave repeats, the message must not.
    if (problem && problem !== shownProblem) toast(problem, 'warning');
    if (problem || state.status === 'saved') shownProblem = problem;
    statusPill.textContent = desc.label;
    statusPill.className = pillClass(desc.tone);
    const conflictCount = Number.isSafeInteger(state.conflictCount) ? state.conflictCount : (state.status === 'conflict' ? 1 : 0);
    conflictBtn.hidden = !(onOpenConflicts && conflictCount > 0);
    if (conflictCount > 0) {
      conflictBtn.textContent = `답안 비교 (${conflictCount})`;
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

const DIFF_STATUS_META = Object.freeze({
  same: { label: '같음', tone: '' },
  modified: { label: '다름', tone: 'warn' },
  local_only: { label: '내 PC에만 있음', tone: 'info' },
  cloud_only: { label: '온라인에만 있음', tone: 'info' }
});
// Monaco language ids by file extension (the same ids as editor-style.mjs, which cannot load outside the app).
const CODE_LANGUAGES = Object.freeze({ java: 'java', py: 'python', cs: 'csharp', c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', sql: 'sql' });
const isResolved = item => item.status === 'keep-local' || item.status === 'use-cloud';
const RESOLVED_LABEL = { 'keep-local': '내 PC 코드 유지함', 'use-cloud': '온라인 코드 적용함' };

/**
 * Conflict dialog: problems on the left, the selected problem's code side by side on the right
 * (온라인 | 내 PC, changed lines highlighted by the Monaco diff editor), and the choice under the code.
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
  const dialog = createDialog('app-settings-dialog student-cloud-dialog cloud-conflict-dialog', { label: '답안 비교' });
  const heading = el('h2', '', conflicts.length > 1 ? `다른 PC와 답안이 다른 문제 ${conflicts.length}개` : '다른 PC와 답안이 다릅니다');
  const intro = el('p', 'small-muted', '문제마다 남길 코드를 고르세요. 온라인 코드를 적용해도 지금 내 PC의 코드는 먼저 백업합니다.');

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

  // The rows are buttons: a list/listitem role on them would hide from screen readers that they can be pressed.
  const listHost = el('div', 'cloud-conflict-list');
  listHost.setAttribute('role', 'group');
  listHost.setAttribute('aria-label', '답안이 다른 문제');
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
  const cloudBtn = action('온라인 코드 적용', () => { void resolveSingle(items[selected], 'use-cloud'); }, 'button primary');
  choiceRow.append(localBtn, cloudBtn);
  compareHost.append(compareHeader, sides, fileTabs, message, diffHost, note, choiceRow);

  const summaryPill = makePill(`남은 문제 ${items.length}개`, 'warn');
  summaryPill.setAttribute('role', 'status');
  const batchLocalBtn = action('남은 문제 모두 내 PC 코드 유지', () => { void resolveRemaining('keep-local'); }, 'button subtle');
  const batchCloudBtn = action('남은 문제 모두 온라인 코드 적용', () => { void resolveRemaining('use-cloud'); }, 'button subtle');
  const laterBtn = action('나중에 결정', () => { if (!busy) close(); }, 'button subtle');
  const footer = el('div', 'row-buttons cloud-conflict-footer');
  footer.append(summaryPill, el('span', 'cloud-conflict-spacer'));
  footer.append(laterBtn);
  if (items.length > 1) footer.append(batchLocalBtn, batchCloudBtn);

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
    return ['고르기 전', 'warn'];
  }

  function renderList() {
    // Rebuilding the rows drops the focused one: keyboard users stay on the problem they chose.
    const hadFocus = Boolean(listHost.contains?.(document.activeElement));
    clear(listHost);
    let current = null;
    items.forEach((item, index) => {
      const row = el('button', `cloud-conflict-item${index === selected ? ' selected' : ''}`);
      row.type = 'button';
      if (index === selected) row.setAttribute('aria-current', 'true');
      const [label, tone] = statusPill(item);
      const top = el('span', 'cloud-conflict-item-title');
      top.append(el('strong', '', item.problemTitle || item.problemId), makePill(label, tone));
      row.append(top, el('span', 'small-muted', item.serverUpdatedAt ? `온라인 저장 ${formatWhen(item.serverUpdatedAt)}` : '온라인에 새 코드'));
      row.addEventListener('click', () => select(index));
      if (index === selected) current = row;
      listHost.append(row);
    });
    if (hadFocus) current?.focus?.();
  }

  function updateSummary() {
    const unresolved = items.filter(i => !isResolved(i)).length;
    if (busy) {
      summaryPill.textContent = '선택한 코드를 적용하는 중…';
    } else if (unresolved === 0) {
      summaryPill.textContent = '모든 문제 해결됨';
      summaryPill.className = 'pill success';
      laterBtn.textContent = '닫기';
    } else {
      summaryPill.textContent = `남은 문제 ${unresolved}개`;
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
          ignoreTrimWhitespace: false, diffWordWrap: 'on', originalAriaLabel: '온라인 코드', modifiedAriaLabel: '내 PC 코드',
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
    compareStatus.className = pillClass(tone);
    const comp = item.comparison;
    const cloudAt = comp?.serverUpdatedAt || item.serverUpdatedAt;
    const localAt = comp?.localSavedAt || item.localSavedAt;
    cloudSide.textContent = `온라인 · 다른 PC에서 저장${cloudAt ? ` ${formatWhen(cloudAt)}` : ''}`;
    localSide.textContent = `내 PC${localAt ? ` · 마지막 저장 ${formatWhen(localAt)}` : ''}`;
    clear(fileTabs);
    clear(message);
    note.textContent = '';
    diffHost.hidden = true;

    if (item.errorMessage) message.append(el('p', 'field-warning', item.errorMessage));
    if (!canCompare) {
      message.append(el('p', 'small-muted', '이 강의에서는 코드 비교를 열 수 없습니다. 남길 코드를 바로 고르세요.'));
    } else if (item.compareError) {
      message.append(el('p', 'field-warning', item.compareError), action('다시 불러오기', () => { item.compareError = ''; void loadComparison(item); }, 'button subtle compact'));
    } else if (!comp) {
      message.append(skeleton('두 코드를 불러오는 중…', { shape: 'code' }));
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
      if (ok && items.every(isResolved)) toast('모든 문제의 답안을 정했습니다.', 'success');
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
        remaining === 0 ? `${succeeded}개 문제의 답안을 모두 정했습니다.` : `${succeeded}개를 정했고, ${remaining}개는 오류가 있어 남아 있습니다.`,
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
  prepare = null,
  onSubmitted
} = {}) {
  const previous = document.activeElement;
  const ui = createOnlineDialog({ id: 'online-submit-title', title: '답안 제출', subtitle: '제출할 문제를 고르세요. 마감 전에는 고쳐서 다시 낼 수 있습니다.', className: 'student-submit-dialog', compact: true });
  const { dialog, body } = ui;

  const backupCheckbox = el('input', '');
  backupCheckbox.type = 'checkbox';
  backupCheckbox.checked = true;
  const backupLabel = el('label', 'online-check');
  backupLabel.title = '온라인 제출과 같은 내용을 제출 파일(.classresult)로도 이 PC에 저장합니다.';
  backupLabel.append(backupCheckbox, el('span', '', '제출 파일도 이 PC에 저장'));

  let submitting = false;
  let problems = null;
  let loadError = '';
  let failures = new Map();
  const selected = new Set();
  let closed = false;
  const close = () => { if (!submitting) { closed = true; removeDialog(dialog, previous); } };
  const submittable = () => (problems || []).filter(item => item.canSubmit);

  function renderFooter() {
    const submitBtn = action(submitting ? '제출하는 중…' : selected.size ? `${selected.size}개 문제 제출` : '제출', runSubmit, 'button primary', 'export');
    submitBtn.disabled = submitting || !selected.size;
    const closeBtn = action('닫기', close, 'button subtle');
    closeBtn.disabled = backupCheckbox.disabled = submitting;
    ui.setFooter({ start: [backupLabel], buttons: [closeBtn, submitBtn] });
  }

  function render() {
    clear(body);
    if (loadError) body.append(emptyState('제출 상태를 확인하지 못했습니다', loadError, action('다시 시도', load, 'button compact', 'refresh')));
    else if (!problems) body.append(loadingState('제출할 수 있는 문제를 확인하는 중…'));
    else if (!problems.length) body.append(emptyState('제출할 문제가 없습니다', '선생님이 문제를 공개하면 여기에서 제출할 수 있습니다.'));
    else {
      const all = submittable();
      const changed = all.filter(item => item.hasOpenResubmission || !item.hasSubmission || item.hasLocalChanges);
      const pick = items => { selected.clear(); for (const item of items) selected.add(item.problemId); render(); };
      const tools = el('div', 'online-toolbar');
      const current = all.find(item => item.problemId === currentProblemId);
      for (const [label, items] of [['지금 푸는 문제', current ? [current] : []], [`아직 안 냈거나 고친 문제 ${changed.length}개`, changed], ['선택 해제', []]]) {
        if (!items.length && label !== '선택 해제') continue;
        const button = action(label, () => pick(items), 'button subtle compact');
        button.disabled = submitting;
        tools.append(button);
      }
      const list = el('div', 'online-list');
      for (const item of problems) {
        const desc = describeSubmissionProblem(item);
        const row = el('label', 'online-row');
        const box = el('input', '');
        box.type = 'checkbox';
        box.disabled = submitting || !item.canSubmit;
        box.checked = selected.has(item.problemId);
        box.addEventListener('change', () => { if (box.checked) selected.add(item.problemId); else selected.delete(item.problemId); renderFooter(); });
        const main = el('span', 'online-row-main');
        const titleLine = el('span', 'online-row-title');
        titleLine.append(el('span', '', item.title || '문제'));
        if (item.problemId === currentProblemId) titleLine.append(pill('지금 푸는 문제', 'info'));
        main.append(titleLine);
        const failed = failures.get(item.problemId);
        if (failed) main.append(el('span', 'field-warning', `제출하지 못했습니다: ${failed}`));
        else main.append(el('span', 'small-muted', item.dueAt ? `마감 ${formatWhen(item.dueAt)}` : '마감 없음'));
        row.append(box, main, pill(desc.statusLabel, desc.tone));
        list.append(row);
      }
      body.append(tools, list);
    }
    renderFooter();
  }

  async function load() {
    loadError = ''; problems = null;
    render();
    const res = await client.prepareSubmit(enrollmentId).catch(error => ({ ok: false, error }));
    if (!res?.ok) { loadError = formatLearningError(res?.error); render(); return; }
    problems = res.problems || [];
    const can = new Set(submittable().map(item => item.problemId));
    for (const id of [...selected]) if (!can.has(id)) selected.delete(id);
    // Start with the problem on screen only: handing in untouched problems must be a deliberate choice.
    if (!selected.size && !failures.size && can.has(currentProblemId)) selected.add(currentProblemId);
    render();
  }

  async function runSubmit() {
    if (submitting || !selected.size) return;
    const ids = (problems || []).filter(item => selected.has(item.problemId)).map(item => item.problemId);
    submitting = true;
    ui.clearError();
    failures = new Map();
    render();
    const alsoSaveLocalResult = backupCheckbox.checked;
    let res;
    try {
      res = ids.length === 1
        ? await client.submitProblem(enrollmentId, ids[0], { alsoSaveLocalResult })
        : await client.submitLesson(enrollmentId, ids, { alsoSaveLocalResult });
    } catch (error) {
      res = { ok: false, error };
    } finally {
      submitting = false;
    }
    if (!res?.ok) {
      ui.showError('제출하지 못했습니다', formatLearningError(res?.error));
      render();
      return;
    }
    const queued = ids.length === 1 ? (res.queued ? 1 : 0) : res.queued || 0;
    const failed = ids.length === 1 ? [] : res.failed || [];
    const done = ids.length - queued - failed.length;
    await onSubmitted?.(res);
    if (!failed.length) removeDialog(dialog, previous);
    if (queued) toast(`인터넷에 연결되면 ${queued}개 문제를 자동으로 제출합니다. 그때까지 이 PC에 보관합니다.`, 'warning');
    if (done > 0) toast(`${done}개 문제를 제출했습니다.`, 'success');
    if (!failed.length) return;
    // Keep the window open on the problems that did not go through, with the reason next to each one.
    failures = new Map(failed.map(item => [item.problemId, formatLearningError(item.error)]));
    selected.clear();
    for (const item of failed) selected.add(item.problemId);
    ui.showError(`${failed.length}개 문제를 제출하지 못했습니다`, '이유를 확인한 뒤 다시 제출하세요.');
    await load();
  }

  dialog.addEventListener('cancel', event => { event.preventDefault?.(); close(); });
  ui.open();
  render();
  // prepare() sends the code on screen first. It returns false when another window (a conflict) must come first.
  void (async () => {
    if (prepare && !await prepare(() => !closed)) { close(); return; }
    if (!closed) await load();
  })();
  return dialog;
}

export async function openSubmissionHistoryDialog({
  client,
  enrollmentId,
  problems = [],
  onResubmit
} = {}) {
  const previous = document.activeElement;
  const ui = createOnlineDialog({ id: 'online-history-title', title: '제출 기록과 채점 결과', subtitle: '제출을 고르면 점수, 선생님 피드백, 제출한 코드를 볼 수 있습니다.', className: 'student-history-dialog' });
  const { dialog, body } = ui;
  const titleMap = new Map(problems.map(p => [p.id, p.title]));
  const titleOf = id => titleMap.get(id) || '문제';
  const close = () => removeDialog(dialog, previous);
  let items = null, listError = '', selectedId = null, detail = null, detailToken = 0, fileIndex = 0;

  function renderFooter() {
    ui.setFooter({ start: [action('새로 고침', loadList, 'button subtle compact', 'refresh')], buttons: [action('닫기', close, 'button')] });
  }

  function renderList() {
    const list = el('div', 'online-list online-split-list');
    for (const item of items) {
      const row = el('button', `online-row${item.id === selectedId ? ' selected' : ''}`);
      row.type = 'button';
      if (item.id === selectedId) row.setAttribute('aria-current', 'true');
      const main = el('span', 'online-row-main');
      main.append(el('span', 'online-row-title', titleOf(item.problemId)), el('span', 'small-muted', `${item.order}번째 제출 · ${formatWhen(item.submittedAt)}`));
      const marks = el('span', 'online-row-marks');
      if (item.openResubmission?.status === 'open') marks.append(pill('재제출 요청', 'warn'));
      else if (item.officialGrade) marks.append(pill(`${item.officialGrade.score ?? '-'}점`, item.officialGrade.passed ? 'ok' : 'err'));
      else marks.append(pill('채점 전'));
      row.append(main, marks);
      row.addEventListener('click', () => { void showDetail(item.id); });
      list.append(row);
    }
    return list;
  }

  function renderDetail() {
    const host = el('div', 'online-split-detail');
    if (!detail) { host.append(loadingState('제출 내용을 불러오는 중…', { shape: 'text', rows: 6 })); return host; }
    if (detail.error) { host.append(emptyState('제출 내용을 불러오지 못했습니다', detail.error, action('다시 시도', () => showDetail(selectedId), 'button compact', 'refresh'))); return host; }
    const sub = detail.submission, grade = sub.officialGrade;
    const result = el('section', `student-result${grade ? (grade.passed ? ' is-pass' : ' is-fail') : ''}`);
    const resultText = el('div', 'online-row-main');
    resultText.append(el('h3', '', titleOf(sub.problemId)), el('p', 'small-muted', `${sub.order}번째 제출 · ${formatWhen(sub.submittedAt)}`));
    const score = el('div', 'student-result-score');
    if (grade) score.append(el('strong', '', `${grade.score ?? '-'}`), el('span', 'small-muted', `/ ${grade.maxPoints ?? '-'}점`), pill(grade.passed ? '통과' : '미통과', grade.passed ? 'ok' : 'err'));
    else score.append(pill('채점 전'), el('span', 'small-muted', '선생님이 채점하면 점수가 표시됩니다.'));
    result.append(resultText, score);
    host.append(result);

    if (detail.resubmissionRequest?.status === 'open') {
      const note = el('div', 'online-note is-warn');
      const text = el('div', '');
      text.append(el('strong', '', '선생님이 다시 제출해 달라고 요청했습니다'), el('p', '', detail.resubmissionRequest.message || '코드를 고친 뒤 다시 제출해 주세요.'));
      note.append(text);
      if (onResubmit) note.append(action('이 문제 다시 제출', () => { close(); void onResubmit(sub.problemId); }, 'button primary compact', 'export'));
      host.append(note);
    }

    if (detail.feedback?.length) {
      const block = section('선생님 피드백');
      const list = el('div', 'online-list');
      for (const fb of detail.feedback) {
        const row = el('div', 'online-row');
        const main = el('div', 'online-row-main');
        main.append(el('p', 'student-feedback-body', fb.body), el('span', 'small-muted', fb.filePath ? `${fb.filePath}${fb.lineStart ? ` ${fb.lineStart}줄` : ''}` : '제출 전체'));
        row.append(main);
        list.append(row);
      }
      block.append(list);
      host.append(block);
    }

    const publicTests = filterPublicTests(detail.publicTests);
    if (publicTests.length) {
      const passed = publicTests.filter(t => t.outcome === 'passed').length;
      const block = section('공개 테스트', { detail: `${publicTests.length}개 중 ${passed}개 통과` });
      const { wrap, body: rows } = table(['테스트', '결과', '점수'], { label: '공개 테스트 결과' });
      for (const tc of publicTests) {
        const meta = describeOutcome(tc.outcome);
        const tr = el('tr'), cell = el('td');
        cell.append(pill(meta.label, meta.tone));
        const known = tc.earnedPoints !== null && tc.earnedPoints !== undefined;
        tr.append(el('td', '', tc.testRef), cell, el('td', '', known ? `${tc.earnedPoints} / ${tc.maxPoints ?? '-'}` : '—'));
        rows.append(tr);
      }
      block.append(wrap);
      host.append(block);
    }

    const files = detail.files || [];
    if (files.length) {
      const block = section('제출한 코드', { detail: '제출할 때의 코드입니다. 여기에서는 고칠 수 없습니다.' });
      if (files.length > 1) {
        const tabs = el('div', 'online-toolbar');
        files.forEach((file, index) => {
          const tab = action(file.path, () => { fileIndex = index; render(); }, 'online-segment');
          tab.setAttribute('aria-pressed', String(index === fileIndex));
          tabs.append(tab);
        });
        block.append(tabs);
      } else block.append(el('p', 'small-muted', files[0].path));
      block.append(el('pre', 'code-preview', files[Math.min(fileIndex, files.length - 1)].content || ''));
      host.append(block);
    }
    return host;
  }

  function render() {
    const listScroll = body.querySelector?.('.online-split-list')?.scrollTop || 0;
    clear(body);
    if (listError) body.append(emptyState('제출 기록을 불러오지 못했습니다', listError, action('다시 시도', loadList, 'button compact', 'refresh')));
    else if (!items) body.append(loadingState('제출 기록을 불러오는 중…'));
    else if (!items.length) body.append(emptyState('아직 제출한 기록이 없습니다', '문제를 풀고 [제출]을 누르면 여기에 기록이 남습니다.'));
    else {
      const split = el('div', 'online-split');
      const list = renderList();
      split.append(list, renderDetail());
      body.append(split);
      if (listScroll) list.scrollTop = listScroll;
    }
    renderFooter();
  }

  // The list is rebuilt with the detail; keyboard users stay on the row they chose.
  function renderKeepingFocus(inList) {
    render();
    if (inList) body.querySelector?.('.online-split-list [aria-current="true"]')?.focus();
  }

  async function showDetail(submissionId) {
    const token = ++detailToken;
    const inList = () => Boolean(document.activeElement?.closest?.('.online-split-list'));
    selectedId = submissionId; detail = null; fileIndex = 0;
    renderKeepingFocus(inList());
    const res = await client.getSubmissionDetail(enrollmentId, submissionId).catch(error => ({ ok: false, error }));
    if (token !== detailToken) return;
    detail = res?.ok ? res : { error: formatLearningError(res?.error) };
    renderKeepingFocus(inList());
  }

  async function loadList() {
    items = null; listError = '';
    render();
    const res = await client.listSubmissions(enrollmentId).catch(error => ({ ok: false, error }));
    if (!res?.ok) { listError = formatLearningError(res?.error); render(); return; }
    items = res.items || [];
    const first = items.find(item => item.id === selectedId) || items.find(item => item.openResubmission?.status === 'open') || items[0];
    if (first) await showDetail(first.id); else render();
  }

  dialog.addEventListener('cancel', event => { event.preventDefault?.(); close(); });
  ui.open();
  void loadList();
  return dialog;
}

export async function openAnnouncementsDialog({ client, cloudWorkspaceId } = {}) {
  const previous = document.activeElement;
  const ui = createOnlineDialog({ id: 'online-notice-title', title: '공지', subtitle: '선생님이 이 강의에 올린 공지입니다.', compact: true });
  const { dialog, body } = ui;
  const close = () => removeDialog(dialog, previous);
  const refreshBtn = action('새로 고침', () => load(), 'button subtle compact', 'refresh');
  ui.setFooter({ start: [refreshBtn], buttons: [action('닫기', close, 'button')] });

  async function load() {
    clear(body);
    body.append(loadingState('공지를 불러오는 중…'));
    refreshBtn.disabled = true;
    const res = await client.listAnnouncements(cloudWorkspaceId).catch(error => ({ ok: false, error }));
    refreshBtn.disabled = false;
    clear(body);
    if (!res?.ok) {
      body.append(emptyState('공지를 불러오지 못했습니다', formatLearningError(res?.error), action('다시 시도', () => load(), 'button compact', 'refresh')));
      return;
    }
    const active = (res.items || []).filter(item => !item.withdrawnAt);
    if (!active.length) { body.append(emptyState('아직 공지가 없습니다', '선생님이 공지를 올리면 여기에 표시됩니다.')); return; }
    const list = el('div', 'online-list');
    for (const item of active) {
      const row = el('article', 'online-row online-notice');
      const main = el('div', 'online-row-main');
      main.append(el('strong', 'online-row-title', item.title || '공지'), el('span', 'small-muted', item.createdAt ? formatWhen(item.createdAt) : ''), el('p', '', item.body || ''));
      row.append(main);
      list.append(row);
    }
    body.append(list);
  }

  dialog.addEventListener('cancel', event => { event.preventDefault?.(); close(); });
  ui.open();
  await load();
  return dialog;
}

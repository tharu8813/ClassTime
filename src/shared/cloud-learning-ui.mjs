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
  same: { label: '동일', tone: '' },
  modified: { label: '변경됨', tone: 'warn' },
  local_only: { label: '로컬 전용', tone: 'info' },
  cloud_only: { label: '클라우드 전용', tone: 'info' }
});

export function openMultiConflictResolveDialog({
  conflicts = [],
  client = null,
  enrollmentId = null,
  onResolveOne,
  onClose
} = {}) {
  const previous = document.activeElement;
  const dialog = createDialog('app-settings-dialog student-cloud-dialog', { label: '클라우드 답안 비교' });
  const heading = el('h2', '', `저장할 답안을 선택하세요 (${conflicts.length}개 문제)`);
  const intro = el(
    'p',
    'small-muted',
    '내 PC와 클라우드의 코드를 비교하세요. 클라우드 적용 전에는 내 PC의 답안을 백업합니다. 나중에 결정하려면 상단의 ‘충돌 해결’에서 다시 열 수 있습니다.'
  );

  const items = conflicts.map(c => ({
    ...c,
    status: 'pending', // 'pending' | 'keep-local' | 'use-cloud' | 'error'
    errorMessage: '',
    comparison: null,
    diffOpen: false
  }));

  const summaryPill = makePill(`미해결 ${items.length}건`, 'warn');
  const batchRow = el('div', 'row-buttons');
  const batchLocalBtn = action('남은 문제 모두 로컬 유지', () => { void resolveRemaining('keep-local'); }, 'button subtle');
  const batchCloudBtn = action('남은 문제 모두 클라우드 적용 (백업 후)', () => { void resolveRemaining('use-cloud'); }, 'button primary');
  const laterBtn = action('나중에 결정', () => {
    if (busy) return;
    const remaining = items.filter(i => i.status === 'pending' || i.status === 'error');
    removeDialog(dialog, previous);
    onClose?.(remaining);
  }, 'button subtle');

  summaryPill.setAttribute('role', 'status');
  batchRow.append(summaryPill);
  if (items.length > 1) batchRow.append(batchLocalBtn, batchCloudBtn);
  batchRow.append(laterBtn);

  const listHost = el('div', 'stack-gap');
  const diffHost = el('div', 'stack-gap');
  let busy = false;

  function setBusy(nextBusy) {
    busy = nextBusy;
    if (busy) {
      for (const item of items) item.diffOpen = false;
      clear(diffHost);
    }
    listHost.setAttribute('aria-busy', String(busy));
    batchLocalBtn.disabled = nextBusy;
    batchCloudBtn.disabled = nextBusy;
    laterBtn.disabled = nextBusy;
    renderList();
  }

  function updateSummary() {
    if (busy) {
      summaryPill.textContent = '답안 동기화 중…';
      return;
    }
    const unresolved = items.filter(i => i.status === 'pending' || i.status === 'error').length;
    if (unresolved === 0) {
      summaryPill.textContent = '모든 충돌 해결됨';
      summaryPill.className = 'pill success';
      batchLocalBtn.disabled = true;
      batchCloudBtn.disabled = true;
      laterBtn.textContent = '닫기';
    } else {
      summaryPill.textContent = `미해결 ${unresolved}건`;
      summaryPill.className = 'pill warn';
    }
  }

  async function resolveOne(item, resolution) {
    if (item.status === 'keep-local' || item.status === 'use-cloud') return true;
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

  async function resolveSingle(item, resolution) {
    if (busy) return;
    setBusy(true);
    try {
      const ok = await resolveOne(item, resolution);
      updateSummary();
      if (ok && items.every(i => i.status === 'keep-local' || i.status === 'use-cloud')) {
        toast('모든 문제의 충돌을 해결했습니다.', 'success');
      }
    } finally {
      setBusy(false);
    }
  }

  async function resolveRemaining(resolution) {
    if (busy) return;
    const targets = items.filter(i => i.status === 'pending' || i.status === 'error');
    if (!targets.length) return;
    setBusy(true);
    let succeeded = 0;
    try {
      for (const item of targets) {
        const ok = await resolveOne(item, resolution);
        if (ok) succeeded++;
      }
      updateSummary();
      const remaining = items.filter(i => i.status === 'pending' || i.status === 'error').length;
      toast(
        remaining === 0
          ? `${succeeded}개 문제의 충돌을 모두 해결했습니다.`
          : `${succeeded}건 해결, ${remaining}건은 오류가 있어 남아 있습니다.`,
        remaining === 0 ? 'success' : 'warning'
      );
    } finally {
      setBusy(false);
    }
  }

  async function toggleCompare(item) {
    if (busy) return;
    if (item.diffOpen) {
      item.diffOpen = false;
      renderList();
      renderDiff(null);
      return;
    }
    for (const it of items) it.diffOpen = false;
    item.diffOpen = true;
    renderList();
    if (!item.comparison && client?.compareConflict && enrollmentId) {
      clear(diffHost);
      diffHost.append(el('p', 'small-muted', `「${item.problemTitle || '문제'}」 코드 차이를 불러오는 중…`));
      const res = await client.compareConflict(enrollmentId, item.problemId).catch(error => ({ ok: false, error }));
      if (!item.diffOpen || busy || !dialog.open) return;
      if (!res?.ok) {
        clear(diffHost);
        diffHost.append(el('p', 'field-warning', formatLearningError(res?.error)));
        return;
      }
      item.comparison = res;
    }
    renderDiff(item);
  }

  function renderDiff(item) {
    clear(diffHost);
    if (!item || !item.comparison) return;
    const comp = item.comparison;
    const box = el('section', 'answer-card');
    const title = el('h3', '', `코드 비교 · ${comp.problemTitle || item.problemTitle || '문제'}`);
    const meta = el(
      'p',
      'small-muted',
      `로컬(r${comp.localRevision ?? 0}${comp.localSavedAt ? `, ${formatWhen(comp.localSavedAt)}` : ''}) ↔ 클라우드(r${comp.serverRevision ?? '?'}${comp.serverUpdatedAt ? `, ${formatWhen(comp.serverUpdatedAt)}` : ''})`
    );
    box.append(title, meta);

    const files = Array.isArray(comp.files) ? comp.files : [];
    if (!files.length) {
      box.append(el('p', 'small-muted', '비교할 파일이 없습니다.'));
    } else {
      for (const file of files) {
        const fileCard = el('div', 'test-card');
        const statusMeta = DIFF_STATUS_META[file.status] || { label: file.status, tone: '' };
        const fileHeader = el('div', 'row-buttons');
        fileHeader.append(el('strong', '', file.path), makePill(statusMeta.label, statusMeta.tone));
        fileCard.append(fileHeader);

        if (file.status !== 'same') {
          if (file.localContent !== null && file.localContent !== undefined) {
            fileCard.append(el('p', 'small-muted', `내 로컬 코드 (${file.localBytes ?? 0} B)`));
            fileCard.append(el('pre', 'code-preview', file.localContent));
          }
          if (file.cloudContent !== null && file.cloudContent !== undefined) {
            fileCard.append(el('p', 'small-muted', `클라우드 코드 (${file.cloudBytes ?? 0} B)`));
            fileCard.append(el('pre', 'code-preview', file.cloudContent));
          }
        }
        box.append(fileCard);
      }
    }
    diffHost.append(box);
  }

  function renderList() {
    clear(listHost);
    for (const item of items) {
      const card = el('section', 'test-card');
      const top = el('div', 'start-recent-row');
      const info = el('div', 'stack-gap');
      const titleRow = el('div', 'row-buttons');
      titleRow.append(el('strong', '', item.problemTitle || item.problemId));

      if (item.status === 'keep-local') titleRow.append(makePill('로컬 유지 완료', 'success'));
      else if (item.status === 'use-cloud') titleRow.append(makePill('클라우드 적용 완료', 'success'));
      else if (item.status === 'error') titleRow.append(makePill('오류', 'err'));
      else titleRow.append(makePill('미해결', 'warn'));

      const subText = `서버 리비전 ${item.serverRevision ?? '?'}${item.serverUpdatedAt ? ` (${formatWhen(item.serverUpdatedAt)})` : ''}${item.localSavedAt ? ` · 로컬 저장 ${formatWhen(item.localSavedAt)}` : ''}`;
      info.append(titleRow, el('p', 'small-muted', subText));
      if (item.errorMessage) info.append(el('p', 'field-warning', item.errorMessage));

      const btns = el('div', 'row-buttons');
      if (client?.compareConflict && enrollmentId) {
        const cmpBtn = action(item.diffOpen ? '비교 닫기' : '코드 비교', () => { void toggleCompare(item); }, 'button subtle compact');
        cmpBtn.disabled = busy;
        btns.append(cmpBtn);
      }
      const resolved = item.status === 'keep-local' || item.status === 'use-cloud';
      const localBtn = action('내 로컬 유지', () => { void resolveSingle(item, 'keep-local'); }, 'button subtle compact');
      const cloudBtn = action('클라우드 적용', () => { void resolveSingle(item, 'use-cloud'); }, 'button primary compact');
      localBtn.disabled = busy || resolved;
      cloudBtn.disabled = busy || resolved;
      btns.append(localBtn, cloudBtn);

      top.append(info, btns);
      card.append(top);
      listHost.append(card);
    }
    updateSummary();
  }

  dialog.append(heading, intro, batchRow, listHost, diffHost);
  dialog.addEventListener('cancel', event => {
    if (busy) {
      event.preventDefault();
      return;
    }
    const remaining = items.filter(i => i.status === 'pending' || i.status === 'error');
    removeDialog(dialog, previous);
    onClose?.(remaining);
  });
  document.body.append(dialog);
  renderList();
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

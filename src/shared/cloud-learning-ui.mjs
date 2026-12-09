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
  onRetryQueue
} = {}) {
  if (!container) return { update: () => {}, dispose: () => {} };

  const statusPill = makePill('클라우드 대기', '');
  const submitBtn = action('온라인 제출', () => { void onOpenSubmit?.(); }, 'button primary compact', 'export');
  submitBtn.title = '문제를 선택해 온라인으로 제출하고 로컬 .classresult 백업도 함께 저장합니다.';
  const historyBtn = action('내 제출 기록', () => { void onOpenHistory?.(); }, 'button subtle compact', 'history');
  const announceBtn = action('공지', () => { void onOpenAnnouncements?.(); }, 'button subtle compact', 'book');
  const retryBtn = action('대기열 재전송', () => { void onRetryQueue?.(); }, 'button subtle compact', 'refresh');
  retryBtn.hidden = true;

  container.append(statusPill, retryBtn, submitBtn, historyBtn, announceBtn);

  function update(state = {}) {
    const desc = describeAutosaveState(state);
    statusPill.textContent = desc.label;
    statusPill.className = `pill${desc.tone ? ` ${desc.tone}` : ''}`;
    const pending = Number.isSafeInteger(state.pending) ? state.pending : 0;
    retryBtn.hidden = pending <= 0;
    if (pending > 0) {
      retryBtn.textContent = `대기열 재전송 (${pending})`;
    }
  }

  return {
    update,
    dispose() {
      statusPill.remove();
      retryBtn.remove();
      submitBtn.remove();
      historyBtn.remove();
      announceBtn.remove();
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
  const closeBtn = action('닫기', () => removeDialog(dialog, previous), 'button subtle');
  dialog.append(heading, listHost, closeBtn);
  document.body.append(dialog);
  dialog.showModal();

  const res = await client.listAnnouncements(cloudWorkspaceId);
  clear(listHost);
  if (!res?.ok) {
    listHost.append(el('p', 'field-warning', formatLearningError(res?.error)));
  } else if (!res.items?.length) {
    listHost.append(el('p', 'small-muted', '등록된 공지사항이 없습니다.'));
  } else {
    for (const item of res.items) {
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
  return dialog;
}

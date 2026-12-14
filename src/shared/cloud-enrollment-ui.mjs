// Phase 5C: Student start-screen online enrollment UI and workspace sync badge/button.
import { api, el, action, confirmAction, toast, formatWhen } from './dom.mjs';
import {
  createCloudEnrollmentClient,
  describeEnrollmentStatus,
  formatEnrollmentError,
  normalizeJoinCode,
  sortEnrollments
} from './cloud-enrollment-client.mjs';

function createStatusPill(text, tone = '') {
  const pill = el('span', `pill${tone ? ` ${tone}` : ''}`, text);
  return pill;
}

export function renderOnlineEnrollmentSection(host, {
  onOpenLesson,
  onOpenAccountSettings,
  initialAccount = null,
  deferInitialAccountFetch = false,
  client = createCloudEnrollmentClient(api)
} = {}) {
  let disposed = false;
  let busy = false;
  let account = initialAccount;
  let items = [];
  let cached = false;
  let updatedAt = null;

  const section = el('section', 'answer-card student-online-section');
  const header = el('div', 'start-recent-row');
  const titleWrap = el('div', '');
  titleWrap.append(
    el('h2', '', '내 강의'),
    el('p', 'small-muted', '참여한 강의를 열어 이어서 학습하거나, 선생님이 알려준 6자리 입장 코드로 새 강의에 참여합니다.')
  );
  const refreshBtn = action('새로 고침', () => { void refresh(); }, 'button subtle compact', 'refresh');
  header.append(titleWrap, refreshBtn);

  const authBox = el('div', 'empty-message start-empty');
  authBox.hidden = true;
  const authMsg = el('p', 'small-muted', '로그인하면 참여한 강의를 열고, 작성한 코드가 자동으로 저장됩니다.');
  const authBtn = action('로그인', () => onOpenAccountSettings?.(), 'button primary compact', 'user');
  authBox.append(el('strong', '', '로그인하고 온라인 강의에 참여하세요'), authMsg, authBtn);

  const joinForm = el('form', 'start-recent-row student-join-form');
  joinForm.noValidate = true;
  const codeInput = el('input', 'field-input');
  codeInput.type = 'text';
  codeInput.inputMode = 'numeric';
  codeInput.maxLength = 6;
  codeInput.placeholder = '6자리 입장 코드 (예: 123456)';
  codeInput.autocomplete = 'off';
  codeInput.setAttribute('aria-label', '6자리 입장 코드');
  const joinBtn = el('button', 'button primary compact', '강의 참여');
  joinBtn.type = 'submit';
  joinForm.append(codeInput, joinBtn);

  const feedback = el('p', 'field-warning');
  feedback.setAttribute('role', 'alert');
  feedback.hidden = true;

  const checking = el('p', 'small-muted', '계정 상태를 확인하는 중…');
  checking.setAttribute('role', 'status');

  const listWrap = el('div', 'stack-gap');
  section.append(header, checking, authBox, joinForm, feedback, listWrap);
  host.append(section);

  function setFeedback(text = '', tone = 'error') {
    if (disposed) return;
    feedback.textContent = text;
    feedback.hidden = !text;
    feedback.className = tone === 'error' ? 'field-warning' : 'small-muted';
  }

  function renderList() {
    if (disposed) return;
    const configured = account?.configured !== false;
    section.hidden = !configured;
    if (!configured) return;

    // account === null: not known yet. Show neither the sign-in card nor the join form, so a
    // signed-in student never sees "로그인이 필요합니다" while the state is being read.
    const known = account !== null;
    const signedIn = Boolean(account?.signedIn);
    checking.hidden = known;
    authBox.hidden = !known || signedIn;
    joinForm.hidden = !signedIn;
    refreshBtn.hidden = !signedIn;
    refreshBtn.disabled = busy;
    joinBtn.disabled = busy;
    codeInput.disabled = busy;

    listWrap.replaceChildren();
    if (!signedIn) return;

    const sorted = sortEnrollments(items);
    if (!sorted.length) {
      const empty = el('div', 'empty-message start-empty');
      empty.append(
        el('strong', '', '아직 참여한 강의가 없습니다'),
        el('p', 'small-muted', '선생님이 알려준 6자리 입장 코드를 위에 입력하면 강의가 여기에 표시됩니다.')
      );
      listWrap.append(empty);
      return;
    }

    if (cached) {
      const offlineNote = el('p', 'small-muted', `오프라인 캐시 목록을 표시하고 있습니다${updatedAt ? ` (${formatWhen(updatedAt)})` : ''}.`);
      listWrap.append(offlineNote);
    }

    for (const item of sorted) {
      const desc = describeEnrollmentStatus(item);
      const row = el('div', 'start-recent-row');
      const info = el('div', 'stack-gap');
      const titleLine = el('div', 'row-buttons');
      titleLine.append(
        el('strong', '', item.lessonTitle || '온라인 수업'),
        createStatusPill(desc.label, desc.tone)
      );
      if (item.hasUpdate) {
        titleLine.append(createStatusPill('새 내용 있음', 'warn'));
      }
      const metaText = item.lastOpenedAt
        ? `최근 열기 ${formatWhen(item.lastOpenedAt)}`
        : (item.approvedAt ? `참여 ${formatWhen(item.approvedAt)}` : (item.requestedAt ? `신청 ${formatWhen(item.requestedAt)}` : ''));
      info.append(titleLine);
      if (metaText) info.append(el('span', 'small-muted', metaText));

      const buttons = el('div', 'row-buttons');
      if (desc.canOpen) {
        const openLabel = item.lastOpenedAt ? '이어서 학습' : '강의 열기';
        const openBtn = action(openLabel, () => { void handleOpen(item); }, 'button primary compact', 'book');
        openBtn.disabled = busy;
        buttons.append(openBtn);
      }
      if (item.status === 'active' && item.offlineCached) {
        const syncBtn = action('최신 내용 받기', () => { void handleSync(item); }, 'button subtle compact', 'refresh');
        syncBtn.disabled = busy;
        buttons.append(syncBtn);
      }
      if (desc.canWithdraw) {
        const withdrawBtn = action('참여 취소', () => { void handleWithdraw(item); }, 'button subtle compact');
        withdrawBtn.disabled = busy;
        buttons.append(withdrawBtn);
      }

      row.append(info, buttons);
      listWrap.append(row);
    }
  }

  async function runBusy(task) {
    if (busy || disposed) return null;
    busy = true;
    renderList();
    try {
      return await task();
    } finally {
      busy = false;
      if (!disposed) renderList();
    }
  }

  async function refresh({ fetchAccount = true } = {}) {
    if (disposed) return;
    if (fetchAccount || !account) {
      try {
        account = await api.invoke('cloud:auth-state');
      } catch {
        account = { configured: false, signedIn: false };
      }
    }
    if (!account?.configured || !account?.signedIn) {
      items = [];
      cached = false;
      renderList();
      return;
    }
    const res = await client.list({});
    if (disposed) return;
    if (res?.ok) {
      items = res.items || [];
      cached = Boolean(res.cached);
      updatedAt = res.updatedAt || null;
      setFeedback('');
    } else if (res?.error) {
      setFeedback(formatEnrollmentError(res.error));
    }
    renderList();
  }

  async function handleJoin() {
    const code = normalizeJoinCode(codeInput.value);
    if (!code) {
      setFeedback('6자리 숫자 입장 코드를 입력하세요.');
      codeInput.focus?.();
      return;
    }
    await runBusy(async () => {
      setFeedback('');
      const res = await client.join(code);
      if (!res?.ok) {
        setFeedback(formatEnrollmentError(res?.error));
        return;
      }
      codeInput.value = '';
      const statusMsg = res.enrollment?.status === 'pending'
        ? '참여 신청이 완료되었습니다. 선생님의 승인을 기다리는 중입니다.'
        : '수업에 참여했습니다.';
      setFeedback(statusMsg, 'info');
      toast(statusMsg, 'success');
      const listed = await client.list({});
      if (listed?.ok) {
        items = listed.items || [];
        cached = Boolean(listed.cached);
        updatedAt = listed.updatedAt || null;
      }
    });
  }

  async function handleOpen(item) {
    await runBusy(async () => {
      setFeedback('');
      const res = await client.open(item.id);
      if (!res?.ok) {
        setFeedback(formatEnrollmentError(res?.error));
        return;
      }
      await onOpenLesson?.(res, item);
    });
  }

  async function handleSync(item) {
    await runBusy(async () => {
      setFeedback('');
      const res = await client.sync(item.id);
      if (!res?.ok) {
        setFeedback(formatEnrollmentError(res?.error));
        return;
      }
      if (res.needsUnlock) {
        toast('수업을 연 뒤 비밀번호를 입력하면 최신 변경 사항이 병합됩니다.', 'info');
        await handleOpen(item);
        return;
      }
      if (res.updated) {
        toast(`수업을 v${res.currentVersion}(으)로 동기화했습니다.`, 'success');
      } else {
        toast('이미 최신 버전입니다.', 'info');
      }
      const listed = await client.list({});
      if (listed?.ok) {
        items = listed.items || [];
        cached = Boolean(listed.cached);
        updatedAt = listed.updatedAt || null;
      }
    });
  }

  async function handleWithdraw(item) {
    const ok = await confirmAction(`「${item.lessonTitle || '온라인 수업'}」 참여를 취소할까요?`, '참여 취소', {
      detail: '참여를 취소해도 이 PC에 저장된 캐시 파일은 바로 삭제되지 않습니다.',
      warning: true
    });
    if (!ok) return;
    await runBusy(async () => {
      setFeedback('');
      const res = await client.withdraw(item.id);
      if (!res?.ok) {
        setFeedback(formatEnrollmentError(res?.error));
        return;
      }
      toast('수업 참여를 취소했습니다.', 'info');
      const listed = await client.list({});
      if (listed?.ok) {
        items = listed.items || [];
        cached = Boolean(listed.cached);
        updatedAt = listed.updatedAt || null;
      }
    });
  }

  joinForm.addEventListener('submit', event => {
    event.preventDefault?.();
    void handleJoin();
  });

  const stopCloud = client.onCloudChange(payload => {
    if (payload?.account) account = payload.account;
    void refresh({ fetchAccount: !payload?.account });
  });
  const stopEvent = client.onEvent(payload => {
    if (payload?.type === 'enrollment_status_changed' || payload?.type === 'lesson_updated') {
      void refresh({ fetchAccount: !account });
    }
  });

  if (account || !deferInitialAccountFetch) {
    void refresh({ fetchAccount: !account });
  } else {
    // Let the start screen paint first, then read the local sign-in state. Waiting only for a
    // change event left the section on "로그인이 필요합니다" after a reload while signed in.
    renderList();
    setTimeout(() => { if (!disposed && account === null) void refresh({ fetchAccount: true }); }, 0);
  }

  return {
    refresh,
    dispose() {
      disposed = true;
      stopCloud?.();
      stopEvent?.();
    }
  };
}

export function mountOnlineLessonSyncControl(container, { cloud, onSync } = {}) {
  if (!container || !cloud) return () => {};
  // A live lecture needs no badge (online is the normal state); only a stopped one is called out.
  const pill = cloud.isLive === false ? createStatusPill('게시 중지됨 · 받아 둔 내용으로 학습', 'warn') : null;
  if (pill) pill.title = '선생님이 게시를 멈췄습니다. 이 PC에 받아 둔 수업으로 계속 학습할 수 있습니다.';
  const syncBtn = action('최신 내용 받기', () => { void onSync?.(); }, 'button subtle compact', 'refresh');
  syncBtn.title = `선생님이 수정한 최신 수업 내용을 받습니다. (현재 버전 ${cloud.versionNumber || 1})`;
  container.append(...[pill, syncBtn].filter(Boolean));
  return () => {
    pill?.remove();
    syncBtn.remove();
  };
}

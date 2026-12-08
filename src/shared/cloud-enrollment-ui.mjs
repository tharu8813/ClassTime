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
    el('h2', '', '온라인 수업 참여'),
    el('p', 'small-muted', '선생님이 알려준 6자리 입장 코드로 수업에 참여하고 최신 수업을 동기화할 수 있습니다.')
  );
  const refreshBtn = action('새로 고침', () => { void refresh(); }, 'button subtle compact', 'refresh');
  header.append(titleWrap, refreshBtn);

  const authBox = el('div', 'empty-message start-empty');
  authBox.hidden = true;
  const authMsg = el('p', 'small-muted', '온라인 수업에 참여하려면 ClassTime 계정으로 로그인하세요. 기존 .classtime 수업 파일은 로그인 없이 열 수 있습니다.');
  const authBtn = action('ClassTime 계정 로그인', () => onOpenAccountSettings?.(), 'button primary compact', 'settings');
  authBox.append(el('strong', '', '로그인이 필요합니다'), authMsg, authBtn);

  const joinForm = el('form', 'start-recent-row student-join-form');
  joinForm.noValidate = true;
  const codeInput = el('input', 'field-input');
  codeInput.type = 'text';
  codeInput.inputMode = 'numeric';
  codeInput.maxLength = 6;
  codeInput.placeholder = '6자리 입장 코드 (예: 123456)';
  codeInput.autocomplete = 'off';
  codeInput.setAttribute('aria-label', '6자리 입장 코드');
  const joinBtn = el('button', 'button primary compact', '수업 참여');
  joinBtn.type = 'submit';
  joinForm.append(codeInput, joinBtn);

  const feedback = el('p', 'field-warning');
  feedback.setAttribute('role', 'alert');
  feedback.hidden = true;

  const listWrap = el('div', 'stack-gap');
  section.append(header, authBox, joinForm, feedback, listWrap);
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

    const signedIn = Boolean(account?.signedIn);
    authBox.hidden = signedIn;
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
        el('strong', '', '참여 중인 온라인 수업이 없습니다'),
        el('p', 'small-muted', '위에 6자리 입장 코드를 입력하면 수업 목록에 추가됩니다.')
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
      if (item.offlineCached) {
        titleLine.append(createStatusPill(`캐시됨${item.localVersion ? ` v${item.localVersion}` : ''}`, ''));
      }
      if (item.hasUpdate) {
        titleLine.append(createStatusPill(`업데이트 v${item.versionNumber}`, 'warn'));
      }
      const metaText = item.lastOpenedAt
        ? `최근 열기 ${formatWhen(item.lastOpenedAt)}`
        : (item.approvedAt ? `참여 ${formatWhen(item.approvedAt)}` : (item.requestedAt ? `신청 ${formatWhen(item.requestedAt)}` : ''));
      info.append(titleLine);
      if (metaText) info.append(el('span', 'small-muted', metaText));

      const buttons = el('div', 'row-buttons');
      if (desc.canOpen) {
        const openLabel = item.lastOpenedAt ? '다시 열기' : '수업 열기';
        const openBtn = action(openLabel, () => { void handleOpen(item); }, 'button primary compact', 'book');
        openBtn.disabled = busy;
        buttons.append(openBtn);
      }
      if (item.status === 'active' && item.offlineCached) {
        const syncBtn = action('동기화', () => { void handleSync(item); }, 'button subtle compact', 'refresh');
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
    renderList();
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
  const badgeText = cloud.isLive === false
    ? `오프라인 캐시 v${cloud.versionNumber || 1}`
    : `온라인 수업 v${cloud.versionNumber || 1}`;
  const pill = createStatusPill(badgeText, cloud.isLive === false ? 'warn' : 'success');
  const syncBtn = action('수업 동기화', () => { void onSync?.(); }, 'button subtle compact', 'refresh');
  container.append(pill, syncBtn);
  return () => {
    pill.remove();
    syncBtn.remove();
  };
}

// Phase 5C: Student start-screen online enrollment UI and workspace sync badge/button.
import { api, el, action, confirmAction, toast, formatWhen } from './dom.mjs';
import { languageBar } from './language-bar.mjs';
import { emptyState, loadingState, moreMenu, pill } from './online-ui.mjs';
import {
  createCloudEnrollmentClient,
  describeEnrollmentStatus,
  formatEnrollmentError,
  normalizeJoinCode,
  sortEnrollments
} from './cloud-enrollment-client.mjs';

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
  // Until the first answer arrives the list is unknown, not empty.
  let loaded = false, listError = '', openingId = null, joining = false;

  const section = el('section', 'student-online-section');
  const header = el('div', 'student-online-head');
  const heading = el('h2', '', '내 강의');
  const refreshBtn = action('새로 고침', () => { void refresh(); }, 'button subtle compact', 'refresh');
  header.append(heading, refreshBtn);

  const authBox = emptyState('로그인하고 온라인 강의에 참여하세요', '로그인하면 참여한 강의를 열고, 작성한 코드가 자동으로 저장됩니다.',
    action('로그인', () => onOpenAccountSettings?.(), 'button primary', 'user'));
  authBox.hidden = true;

  const joinCard = el('section', 'student-join-card');
  const joinText = el('div', 'student-join-text');
  joinText.append(el('h3', '', '새 강의에 참여하기'), el('p', 'small-muted', '선생님이 알려준 입장 코드 6자리를 입력하세요. 선생님이 승인하면 강의를 열 수 있습니다.'));
  const joinForm = el('form', 'student-join-form');
  joinForm.noValidate = true;
  const codeInput = el('input', 'field-input student-join-code');
  codeInput.type = 'text';
  codeInput.inputMode = 'numeric';
  codeInput.placeholder = '000000';
  codeInput.autocomplete = 'off';
  codeInput.setAttribute('aria-label', '6자리 입장 코드');
  // A pasted code often carries spaces or a dash ("482 913"): keep the digits instead of cutting the text off.
  codeInput.addEventListener('input', () => {
    const digits = String(codeInput.value || '').replace(/\D+/g, '').slice(0, 6);
    if (digits !== codeInput.value) codeInput.value = digits;
    if (feedback.dataset.for === 'join') setFeedback('');
  });
  const joinBtn = el('button', 'button primary', '강의 참여');
  joinBtn.type = 'submit';
  joinForm.append(codeInput, joinBtn);

  const feedback = el('p', 'field-warning student-online-feedback');
  feedback.setAttribute('role', 'alert');
  feedback.hidden = true;
  joinCard.append(joinText, joinForm);

  const checking = loadingState('계정 상태를 확인하는 중…', { rows: 2 });
  const listWrap = el('div', 'student-online-lists');
  section.append(header, checking, authBox, feedback, listWrap, joinCard);
  host.append(section);

  function setFeedback(text = '', tone = 'error', source = '') {
    if (disposed) return;
    feedback.textContent = text;
    feedback.hidden = !text;
    feedback.dataset.for = source;
    feedback.className = `${tone === 'error' ? 'field-warning' : 'small-muted'} student-online-feedback`;
  }

  function renderRow(item) {
    const desc = describeEnrollmentStatus(item);
    const title = item.lessonTitle || '온라인 강의';
    const row = el('div', 'online-row student-lecture-row');
    const info = el('div', 'online-row-main');
    const titleLine = el('div', 'online-row-title');
    titleLine.append(el('span', '', title));
    // Taking part is the normal state of this list; only a different state needs a badge.
    if (item.status !== 'active' || item.isLive === false) titleLine.append(pill(desc.label, desc.tone));
    if (item.hasUpdate) titleLine.append(pill('새 내용 있음', 'info'));
    info.append(titleLine);
    const meta = item.status === 'pending' ? `${item.requestedAt ? `${formatWhen(item.requestedAt)} 신청 · ` : ''}선생님이 승인하면 열 수 있습니다`
      : item.status === 'rejected' ? '선생님이 참여 신청을 거절했습니다. 선생님에게 문의하세요.'
        : item.status === 'blocked' ? '선생님이 참여를 차단했습니다.'
          : !desc.canOpen ? '이 PC에 받아 둔 내용이 없어 지금은 열 수 없습니다.'
            : item.lastOpenedAt ? `마지막 학습 ${formatWhen(item.lastOpenedAt)}`
              : item.approvedAt ? `${formatWhen(item.approvedAt)} 참여 · 아직 열지 않음` : '';
    if (meta) info.append(el('span', 'small-muted', meta));
    const languages = languageBar(item.languages);
    if (languages) info.append(languages);

    const buttons = el('div', 'online-row-actions');
    if (desc.canOpen) {
      const openBtn = action(item.lastOpenedAt ? '이어서 학습' : '강의 열기', () => { void handleOpen(item); }, 'button primary', 'book');
      openBtn.disabled = busy;
      buttons.append(openBtn);
    }
    const syncBtn = item.status === 'active' && item.offlineCached && item.isLive !== false
      ? action('최신 내용 받기', () => { void handleSync(item); }, 'button subtle compact', 'refresh') : null;
    const withdrawBtn = desc.canWithdraw
      ? action(item.status === 'pending' ? '신청 취소' : '참여 취소', () => { void handleWithdraw(item); }, item.status === 'pending' ? 'button subtle compact' : 'button subtle compact danger') : null;
    for (const button of [syncBtn, withdrawBtn]) if (button) button.disabled = busy;
    if (item.status === 'pending') { if (withdrawBtn) buttons.append(withdrawBtn); }
    else if (syncBtn || withdrawBtn) buttons.append(moreMenu(`${title} 작업 더 보기`, [syncBtn, withdrawBtn]));
    row.append(info, buttons);
    return row;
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
    header.hidden = known && !signedIn;
    authBox.hidden = !known || signedIn;
    joinCard.hidden = !signedIn;
    refreshBtn.hidden = !signedIn;
    refreshBtn.disabled = busy;
    joinBtn.disabled = busy;
    joinBtn.textContent = joining ? '참여하는 중…' : '강의 참여';
    codeInput.disabled = busy;

    listWrap.replaceChildren();
    if (!signedIn) return;
    // Opening may download the lecture: show the shape of the lesson screen instead of a frozen list.
    const opening = openingId && items.find(item => item.id === openingId);
    joinCard.hidden = Boolean(opening);
    if (opening) {
      listWrap.append(loadingState(`「${opening.lessonTitle || '온라인 강의'}」 강의를 여는 중…`, { shape: 'workspace', caption: true }));
      return;
    }

    if (cached) listWrap.append(el('p', 'online-note is-warn', `인터넷에 연결되지 않아 마지막으로 받은 목록을 보여 줍니다${updatedAt ? ` (${formatWhen(updatedAt)})` : ''}. 이 PC에 받아 둔 강의는 계속 열 수 있습니다.`));

    const sorted = sortEnrollments(items);
    if (!sorted.length) {
      if (!loaded) listWrap.append(listError
        ? emptyState('강의 목록을 불러오지 못했습니다', listError, action('다시 시도', () => refresh(), 'button compact', 'refresh'))
        : loadingState('강의를 불러오는 중…'));
      else listWrap.append(emptyState('아직 참여한 강의가 없습니다', '아래에 입장 코드를 입력하면 강의가 여기에 표시됩니다.'));
      return;
    }
    const group = (label, rows) => {
      if (!rows.length) return;
      if (label) listWrap.append(el('h3', 'student-online-group', label));
      const list = el('div', 'online-list');
      for (const item of rows) list.append(renderRow(item));
      listWrap.append(list);
    };
    group('', sorted.filter(item => item.status === 'active'));
    group('참여 신청', sorted.filter(item => item.status !== 'active'));
  }

  async function runBusy(task) {
    if (busy || disposed) return null;
    busy = true;
    renderList();
    try {
      return await task();
    } catch (error) {
      setFeedback(formatEnrollmentError(error));
      return null;
    } finally {
      busy = false;
      if (!disposed) renderList();
    }
  }

  function applyList(res) {
    items = res.items || [];
    cached = Boolean(res.cached);
    updatedAt = res.updatedAt || null;
    loaded = true;
    listError = '';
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
      cached = loaded = false;
      listError = '';
      renderList();
      return;
    }
    const res = await client.list({}).catch(error => ({ ok: false, error }));
    if (disposed) return;
    if (res?.ok) {
      applyList(res);
      if (feedback.dataset.for === 'list') setFeedback('');
    } else {
      // The list that is already on screen stays; only an empty screen turns into the error state.
      listError = formatEnrollmentError(res?.error);
      if (loaded) setFeedback(listError, 'error', 'list');
    }
    renderList();
  }

  async function handleJoin() {
    const code = normalizeJoinCode(codeInput.value);
    if (!code) {
      setFeedback('입장 코드 숫자 6자리를 모두 입력하세요.', 'error', 'join');
      codeInput.focus?.();
      return;
    }
    joining = true;
    await runBusy(async () => {
      setFeedback('');
      const res = await client.join(code).finally(() => { joining = false; });
      if (!res?.ok) {
        setFeedback(formatEnrollmentError(res?.error), 'error', 'join');
        return;
      }
      codeInput.value = '';
      const statusMsg = res.enrollment?.status === 'pending'
        ? '참여를 신청했습니다. 선생님이 승인하면 강의를 열 수 있습니다.'
        : '강의에 참여했습니다.';
      toast(statusMsg, 'success');
      const listed = await client.list({});
      if (listed?.ok) applyList(listed);
    });
  }

  async function handleOpen(item) {
    openingId = item.id;
    await runBusy(async () => {
      setFeedback('');
      const res = await client.open(item.id).finally(() => { openingId = null; });
      if (!res?.ok) {
        setFeedback(formatEnrollmentError(res?.error));
        return;
      }
      await onOpenLesson?.(res, item);
    });
  }

  async function handleSync(item) {
    // Opening is its own busy task, so it starts only after this one has ended.
    let openAfter = false;
    await runBusy(async () => {
      setFeedback('');
      const res = await client.sync(item.id);
      if (!res?.ok) {
        setFeedback(formatEnrollmentError(res?.error));
        return;
      }
      if (res.needsUnlock) {
        toast('강의를 열면서 최신 내용을 합칩니다.', 'info');
        openAfter = true;
        return;
      }
      if (res.updated) {
        toast('최신 내용을 받았습니다. 작성한 코드는 그대로입니다.', 'success');
      } else {
        toast('이미 최신 내용입니다.', 'info');
      }
      const listed = await client.list({});
      if (listed?.ok) applyList(listed);
    });
    if (openAfter) await handleOpen(item);
  }

  async function handleWithdraw(item) {
    const pending = item.status === 'pending';
    const ok = await confirmAction(`「${item.lessonTitle || '온라인 강의'}」 ${pending ? '참여 신청을' : '참여를'} 취소할까요?`, pending ? '신청 취소' : '참여 취소', {
      detail: '다시 참여하려면 입장 코드와 선생님의 승인이 필요합니다. 이 PC에 받아 둔 내용은 바로 지워지지 않습니다.',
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
      toast(pending ? '참여 신청을 취소했습니다.' : '강의 참여를 취소했습니다.', 'info');
      const listed = await client.list({});
      if (listed?.ok) applyList(listed);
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
  const badge = cloud.isLive === false ? pill('게시 중지됨 · 받아 둔 내용으로 학습', 'warn') : null;
  if (badge) badge.title = '선생님이 게시를 멈췄습니다. 이 PC에 받아 둔 내용으로 계속 학습할 수 있습니다.';
  const syncBtn = action('최신 내용 받기', () => { void onSync?.(); }, 'button subtle compact', 'refresh');
  syncBtn.title = '선생님이 수정한 최신 내용을 받습니다. 작성한 코드는 그대로 남습니다.';
  syncBtn.hidden = cloud.isLive === false;
  container.append(...[badge, syncBtn].filter(Boolean));
  return () => {
    badge?.remove();
    syncBtn.remove();
  };
}

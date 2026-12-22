import { resolveConfig } from '../assets/js/config.mjs';
import { createAuth } from '../assets/js/auth-client.mjs';
import { describeError, normalizeError } from '../assets/js/errors.mjs';
import { skeletonRows } from '../assets/js/skeleton.mjs';
import { maskEmail } from '../assets/js/validate.mjs';

const STATUS_LABELS = {
  operational: '정상 운영 중',
  degraded: '일부 기능 지연',
  outage: '장애 발생',
  maintenance: '점검 중',
  unknown: '상태 미확인',
};

const TICKET_STATUS_LABELS = {
  open: '접수됨',
  in_progress: '처리 중',
  waiting_user: '답변 대기',
  resolved: '해결됨',
  closed: '종료됨',
};

// 운영자 콘솔(web/admin)과 같은 이름을 쓴다. 서버 코드 원문(bug, investigating 등)은 화면에 내보내지 않는다.
export const TICKET_CATEGORY_LABELS = Object.freeze({
  bug: '오류 제보', question: '사용 문의', account: '계정 문의', feature: '기능 제안',
  security: '보안 제보', billing: '결제', other: '기타',
});
export const INCIDENT_STATUS_LABELS = Object.freeze({
  investigating: '원인 조사 중', identified: '원인 확인', monitoring: '복구 후 지켜보는 중', resolved: '해결됨',
});
export const SEVERITY_LABELS = Object.freeze({ minor: '경미', major: '주요', critical: '심각' });

const labelOf = (labels, value) => labels[value] || '기타';

/** 장애 한 건의 제목·상태 문구. */
export function incidentText(inc) {
  return {
    title: `[장애 · ${labelOf(SEVERITY_LABELS, inc?.severity)}] ${inc?.title ?? ''}`,
    meta: `상태: ${labelOf(INCIDENT_STATUS_LABELS, inc?.status)}`,
  };
}

// 문의 화면에서만 뜻이 다른 코드. 나머지는 계정 페이지 공통 문구(errors.mjs)를 쓴다.
const SUPPORT_MESSAGES = Object.freeze({
  not_found: '문의를 찾을 수 없습니다. 목록을 새로 고친 뒤 다시 시도하세요.',
  conflict: '문의 상태가 바뀌었습니다. 목록을 새로 고친 뒤 다시 시도하세요.',
  feature_disabled: '이 화면에서는 아직 문의를 보내거나 불러올 수 없습니다(서버 연결 전 미리보기).',
  validation_failed: '제목과 내용을 확인하세요.',
});

/** 오류 코드 → 사용자 안내. 서버가 준 message 원문은 쓰지 않는다(계정 페이지 공통 규칙). */
export function supportErrorMessage(error) {
  const { code } = normalizeError(error);
  return SUPPORT_MESSAGES[code] || describeError(error).message;
}

/**
 * 한 양식의 보내기 상태. 처리 중에는 다시 보내지 않고, 실패한 요청을 같은 내용으로 다시 보내면
 * 같은 Idempotency-Key를 써서 서버가 이미 받은 요청이 두 번 등록되지 않게 한다.
 */
export function createPendingRequest(newKey = () => crypto.randomUUID()) {
  let busy = false;
  let key = null;
  let fingerprint = null;
  return Object.freeze({
    /** @returns {string|null} 쓸 키. 이미 처리 중이면 null. */
    begin(content) {
      if (busy) return null;
      busy = true;
      if (key === null || content !== fingerprint) {
        key = newKey();
        fingerprint = content;
      }
      return key;
    },
    succeed() { busy = false; key = null; fingerprint = null; },
    fail() { busy = false; },
    get busy() { return busy; },
  });
}

let activeTicketId = null;
// 늦게 온 이전 문의의 응답이 나중에 연 문의를 덮어쓰지 않게 하는 요청 번호.
let detailSeq = 0;
// The website sign-in (auth-client.mjs). Requests go through auth.authorizedFetch, so the token never
// reaches this page's code. Signed out: the forms ask to sign in instead.
let auth = null;
let signedIn = false;

export function apiBaseUrl(raw = globalThis.CLASSTIME_ACCOUNT_CONFIG) {
  const config = resolveConfig(raw, { siteRoot: '' });
  return config.mode === 'live' ? config.apiUrl : '';
}

export function unavailableServiceStatus() {
  return { overallStatus: 'unknown', components: [], incidents: [], announcements: [] };
}

function setFeedback(text, tone = '', id = 'ticket-feedback') {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = text;
  if (tone) el.dataset.tone = tone;
  else delete el.dataset.tone;
}

const reportError = (err, id) => setFeedback(supportErrorMessage(err), 'err', id);

class SupportApiError extends Error {
  constructor(code, status) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

async function fetchJson(path, options = {}) {
  const base = apiBaseUrl();
  if (!base) throw new SupportApiError('feature_disabled', 0);
  const headers = { ...(options.headers || {}) };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const { authed, ...rest } = options;
  const init = { ...rest, headers };
  let res;
  try {
    res = authed && auth ? await auth.authorizedFetch(`${base}${path}`, init) : await fetch(`${base}${path}`, init);
  } catch {
    throw new SupportApiError('network_error', 0);
  }
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const raw = json?.error?.code;
    throw new SupportApiError(typeof raw === 'string' ? raw : res.status === 401 ? 'unauthorized' : res.status === 429 ? 'rate_limited' : 'unknown', res.status);
  }
  return json;
}

function renderServiceStatus(data) {
  const pill = document.getElementById('overall-pill');
  if (pill) {
    const known = Object.hasOwn(STATUS_LABELS, data.overallStatus) ? data.overallStatus : 'unknown';
    pill.classList.remove('skel-text');
    pill.dataset.state = known;
    pill.textContent = STATUS_LABELS[known];
  }

  const compRoot = document.getElementById('components-list');
  if (compRoot) {
    compRoot.replaceChildren();
    for (const comp of data.components || []) {
      const card = document.createElement('div');
      card.className = 'component-card';
      const name = document.createElement('strong');
      name.textContent = comp.name;
      const state = document.createElement('div');
      state.className = 'muted';
      state.textContent = STATUS_LABELS[comp.status] || STATUS_LABELS.unknown;
      card.append(name, state);
      compRoot.append(card);
    }
  }

  const incRoot = document.getElementById('incidents-list');
  if (incRoot) {
    incRoot.replaceChildren();
    for (const inc of data.incidents || []) {
      const text = incidentText(inc);
      const card = document.createElement('div');
      card.className = 'notice-card';
      const title = document.createElement('strong');
      title.textContent = text.title;
      const meta = document.createElement('p');
      meta.className = 'muted';
      meta.textContent = text.meta;
      card.append(title, meta);
      incRoot.append(card);
    }
  }

  const annRoot = document.getElementById('announcements-list');
  if (annRoot) {
    annRoot.replaceChildren();
    for (const ann of data.announcements || []) {
      const card = document.createElement('div');
      card.className = 'notice-card';
      const title = document.createElement('strong');
      title.textContent = `[공지] ${ann.title}`;
      const body = document.createElement('p');
      body.textContent = ann.body;
      card.append(title, body);
      annRoot.append(card);
    }
  }
}

async function loadServiceStatus() {
  try {
    const res = await fetchJson('/v1/service-status');
    renderServiceStatus(res.data);
  } catch {
    // A failed or unconfigured request is not evidence that the service is healthy.
    renderServiceStatus(unavailableServiceStatus());
  }
}

async function loadTicketDetail(ticketId) {
  if (!signedIn) return;
  const seq = ++detailSeq;
  const box = document.getElementById('ticket-detail');
  const subject = document.getElementById('detail-subject');
  const replyForm = document.getElementById('reply-form');
  // 다른 문의를 열면 이전 내용을 바로 치운다. 응답 전에는 답변을 보낼 수 없다(이전 문의로 가지 않게).
  const switching = activeTicketId !== ticketId;
  if (switching) {
    activeTicketId = null;
    if (box) box.hidden = false;
    if (subject) {
      subject.textContent = '문의를 불러오는 중…';
      subject.classList.add('skel-text');
    }
    const metaText = document.getElementById('detail-meta');
    if (metaText) metaText.textContent = '';
    document.getElementById('detail-messages')?.replaceChildren(...skeletonRows(2, { tag: 'div', className: 'msg-card', label: '문의 내용을 불러오는 중…' }));
    if (replyForm) replyForm.hidden = true;
  }
  let res;
  try {
    res = await fetchJson(`/v1/support/tickets/${encodeURIComponent(ticketId)}`, {
      authed: true,
    });
  } catch (err) {
    if (seq === detailSeq && switching && box) box.hidden = true;
    throw err;
  }
  if (seq !== detailSeq) return;
  const detail = res.data;
  activeTicketId = detail.ticket.id;
  if (box) box.hidden = false;
  if (replyForm) replyForm.hidden = false;
  subject?.classList.remove('skel-text');
  if (subject) subject.textContent = detail.ticket.subject;
  const meta = document.getElementById('detail-meta');
  if (meta) {
    meta.textContent = `상태: ${TICKET_STATUS_LABELS[detail.ticket.status] || '확인 중'} · 분류: ${labelOf(TICKET_CATEGORY_LABELS, detail.ticket.category)}`;
  }
  const msgRoot = document.getElementById('detail-messages');
  if (msgRoot) {
    msgRoot.replaceChildren();
    for (const msg of detail.messages || []) {
      const card = document.createElement('div');
      card.className = 'msg-card';
      const who = document.createElement('strong');
      who.textContent = msg.senderKind === 'admin' ? '운영팀' : '내 문의';
      const body = document.createElement('p');
      body.textContent = msg.body;
      card.append(who, body);
      msgRoot.append(card);
    }
  }
  box?.scrollIntoView({ block: 'nearest' });
  subject?.setAttribute('tabindex', '-1');
  subject?.focus({ preventScroll: true });
}

function setTicketsMessage(text) {
  const root = document.getElementById('tickets-list');
  if (!root) return;
  const p = document.createElement('p');
  p.className = 'muted';
  p.textContent = text;
  root.replaceChildren(p);
}

async function loadMyTickets() {
  const root = document.getElementById('tickets-list');
  if (!signedIn) {
    setTicketsMessage('로그인하면 내 문의 내역이 여기에 보입니다.');
    return;
  }
  // 받은 목록이 있으면 새로 고치는 동안 그대로 두고, 없을 때만 자리를 표시한다.
  const first = root && !root.querySelector('.support-row');
  if (first) root.replaceChildren(...skeletonRows(2, { tag: 'div', className: 'ticket-card', label: '내 문의를 불러오는 중…' }));
  let res;
  try {
    res = await fetchJson('/v1/support/tickets', {
      authed: true,
    });
  } catch (err) {
    if (first) setTicketsMessage('문의 내역을 불러오지 못했습니다. [내 문의 새로 고침]을 눌러 다시 시도하세요.');
    throw err;
  }
  if (!root) return;
  root.replaceChildren();
  const list = res.data || [];
  if (list.length === 0) {
    setTicketsMessage('접수된 문의가 없습니다.');
    return;
  }
  for (const t of list) {
    const card = document.createElement('div');
    card.className = 'ticket-card support-row';
    const left = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = t.subject;
    const sub = document.createElement('div');
    sub.className = 'muted';
    sub.textContent = `${TICKET_STATUS_LABELS[t.status] || '확인 중'} · ${labelOf(TICKET_CATEGORY_LABELS, t.category)}`;
    left.append(title, sub);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-secondary btn-sm';
    btn.textContent = '상세 보기';
    btn.setAttribute('aria-label', `${t.subject} 상세 보기`);
    btn.addEventListener('click', () => {
      loadTicketDetail(t.id).catch(reportError);
    });
    card.append(left, btn);
    root.append(card);
  }
}

/** 로그인하지 않았으면 문의 양식을 잠그고 이유를 보여 준다(보내기를 눌러야 알게 하지 않는다). */
function setFormEnabled(enabled) {
  const form = document.getElementById('ticket-form');
  if (form) for (const control of form.elements) control.disabled = !enabled;
  const hint = document.getElementById('ticket-signin-hint');
  if (hint) hint.hidden = enabled;
}

async function connectAccount() {
  const note = document.getElementById('support-account');
  const login = document.getElementById('support-login');
  const reload = document.getElementById('btn-load-tickets');
  const config = resolveConfig(globalThis.CLASSTIME_ACCOUNT_CONFIG, { siteRoot: new URL('../', import.meta.url).href });
  const created = await createAuth(config);
  auth = created.ok ? created.auth : null;
  const slot = document.querySelector('[data-site-account]');
  if (slot && auth) import('../assets/js/site-account.mjs').then((m) => m.mountSiteAccount(slot, { auth, config })).catch(() => {});
  const info = auth ? await auth.getSessionInfo() : { signedIn: false, email: '' };
  signedIn = info.signedIn;
  note?.classList.remove('skel-text');
  if (note) note.textContent = signedIn
    ? `${maskEmail(info.email)} 계정으로 문의를 등록하고 답변을 확인합니다.`
    : '문의를 등록하고 답변을 보려면 ClassTime 계정으로 로그인하세요.';
  if (login) login.hidden = signedIn;
  if (reload) reload.hidden = !signedIn;
  setFormEnabled(signedIn);
  if (signedIn) await loadMyTickets().catch(reportError);
  else setTicketsMessage('로그인하면 내 문의 내역이 여기에 보입니다.');
}

function setBusyButton(button, busy, busyLabel) {
  if (!button) return;
  if (busy) {
    button.dataset.label ??= button.textContent;
    button.textContent = busyLabel;
    button.setAttribute('aria-busy', 'true');
  } else {
    if (button.dataset.label) button.textContent = button.dataset.label;
    button.removeAttribute('aria-busy');
  }
  button.disabled = busy;
}

function init() {
  loadServiceStatus();
  setFormEnabled(false);
  connectAccount().catch(() => {
    const text = '로그인 상태를 확인하지 못했습니다. 페이지를 새로 고치세요.';
    setFeedback(text, 'err');
    const note = document.getElementById('support-account');
    if (note) {
      note.classList.remove('skel-text');
      note.textContent = text;
    }
    setTicketsMessage(text);
  });

  const btnLoad = document.getElementById('btn-load-tickets');
  if (btnLoad) {
    btnLoad.addEventListener('click', () => {
      loadMyTickets().catch(reportError);
    });
  }

  const ticketRequest = createPendingRequest();
  const form = document.getElementById('ticket-form');
  if (form) {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!signedIn) {
        setFeedback('문의를 등록하려면 먼저 로그인하세요.', 'err');
        return;
      }
      const category = document.getElementById('ticket-category')?.value || 'question';
      const subject = document.getElementById('ticket-subject')?.value.trim() || '';
      const body = document.getElementById('ticket-body')?.value.trim() || '';
      if (!subject || !body) {
        setFeedback('제목과 내용을 입력하세요.', 'err');
        document.getElementById(subject ? 'ticket-body' : 'ticket-subject')?.focus();
        return;
      }
      const key = ticketRequest.begin(JSON.stringify([category, subject, body]));
      if (!key) return;
      const submit = form.querySelector('button[type="submit"]');
      setBusyButton(submit, true, '등록하는 중…');
      setFeedback('');
      try {
        await fetchJson('/v1/support/tickets', {
          method: 'POST',
          authed: true,
          headers: { 'Idempotency-Key': key },
          body: JSON.stringify({ category, subject, body }),
        });
        ticketRequest.succeed();
        form.reset();
        setFeedback('문의가 접수되었습니다. 답변은 아래 내 문의 내역에서 확인하세요.', 'ok');
        await loadMyTickets().catch(reportError);
      } catch (err) {
        ticketRequest.fail();
        reportError(err);
      } finally {
        setBusyButton(submit, false);
      }
    });
  }

  const replyRequest = createPendingRequest();
  const replyForm = document.getElementById('reply-form');
  if (replyForm) {
    replyForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!activeTicketId || !signedIn) return;
      const ticketId = activeTicketId;
      const body = document.getElementById('reply-body')?.value.trim() || '';
      if (!body) return;
      const key = replyRequest.begin(JSON.stringify([ticketId, body]));
      if (!key) return;
      const submit = replyForm.querySelector('button[type="submit"]');
      setBusyButton(submit, true, '보내는 중…');
      setFeedback('', '', 'reply-feedback');
      try {
        await fetchJson(`/v1/support/tickets/${encodeURIComponent(ticketId)}/messages`, {
          method: 'POST',
          authed: true,
          headers: { 'Idempotency-Key': key },
          body: JSON.stringify({ body }),
        });
        replyRequest.succeed();
        replyForm.reset();
        await loadTicketDetail(ticketId);
      } catch (err) {
        replyRequest.fail();
        reportError(err, 'reply-feedback');
      } finally {
        setBusyButton(submit, false);
      }
    });
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', init);
}

export { STATUS_LABELS, TICKET_STATUS_LABELS };

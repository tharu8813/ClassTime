import { resolveConfig } from '../assets/js/config.mjs';
import { createAuth } from '../assets/js/auth-client.mjs';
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

let activeTicketId = null;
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

function isSignedIn() {
  return signedIn;
}

function setFeedback(text) {
  const el = document.getElementById('ticket-feedback');
  if (el) el.textContent = text;
}

async function fetchJson(path, options = {}) {
  const base = apiBaseUrl();
  if (!base) {
    throw new Error('API 엔드포인트가 설정되지 않았습니다(로컬 미리보기 모드).');
  }
  const headers = { ...(options.headers || {}) };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const { authed, ...rest } = options;
  const init = { ...rest, headers };
  const res = authed && auth ? await auth.authorizedFetch(`${base}${path}`, init) : await fetch(`${base}${path}`, init);
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = json?.error?.message || `요청 실패 (${res.status})`;
    throw new Error(msg);
  }
  return json;
}

function renderServiceStatus(data) {
  const pill = document.getElementById('overall-pill');
  if (pill) {
    pill.dataset.state = data.overallStatus;
    pill.textContent = STATUS_LABELS[data.overallStatus] || data.overallStatus;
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
      state.textContent = STATUS_LABELS[comp.status] || comp.status;
      card.append(name, state);
      compRoot.append(card);
    }
  }

  const incRoot = document.getElementById('incidents-list');
  if (incRoot) {
    incRoot.replaceChildren();
    for (const inc of data.incidents || []) {
      const card = document.createElement('div');
      card.className = 'notice-card';
      const title = document.createElement('strong');
      title.textContent = `[장애 · ${inc.severity}] ${inc.title}`;
      const meta = document.createElement('p');
      meta.className = 'muted';
      meta.textContent = `상태: ${inc.status}`;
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
  const ready = isSignedIn();
  if (!ready) return;
  const res = await fetchJson(`/v1/support/tickets/${ticketId}`, {
    authed: true,
  });
  const detail = res.data;
  activeTicketId = detail.ticket.id;
  const box = document.getElementById('ticket-detail');
  if (box) box.hidden = false;
  const subject = document.getElementById('detail-subject');
  if (subject) subject.textContent = detail.ticket.subject;
  const meta = document.getElementById('detail-meta');
  if (meta) {
    meta.textContent = `상태: ${TICKET_STATUS_LABELS[detail.ticket.status] || detail.ticket.status} · 분류: ${detail.ticket.category}`;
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
}

async function loadMyTickets() {
  const ready = isSignedIn();
  const root = document.getElementById('tickets-list');
  if (!ready) {
    setFeedback('액세스 토큰을 입력하세요.');
    return;
  }
  const res = await fetchJson('/v1/support/tickets', {
    authed: true,
  });
  if (!root) return;
  root.replaceChildren();
  const list = res.data || [];
  if (list.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = '접수된 문의가 없습니다.';
    root.append(empty);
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
    sub.textContent = `${TICKET_STATUS_LABELS[t.status] || t.status} · ${t.category}`;
    left.append(title, sub);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn secondary';
    btn.textContent = '상세 보기';
    btn.addEventListener('click', () => {
      loadTicketDetail(t.id).catch((err) => setFeedback(err.message));
    });
    card.append(left, btn);
    root.append(card);
  }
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
  if (note) note.textContent = signedIn
    ? `${maskEmail(info.email)} 계정으로 문의를 등록하고 답변을 확인합니다.`
    : '문의를 등록하고 답변을 보려면 ClassTime 계정으로 로그인하세요.';
  if (login) login.hidden = signedIn;
  if (reload) reload.hidden = !signedIn;
  if (signedIn) await loadMyTickets().catch((err) => setFeedback(err.message));
}

function init() {
  loadServiceStatus();
  connectAccount().catch(() => setFeedback('로그인 상태를 확인하지 못했습니다.'));

  const btnLoad = document.getElementById('btn-load-tickets');
  if (btnLoad) {
    btnLoad.addEventListener('click', () => {
      loadMyTickets().catch((err) => setFeedback(err.message));
    });
  }

  const form = document.getElementById('ticket-form');
  if (form) {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const ready = isSignedIn();
      if (!ready) {
        setFeedback('문의를 등록하려면 먼저 로그인하세요.');
        return;
      }
      const category = document.getElementById('ticket-category')?.value || 'question';
      const subject = document.getElementById('ticket-subject')?.value.trim() || '';
      const body = document.getElementById('ticket-body')?.value.trim() || '';
      try {
        await fetchJson('/v1/support/tickets', {
          method: 'POST',
          authed: true,
          headers: {
            'Idempotency-Key': crypto.randomUUID(),
          },
          body: JSON.stringify({ category, subject, body }),
        });
        form.reset();
        setFeedback('문의가 접수되었습니다.');
        await loadMyTickets();
      } catch (err) {
        setFeedback(err.message);
      }
    });
  }

  const replyForm = document.getElementById('reply-form');
  if (replyForm) {
    replyForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!activeTicketId) return;
      const ready = isSignedIn();
      const body = document.getElementById('reply-body')?.value.trim() || '';
      if (!ready || !body) return;
      try {
        await fetchJson(`/v1/support/tickets/${activeTicketId}/messages`, {
          method: 'POST',
          authed: true,
          headers: {
            'Idempotency-Key': crypto.randomUUID(),
          },
          body: JSON.stringify({ body }),
        });
        replyForm.reset();
        await loadTicketDetail(activeTicketId);
      } catch (err) {
        setFeedback(err.message);
      }
    });
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', init);
}

export { STATUS_LABELS, TICKET_STATUS_LABELS };

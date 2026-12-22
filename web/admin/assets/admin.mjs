import { AUTH_MESSAGES, createAdminAuth } from './admin-auth.mjs';

// ClassTime 운영자 콘솔. 화면 상태(잠금·확인)는 서버 검사를 따라 하는 보조일 뿐 권한 경계가 아니다.
// 로그인 세션(액세스 토큰)은 admin-auth.mjs의 메모리에만 있고 어떤 저장소·로그에도 쓰지 않는다.

const LABELS = {
  componentStatus: { unknown: '확인 전', operational: '정상', degraded: '지연', outage: '중단', maintenance: '점검' },
  incidentStatus: { investigating: '조사 중', identified: '원인 확인', monitoring: '지켜보는 중', resolved: '해결' },
  severity: { minor: '경미', major: '주요', critical: '심각' },
  announcementKind: { general: '일반', release: '업데이트', maintenance: '점검', security: '보안' },
  announcementAudience: { all: '전체', student: '학생', teacher: '교사', institution: '기관' },
  announcementStatus: { draft: '초안', published: '게시 중', withdrawn: '철회' },
  ticketStatus: { open: '새 문의', in_progress: '처리 중', waiting_user: '답변 대기', resolved: '해결됨', closed: '종료' },
  ticketCategory: { question: '질문', bug: '오류', feature: '기능 제안', billing: '결제', account: '계정', security: '보안', other: '기타' },
  sender: { requester: '사용자', admin: '운영자', ai: 'AI', system: '시스템' },
  visibility: { customer: '공개 답변', internal: '내부 메모' },
  privacyKind: { access: '열람', correction: '정정', deletion: '삭제(탈퇴)', restriction: '처리 제한', withdrawal: '동의 철회' },
  privacyStatus: { received: '접수', verified: '본인 확인', processing: '처리 중', completed: '완료', denied: '거절', withdrawn: '취소' },
  budgetStatus: { no_data: '수집 전', normal: '정상', warning: '경고', exceeded: '초과' },
  alertSeverity: { info: '정보', warning: '경고', critical: '심각' },
  auditResult: { success: '성공', denied: '거부', failure: '실패' },
  errorSource: { automation_run: '자동 작업', email_delivery: '메일 발송', audit_log: '감사' },
  role: { admin: '운영자', teacher: '교사', student: '학생', none: '역할 없음' },
};

const TONES = {
  componentStatus: { operational: 'ok', degraded: 'warn', maintenance: 'info', outage: 'err' },
  incidentStatus: { resolved: 'ok', monitoring: 'info', identified: 'warn', investigating: 'err' },
  severity: { minor: 'warn', major: 'err', critical: 'err' },
  announcementStatus: { published: 'ok', draft: 'info' },
  ticketStatus: { open: 'err', in_progress: 'warn', waiting_user: 'info', resolved: 'ok' },
  privacyStatus: { received: 'err', verified: 'warn', processing: 'warn', completed: 'ok' },
  budgetStatus: { normal: 'ok', warning: 'warn', exceeded: 'err' },
  alertSeverity: { info: 'info', warning: 'warn', critical: 'err' },
  auditResult: { success: 'ok', denied: 'warn', failure: 'err' },
};

const FLAG_NAMES = {
  maintenance_mode: '점검 모드',
  ai_support: 'AI 도움',
  email_dispatch: '메일 발송',
  automatic_storage_cleanup: '저장소 자동 정리',
  payment_checkout: '결제',
  free_launch_mode: '무료 출시 모드',
};

// 켜거나 끄기 전에 한 번 더 묻는 플래그
const CONFIRM_FLAGS = new Set(['maintenance_mode', 'email_dispatch', 'automatic_storage_cleanup']);

// 다음 단계로만 진행하는 개인정보 요청 처리. 완료·거절은 실제 처리 절차를 마친 뒤 별도로 기록한다.
const PRIVACY_NEXT = {
  received: { status: 'verified', label: '본인 확인 완료' },
  verified: { status: 'processing', label: '처리 시작' },
};

const state = {
  users: { role: '', status: 'active', q: '', cursor: null, items: [] },
  activeTicketId: null,
  auditCursor: null,
  connected: false,
};

function label(group, value) {
  return LABELS[group]?.[value] ?? String(value ?? '-');
}

function tone(group, value) {
  return TONES[group]?.[value] ?? '';
}

function apiBaseUrl() {
  const cfg = globalThis.CLASSTIME_ADMIN_CONFIG || {};
  return typeof cfg.apiBaseUrl === 'string' ? cfg.apiBaseUrl.replace(/\/+$/, '') : '';
}

function environmentLabel(base) {
  if (!base) return 'API 미설정';
  try {
    const host = new URL(base).host;
    return /(^|[-.])dev([-.]|$)/.test(host) ? `개발 환경 · ${host}` : host;
  } catch {
    return 'API 주소 오류';
  }
}

let auth = null;
let expiryTimer = null;
let pendingReply = { fingerprint: '', key: '' };
// 문의별로 쓰다 만 답변. 다른 문의를 열어도 섞이지 않고, 돌아오면 이어서 쓴다. 메모리에만 두고 로그아웃 때 지운다.
const replyDrafts = new Map();
// 늦게 온 이전 응답이 나중에 고른 목록·문의를 덮어쓰지 않게 하는 요청 번호.
const requestSeq = { users: 0, tickets: 0, ticket: 0 };
// 목록 API가 한 번에 주는 최대 개수(다음 쪽이 없는 목록).
const LIST_LIMIT = 200;
const TICKET_EMPTY = '왼쪽에서 문의를 여세요.';

class AdminApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

// 로그아웃했거나 다시 로그인한 뒤에 도착한 이전 세션의 응답. 화면에 그리지도, 알리지도 않는다.
class StaleSessionError extends Error {}

const SESSION_EXPIRED = '세션이 만료되었습니다. 다시 로그인하세요.';
const NOT_OPERATOR = '운영자 권한이 없는 계정입니다. 이 콘솔은 ClassTime 운영자만 쓸 수 있습니다.';

// 비밀번호 재설정은 계정 페이지의 기존 흐름을 쓴다(https 주소만).
function passwordResetUrl(cfg) {
  try {
    const u = new URL(String(cfg?.passwordResetUrl || ''));
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : '';
  } catch {
    return '';
  }
}

function getToken() {
  return auth?.getToken() || '';
}

let statusTimer = null;
// 성공 알림은 잠시 뒤 사라지고, 오류는 다음 알림까지 남는다.
function setStatus(text, kind = '') {
  const el = document.getElementById('ops-status-msg');
  if (!el) return;
  clearTimeout(statusTimer);
  if (kind === 'ok') statusTimer = setTimeout(() => { el.textContent = ''; }, 5000);
  el.textContent = text;
  if (kind) el.dataset.tone = kind;
  else delete el.dataset.tone;
}

function setConnection(stateName, text) {
  const el = document.getElementById('ops-conn');
  if (!el) return;
  el.dataset.state = stateName;
  el.textContent = text;
}

// 운영 정책상 잠금. 서버도 같은 규칙으로 거부한다.
function featureFlagAction(flag) {
  if (flag.code === 'payment_checkout' || flag.code === 'free_launch_mode') {
    return { disabled: true, label: '잠금 (운영 정책)' };
  }
  if (['email_dispatch', 'automatic_storage_cleanup'].includes(flag.code) && !flag.enabled) {
    return { disabled: true, label: '잠금 (별도 승인 필요)' };
  }
  return { disabled: false, label: flag.enabled ? '끄기' : '켜기' };
}

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)} GB`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} MB`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)} KB`;
  return `${n} B`;
}

function formatDateTime(value) {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

function shortId(id) {
  return typeof id === 'string' && id.length > 8 ? `${id.slice(0, 8)}…` : String(id ?? '-');
}

async function adminFetch(path, options = {}) {
  const base = apiBaseUrl();
  if (!base) throw new Error('API 주소가 설정되지 않았습니다. 배포 설정(config.js)을 확인하세요.');
  const token = getToken();
  if (!token) {
    // 로그아웃과 거의 동시에 누른 버튼은 '세션 만료'로 알리지 않는다.
    if (!state.connected) throw new StaleSessionError('로그아웃한 뒤의 요청입니다.');
    endSession({ message: SESSION_EXPIRED });
    throw new AdminApiError(SESSION_EXPIRED, 401);
  }
  const headers = {
    Authorization: `Bearer ${token}`,
    ...(options.headers || {}),
  };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(`${base}${path}`, { ...options, headers, cache: 'no-store', credentials: 'omit' });
  } catch {
    throw new Error('서버에 연결하지 못했습니다. 네트워크와 API 주소를 확인하세요.');
  }
  const json = await res.json().catch(() => null);
  if (getToken() !== token) {
    if (!auth?.session() && state.connected) endSession({ message: SESSION_EXPIRED });
    throw new StaleSessionError('이전 세션의 응답입니다.');
  }
  if (!res.ok) {
    if (res.status === 401) {
      endSession({ message: SESSION_EXPIRED });
      throw new AdminApiError(SESSION_EXPIRED, 401);
    }
    if (res.status === 403) throw new AdminApiError(NOT_OPERATOR, 403);
    throw new AdminApiError(json?.error?.message || `요청 실패 (${res.status})`, res.status);
  }
  return json;
}

// 버튼을 잠근 채 요청하고, 성공하면 onDone을 부른다. 같은 버튼의 중복 요청을 막는다.
// success가 함수면 결과를 받아 { text, kind }를 돌려준다(일부만 불러온 경우 등). onError는 화면 되돌리기용.
function runAction(button, task, { confirmText, onDone, success, onError } = {}) {
  if (confirmText && !globalThis.confirm(confirmText)) {
    onError?.();
    return;
  }
  if (button) button.disabled = true;
  Promise.resolve()
    .then(task)
    .then(async (result) => {
      const done = typeof success === 'function' ? success(result) : success ? { text: success, kind: 'ok' } : null;
      if (done?.text) setStatus(done.text, done.kind);
      if (onDone) await onDone(result);
    })
    .catch((err) => {
      if (err instanceof StaleSessionError) return;
      onError?.(err);
      setStatus(err.message, 'error');
    })
    .finally(() => {
      if (button && button.isConnected) button.disabled = false;
    });
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function pill(text, toneName) {
  const node = el('span', 'ops-pill', text);
  if (toneName) node.dataset.tone = toneName;
  return node;
}

function button(text, onClick, variant = '') {
  const node = el('button', variant ? `ops-btn ${variant}` : 'ops-btn', text);
  node.type = 'button';
  node.addEventListener('click', () => onClick(node));
  return node;
}

function makeItem({ title, pills = [], sub, body, actions = [] }) {
  const card = el('div', 'ops-card-sub ops-item');
  const main = el('div', 'ops-item-main');
  const head = el('div', 'ops-item-title');
  head.append(el('span', '', title), ...pills);
  main.append(head);
  if (sub) main.append(el('div', 'ops-muted', sub));
  if (body) main.append(el('p', 'ops-body', body));
  card.append(main);
  if (actions.length) {
    const right = el('div', 'ops-item-actions');
    right.append(...actions);
    card.append(right);
  }
  return card;
}

function fill(rootId, nodes, emptyText) {
  const root = document.getElementById(rootId);
  if (!root) return;
  root.replaceChildren(...nodes);
  if (nodes.length === 0) root.append(el('p', 'ops-empty', emptyText));
  if (nodes.length >= LIST_LIMIT) root.append(el('p', 'ops-note', `최근 ${LIST_LIMIT}건만 표시합니다. 더 오래된 항목은 이 목록에 나오지 않습니다.`));
}

function setCount(id, value) {
  const node = document.getElementById(id);
  if (!node) return;
  node.textContent = String(value);
  node.hidden = !(value > 0);
}

function renderOverview(data) {
  const q = data.queues || {};
  const metrics = [
    ['가입 사용자', `${data.metrics.registeredUsers}명`],
    ['최근 30일 활성', `${data.metrics.recentActiveUsers}명`],
    ['게시 수업', `${data.metrics.publishedWorkspaces}개`],
    ['R2 사용량', formatBytes(data.metrics.totalStorageBytes)],
    ['답변할 문의', `${q.supportPending ?? 0}건`, q.supportPending > 0 ? 'warn' : ''],
    ['활성 장애', `${q.activeIncidents ?? 0}건`, q.activeIncidents > 0 ? 'err' : ''],
    ['메일 대기', `${q.emailPending ?? 0}건`, q.emailStaleSends > 0 ? 'warn' : ''],
    ['멈춘 작업', `${q.staleJobs ?? 0}건`, q.staleJobs > 0 ? 'warn' : ''],
  ];
  fill(
    'overview-metrics',
    metrics.map(([k, v, t]) => {
      const box = el('div', 'ops-metric');
      if (t) box.dataset.tone = t;
      box.append(el('span', 'ops-muted', k), el('strong', '', v));
      return box;
    }),
    '',
  );

  fill(
    'overview-alerts',
    (data.abuseIndicators || []).map((ind) =>
      makeItem({
        title: ind.message,
        pills: [pill(label('alertSeverity', ind.severity), tone('alertSeverity', ind.severity))],
        sub: `${ind.code} · ${ind.count}건`,
      }),
    ),
    '감지된 경보가 없습니다.',
  );

  fill(
    'overview-budgets',
    (data.budgets || []).map((b) =>
      makeItem({
        title: `${b.componentCode} · ${b.metric}`,
        pills: [pill(label('budgetStatus', b.budgetStatus), tone('budgetStatus', b.budgetStatus))],
        sub: `${b.observedAmount ?? '-'} / ${b.limitAmount} ${b.unit} · 수집 ${formatDateTime(b.collectedAt)}`,
      }),
    ),
    '등록된 한도가 없습니다.',
  );

  setCount('count-incidents', q.activeIncidents ?? 0);
  setCount('count-support', q.supportPending ?? 0);
  const synced = document.getElementById('overview-synced');
  if (synced) synced.textContent = `마지막 동기화 ${formatDateTime(new Date().toISOString())}`;
}

function renderFlags(flags) {
  fill(
    'flags-list',
    flags.map((flag) => {
      const action = featureFlagAction(flag);
      const actions = [];
      const btn = button(action.label, (node) =>
        runAction(
          node,
          () =>
            adminFetch(`/v1/admin/feature-flags/${encodeURIComponent(flag.code)}`, {
              method: 'PATCH',
              body: JSON.stringify({ enabled: !flag.enabled }),
            }),
          {
            confirmText: CONFIRM_FLAGS.has(flag.code)
              ? `${FLAG_NAMES[flag.code] || flag.code}을(를) ${flag.enabled ? '끕니다' : '켭니다'}. 계속할까요?`
              : undefined,
            success: `${FLAG_NAMES[flag.code] || flag.code} ${flag.enabled ? '끔' : '켬'}`,
            onDone: loadAllPanels,
          },
        ),
      );
      btn.disabled = action.disabled;
      actions.push(btn);
      return makeItem({
        title: FLAG_NAMES[flag.code] || flag.code,
        pills: [pill(flag.enabled ? '켜짐' : '꺼짐', flag.enabled ? 'ok' : '')],
        sub: `${flag.code} · ${flag.description}`,
        actions,
      });
    }),
    '플래그가 없습니다.',
  );
}

function renderComponents(components) {
  fill(
    'components-admin-list',
    components.map((comp) => {
      const select = el('select');
      select.setAttribute('aria-label', `${comp.name} 상태`);
      const choices = ['operational', 'degraded', 'maintenance', 'outage'];
      if (!choices.includes(comp.status)) {
        // 아직 정하지 않은 상태가 첫 항목(정상)으로 보이지 않게 하고, 정상도 고를 수 있게 한다.
        const current = el('option', '', label('componentStatus', comp.status));
        current.value = comp.status;
        current.disabled = true;
        current.selected = true;
        select.append(current);
      }
      for (const value of choices) {
        const opt = el('option', '', label('componentStatus', value));
        opt.value = value;
        opt.selected = value === comp.status;
        select.append(opt);
      }
      select.addEventListener('change', () =>
        runAction(
          select,
          () =>
            adminFetch(`/v1/admin/components/${encodeURIComponent(comp.code)}`, {
              method: 'PATCH',
              body: JSON.stringify({ status: select.value }),
            }),
          {
            success: `${comp.name}: ${label('componentStatus', select.value)}`,
            onDone: loadAllPanels,
            // 저장하지 못했으면 선택 상자를 서버 값으로 되돌린다(바뀐 것처럼 보이지 않게).
            onError: () => { select.value = comp.status; },
          },
        ),
      );
      const field = el('div', 'ops-field');
      field.append(select);
      return makeItem({
        title: comp.name,
        pills: [pill(label('componentStatus', comp.status), tone('componentStatus', comp.status))],
        sub: `${comp.code} · 확인 ${formatDateTime(comp.observedAt)}`,
        actions: [field],
      });
    }),
    '구성 요소가 없습니다.',
  );
}

function renderIncidents(incidents) {
  const nextStatus = { investigating: 'identified', identified: 'monitoring', monitoring: 'resolved' };
  fill(
    'incidents-admin-list',
    incidents.map((inc) => {
      const actions = [];
      const next = nextStatus[inc.status];
      if (next) {
        actions.push(
          button(next === 'resolved' ? '해결 완료' : `${label('incidentStatus', next)} 단계로`, (node) =>
            runAction(
              node,
              () =>
                adminFetch(`/v1/admin/incidents/${inc.id}`, {
                  method: 'PATCH',
                  body: JSON.stringify({ status: next }),
                }),
              {
                confirmText: next === 'resolved' ? `"${inc.title}" 장애를 해결 처리할까요?` : undefined,
                success: `장애 상태: ${label('incidentStatus', next)}`,
                onDone: loadAllPanels,
              },
            ),
          ),
        );
      }
      return makeItem({
        title: inc.title,
        pills: [
          pill(label('severity', inc.severity), tone('severity', inc.severity)),
          pill(label('incidentStatus', inc.status), tone('incidentStatus', inc.status)),
        ],
        sub: `${inc.componentCode} · 시작 ${formatDateTime(inc.openedAt)}${inc.resolvedAt ? ` · 해결 ${formatDateTime(inc.resolvedAt)}` : ''}${inc.publicVisible ? '' : ' · 비공개'}`,
        actions,
      });
    }),
    '등록된 장애가 없습니다.',
  );
}

function renderAnnouncements(announcements) {
  fill(
    'announcements-admin-list',
    announcements.map((ann) => {
      const actions = [];
      if (ann.status !== 'withdrawn') {
        actions.push(
          button(
            '철회',
            (node) =>
              runAction(
                node,
                () =>
                  adminFetch(`/v1/admin/announcements/${ann.id}`, {
                    method: 'PATCH',
                    body: JSON.stringify({ status: 'withdrawn' }),
                  }),
                { confirmText: `"${ann.title}" 공지를 철회할까요?`, success: '공지를 철회했습니다.', onDone: loadAllPanels },
              ),
            'danger',
          ),
        );
      }
      return makeItem({
        title: ann.title,
        pills: [
          pill(label('announcementKind', ann.kind), ann.kind === 'security' ? 'err' : 'info'),
          pill(label('announcementStatus', ann.status), tone('announcementStatus', ann.status)),
        ],
        sub: `대상 ${label('announcementAudience', ann.audience)} · ${formatDateTime(ann.startsAt)}부터`,
        actions,
      });
    }),
    '게시한 공지가 없습니다.',
  );
}

function renderTickets(tickets) {
  fill(
    'support-admin-list',
    tickets.map((t) => {
      const item = makeItem({
        title: t.subject,
        pills: [pill(label('ticketStatus', t.status), tone('ticketStatus', t.status))],
        sub: `${label('ticketCategory', t.category)} · 메시지 ${t.customerMessageCount}건 · ${formatDateTime(t.createdAt)}${t.assignedAdminId ? ' · 배정됨' : ''}`,
        actions: [button('열기', (node) => runAction(node, () => loadAdminTicket(t.id)))],
      });
      item.dataset.ticketId = t.id;
      if (t.id === state.activeTicketId) item.classList.add('is-selected');
      return item;
    }),
    '해당하는 문의가 없습니다.',
  );
}

function renderPrivacy(requests) {
  fill(
    'privacy-requests-list',
    requests.map((req) => {
      const next = PRIVACY_NEXT[req.status];
      const actions = next
        ? [
            button(next.label, (node) =>
              runAction(
                node,
                () =>
                  adminFetch(`/v1/admin/privacy-requests/${req.id}`, {
                    method: 'PATCH',
                    body: JSON.stringify({ status: next.status }),
                  }),
                {
                  confirmText: `${label('privacyKind', req.kind)} 요청을 "${label('privacyStatus', next.status)}" 상태로 바꿉니다. 계속할까요?`,
                  success: `요청 상태: ${label('privacyStatus', next.status)}`,
                  onDone: loadAllPanels,
                },
              ),
            ),
          ]
        : [];
      return makeItem({
        title: `${label('privacyKind', req.kind)} 요청`,
        pills: [pill(label('privacyStatus', req.status), tone('privacyStatus', req.status))],
        sub: `사용자 ${shortId(req.subjectUserId)} · 접수 ${formatDateTime(req.createdAt)}`,
        body: req.status === 'processing' ? '실제 처리를 마친 뒤 완료·거절은 운영 절차에 따라 기록합니다. 이 콘솔에서는 바꿀 수 없습니다.' : '',
        actions,
      });
    }),
    '처리할 요청이 없습니다.',
  );
  setCount('count-privacy', requests.filter((r) => r.status === 'received').length);
}

function renderErrors(errors) {
  fill(
    'errors-admin-list',
    errors.map((err) =>
      makeItem({
        title: err.summary,
        pills: [pill(label('errorSource', err.source), 'err')],
        sub: `${err.code} · ${formatDateTime(err.occurredAt)}`,
      }),
    ),
    '최근 오류가 없습니다.',
  );
}

function auditItem(log) {
  return makeItem({
    title: log.action,
    pills: [pill(label('auditResult', log.result), tone('auditResult', log.result))],
    sub: `${log.actorKind} · ${log.targetType} · ${formatDateTime(log.createdAt)}`,
  });
}

function renderAudit(page, append = false) {
  const rows = (page.data || []).map(auditItem);
  if (append) document.getElementById('audit-admin-list')?.append(...rows);
  else fill('audit-admin-list', rows, '감사 기록이 없습니다.');
  state.auditCursor = page.page?.nextCursor ?? null;
  const more = document.getElementById('btn-audit-more');
  if (more) more.hidden = !state.auditCursor;
}

/* ---------- 불러오는 중 표시 ---------- */
// 로그인 직후 목록이 올 때까지 채워 두는 자리: 요소 id → 줄 수.
const PANEL_SKELETONS = {
  'overview-metrics': 6, 'overview-alerts': 1, 'overview-budgets': 4, 'flags-list': 4, 'components-admin-list': 5,
  'incidents-admin-list': 2, 'announcements-admin-list': 2, 'support-admin-list': 4, 'privacy-requests-list': 3,
  'errors-admin-list': 4, 'audit-admin-list': 6,
};
const LOAD_FAILED = '불러오지 못했습니다. [새로 고침]으로 다시 시도하세요.';

function skeletonBars(withLabel) {
  const main = el('span', 'ops-item-main');
  if (withLabel) main.append(el('span', 'ops-sr', '불러오는 중…'));
  for (let i = 0; i < 2; i += 1) {
    const bar = el('span', 'ops-skel');
    bar.setAttribute('aria-hidden', 'true');
    main.append(bar);
  }
  return main;
}

function skeletonItems(count) {
  return Array.from({ length: count }, (_, i) => {
    const item = el('div', 'ops-item ops-skel-row');
    item.dataset.skeleton = '';
    item.append(skeletonBars(i === 0));
    return item;
  });
}

function showUsersSkeleton() {
  document.getElementById('users-admin-list')?.replaceChildren(...Array.from({ length: 6 }, (_, i) => {
    const row = el('tr');
    row.dataset.skeleton = '';
    const cell = el('td');
    cell.colSpan = 6;
    cell.append(skeletonBars(i === 0));
    row.append(cell);
    return row;
  }));
  const summary = document.getElementById('users-summary');
  if (summary) summary.textContent = '';
  const more = document.getElementById('btn-users-more');
  if (more) more.hidden = true;
}

function showPanelSkeletons() {
  for (const [id, count] of Object.entries(PANEL_SKELETONS)) document.getElementById(id)?.replaceChildren(...skeletonItems(count));
  showUsersSkeleton();
  const synced = document.getElementById('overview-synced');
  if (synced) synced.textContent = '';
}

// 실패한 화면에 자리 표시가 남아 계속 불러오는 것처럼 보이지 않게 한다.
function settleSkeletons(ids = [...Object.keys(PANEL_SKELETONS), 'users-admin-list']) {
  for (const id of ids) {
    if (!document.getElementById(id)?.querySelector('[data-skeleton]')) continue;
    if (id === 'users-admin-list') clearUserRows(LOAD_FAILED);
    else fill(id, [], LOAD_FAILED);
  }
}

function supportQuery() {
  const params = new URLSearchParams({ limit: String(LIST_LIMIT) });
  const status = document.getElementById('support-filter')?.value || '';
  if (status) params.set('status', status);
  return `?${params}`;
}

// 콘솔이 한 번에 불러오는 화면. 한 곳이 실패해도 나머지는 보여 준다(오류 로그 하나 때문에 로그인이 막히지 않게).
const PANEL_LOADS = [
  ['개요', () => adminFetch('/v1/admin/overview'), (res) => renderOverview(res.data)],
  ['운영 플래그', () => adminFetch('/v1/admin/feature-flags'), (res) => renderFlags(res.data || [])],
  ['구성 요소', () => adminFetch('/v1/admin/components'), (res) => renderComponents(res.data || [])],
  ['장애', () => adminFetch(`/v1/admin/incidents?limit=${LIST_LIMIT}`), (res) => renderIncidents(res.data || [])],
  ['공지', () => adminFetch(`/v1/admin/announcements?limit=${LIST_LIMIT}`), (res) => renderAnnouncements(res.data || [])],
  ['고객 문의', () => loadTickets(), () => {}],
  ['탈퇴·개인정보', () => adminFetch(`/v1/admin/privacy-requests?limit=${LIST_LIMIT}`), (res) => renderPrivacy(res.data || [])],
  ['오류 로그', () => adminFetch('/v1/admin/errors'), (res) => renderErrors(res.data || [])],
  ['감사 로그', () => adminFetch('/v1/admin/audit-logs'), (res) => renderAudit(res)],
  ['계정', () => loadUsers(), () => {}],
];

/**
 * 화면별 결과를 모은다. 인증(401)·권한(403) 오류나 모두 실패한 경우는 fatal로 돌려 세션 처리를 맡기고,
 * 그 밖의 실패는 이름만 모아 알린다.
 * @param {PromiseSettledResult<unknown>[]} results
 * @param {string[]} names
 */
function summarizePanelLoads(results, names) {
  const rejected = results.map((r, i) => (r.status === 'rejected' ? { name: names[i], error: r.reason } : null)).filter(Boolean);
  const authError = rejected.find((r) => r.error instanceof AdminApiError && (r.error.status === 401 || r.error.status === 403));
  const fatal = authError?.error || (rejected.length && rejected.length === results.length ? rejected[0].error : null);
  return { fatal, failed: rejected.map((r) => r.name) };
}

async function loadAllPanels() {
  setConnection('busy', '불러오는 중');
  const results = await Promise.allSettled(PANEL_LOADS.map(([, load]) => load()));
  const stale = results.find((r) => r.reason instanceof StaleSessionError);
  if (stale) throw stale.reason;
  const outcome = summarizePanelLoads(results, PANEL_LOADS.map(([name]) => name));
  if (outcome.fatal) {
    setConnection('error', '연결 오류');
    throw outcome.fatal;
  }
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') PANEL_LOADS[i][2](r.value);
  });
  settleSkeletons();
  setConnected(true);
  if (outcome.failed.length) {
    setConnection('error', '일부 오류');
    setStatus(partialLoadText(outcome.failed), 'error');
  } else {
    setConnection('ok', '연결됨');
  }
  return outcome;
}

function partialLoadText(failed) {
  return `불러오지 못한 화면이 있습니다: ${failed.join(', ')}. [새로 고침]으로 다시 시도하세요.`;
}

// 로그인·새로 고침 성공 알림. 일부 화면이 실패했으면 그 안내를 덮어쓰지 않는다.
const loadedStatus = (text) => (outcome) =>
  outcome?.failed?.length ? { text: partialLoadText(outcome.failed), kind: 'error' } : { text, kind: 'ok' };

// skeleton: 조건을 바꿔 다른 목록을 부를 때만. 같은 목록을 새로 고칠 때는 지금 내용을 그대로 둔다.
async function loadTickets({ skeleton = false } = {}) {
  const seq = ++requestSeq.tickets;
  if (skeleton) document.getElementById('support-admin-list')?.replaceChildren(...skeletonItems(4));
  const res = await adminFetch(`/v1/admin/support-tickets${supportQuery()}`).catch((err) => {
    if (seq === requestSeq.tickets && !(err instanceof StaleSessionError)) settleSkeletons(['support-admin-list']);
    throw err;
  });
  if (seq !== requestSeq.tickets) return;
  renderTickets(res.data || []);
}

// 답변 칸을 지금 문의의 초안으로 바꾼다. 다른 사용자에게 쓰던 답변이 새로 연 문의에 남지 않게 한다.
function switchReplyDraft(nextId) {
  const body = document.getElementById('admin-reply-body');
  const visibility = document.getElementById('admin-reply-vis');
  if (!body || !visibility || state.activeTicketId === nextId) return;
  if (state.activeTicketId) {
    if (body.value.trim()) replyDrafts.set(state.activeTicketId, { body: body.value, visibility: visibility.value });
    else replyDrafts.delete(state.activeTicketId);
  }
  const draft = replyDrafts.get(nextId);
  body.value = draft?.body ?? '';
  visibility.value = draft?.visibility ?? 'customer';
}

// 다른 문의를 여는 동안 이전 문의와 답변 칸을 가린다(이전 문의에 답하지 않게). 실패하면 보던 문의로 돌아간다.
function showTicketLoading(loading) {
  const box = document.getElementById('support-admin-detail');
  const empty = document.getElementById('support-admin-empty');
  if (!box || !empty) return;
  box.hidden = loading || !state.activeTicketId;
  empty.hidden = !box.hidden;
  if (loading) empty.replaceChildren(skeletonBars(true));
  else empty.textContent = TICKET_EMPTY;
}

async function loadAdminTicket(ticketId) {
  const seq = ++requestSeq.ticket;
  const switching = state.activeTicketId !== ticketId;
  if (switching) showTicketLoading(true);
  const res = await adminFetch(`/v1/admin/support-tickets/${ticketId}`).catch((err) => {
    if (seq === requestSeq.ticket && switching && !(err instanceof StaleSessionError)) showTicketLoading(false);
    throw err;
  });
  if (seq !== requestSeq.ticket) return;
  const detail = res.data;
  switchReplyDraft(detail.ticket.id);
  state.activeTicketId = detail.ticket.id;
  const box = document.getElementById('support-admin-detail');
  if (box) box.hidden = false;
  const empty = document.getElementById('support-admin-empty');
  if (empty) {
    empty.hidden = true;
    empty.textContent = TICKET_EMPTY;
  }
  const subj = document.getElementById('admin-ticket-subject');
  if (subj) {
    subj.replaceChildren(
      el('span', '', `${detail.ticket.subject} `),
      pill(label('ticketStatus', detail.ticket.status), tone('ticketStatus', detail.ticket.status)),
    );
  }
  fill(
    'admin-ticket-messages',
    (detail.messages || []).map((msg) =>
      makeItem({
        title: label('sender', msg.senderKind),
        // 공개 답변·내부 메모 구분은 운영자가 쓴 글에만 붙인다.
        pills: msg.senderKind === 'requester' ? [] : [pill(label('visibility', msg.visibility), msg.visibility === 'internal' ? 'warn' : '')],
        sub: formatDateTime(msg.createdAt),
        body: msg.body,
      }),
    ),
    '메시지가 없습니다.',
  );
  for (const node of document.querySelectorAll('#support-admin-list .ops-item')) {
    node.classList.toggle('is-selected', node.dataset.ticketId === state.activeTicketId);
  }
}

const USERS_PAGE = 50;

// 계정 탭의 현재 조건. 조건이 바뀌면 처음부터 다시 불러온다.
function usersQuery({ role, q, cursor }) {
  const params = new URLSearchParams({ limit: String(USERS_PAGE) });
  if (role) params.set('role', role);
  if (q) params.set('q', q);
  if (cursor) params.set('cursor', cursor);
  return `?${params}`;
}

// 이용 상태 필터. 서버 목록에는 이 조건이 없어 받은 계정에서 거른다. 상태를 모르는 계정은 숨기지 않는다.
const USER_STATUS_FILTERS = { active: '이용 중', suspended: '이용 제한', all: '' };
// 거른 뒤 한 화면이 차지 않을 때 이어서 읽는 최대 페이지 수. 나머지는 [더 보기]로 읽는다.
const USERS_MAX_PAGES = 5;

function filterUsers(items, status) {
  if (status === 'active') return items.filter((user) => user.suspended !== true);
  if (status === 'suspended') return items.filter((user) => user.suspended !== false);
  return items;
}

// 필터에 맞는 계정이 한 페이지만큼 늘어날 때까지 이어서 읽는다. 새 조회가 시작되면(isCurrent) 멈춘다.
async function collectUsers(fetchPage, { items = [], cursor = null, status, isCurrent = () => true }) {
  const target = filterUsers(items, status).length + USERS_PAGE;
  for (let page = 0; page < USERS_MAX_PAGES; page += 1) {
    const res = await fetchPage(cursor);
    items = [...items, ...(res.data || [])];
    cursor = res.page?.nextCursor || null;
    if (!cursor || !isCurrent() || filterUsers(items, status).length >= target) break;
  }
  return { items, cursor };
}

// 목록 위 요약: 조건, 보이는 수, 필터로 숨긴 이용 제한 계정 수.
function usersSummary({ role, status, q }, items, more) {
  const shown = filterUsers(items, status).length;
  const scope = [role ? label('role', role) : '', USER_STATUS_FILTERS[status] || '', q ? `"${q}" 검색` : ''].filter(Boolean).join(' · ') || '전체';
  const hidden = status === 'active' ? items.length - shown : 0;
  return `${scope}: ${shown}명${more ? ' 표시 (더 있음)' : ''}${hidden ? ` · 이용 제한 ${hidden}명 숨김` : ''}`;
}

// 상태 표시: Auth를 읽지 못해 값이 없으면 '-'로 둔다.
function userStatus(user) {
  if (user.suspended === true) return { text: '이용 제한', tone: 'err' };
  if (user.emailConfirmed === false) return { text: '메일 미확인', tone: 'warn' };
  if (user.suspended === false) return { text: '정상', tone: 'ok' };
  return { text: '-', tone: '' };
}

// 표시 이름이 비어 있는 계정도 확인 창·알림에 "undefined"가 나오지 않게 한다.
function userLabel(user) {
  const name = typeof user?.displayName === 'string' ? user.displayName.trim() : '';
  return name || `(이름 없음 · ${shortId(user?.id)})`;
}

function userRow(user) {
  const row = el('tr');
  row.dataset.userId = user.id;
  const name = el('td', 'ops-user-name');
  const idLine = el('span', 'ops-id-line');
  idLine.append(
    el('span', 'ops-mono ops-muted', shortId(user.id)),
    button('ID 복사', (node) =>
      runAction(node, () => navigator.clipboard.writeText(user.id), { success: `${userLabel(user)}의 ID를 복사했습니다.` }), 'quiet ops-btn-xs'),
  );
  name.append(el('strong', '', user.displayName || '(이름 없음)'), idLine);
  name.title = user.id;
  const roles = el('td');
  const list = user.roles || [];
  if (list.length === 0) roles.append(pill(label('role', 'none'), ''));
  for (const r of list) roles.append(pill(label('role', r), r === 'admin' ? 'info' : r === 'teacher' ? 'ok' : ''));
  const status = userStatus(user);
  const state = el('td');
  state.append(pill(status.text, status.tone));
  // The buttons sit in a flex box inside the cell: a flex <td> is no longer a table cell and drops out of the row.
  const actionsCell = el('td', 'ops-cell-actions');
  const actions = el('div', 'ops-cell-actions-box');
  actionsCell.append(actions);
  const isAdmin = list.includes('admin');
  const restrict = (suspend) => (node) =>
    runAction(
      node,
      () =>
        adminFetch(`/v1/admin/users/${user.id}:${suspend ? 'suspend' : 'unsuspend'}`, {
          method: 'POST',
          ...(suspend ? { body: JSON.stringify({ reason: 'operator_action' }) } : {}),
        }),
      {
        confirmText: suspend
          ? `${userLabel(user)} 계정의 이용을 제한합니다. 로그인한 세션도 끊깁니다. 계속할까요?`
          : `${userLabel(user)} 계정의 제한을 해제할까요?`,
        success: `${userLabel(user)}: ${suspend ? '이용 제한' : '제한 해제'}`,
        onDone: () => loadUsers(),
      },
    );
  // 상태를 아는 경우 맞는 버튼 하나만, 모르면(이전 API) 둘 다 보인다.
  if (user.suspended !== true) {
    const suspendBtn = button('이용 제한', restrict(true), 'danger');
    if (isAdmin) {
      suspendBtn.disabled = true;
      suspendBtn.title = '운영자 계정은 제한할 수 없습니다.';
    }
    actions.append(suspendBtn);
  }
  if (user.suspended !== false) actions.append(button('제한 해제', restrict(false)));
  row.append(name, roles, state, el('td', 'ops-nowrap', formatDateTime(user.createdAt)), el('td', 'ops-nowrap', user.lastSignInAt === undefined ? '-' : user.lastSignInAt ? formatDateTime(user.lastSignInAt) : '로그인 기록 없음'), actionsCell);
  return row;
}

function renderUsers(items, { more }) {
  const body = document.getElementById('users-admin-list');
  if (!body) return;
  const visible = filterUsers(items, state.users.status);
  if (visible.length === 0) {
    const cell = el('td', 'ops-empty', state.users.q || state.users.role || items.length > 0 || state.users.status === 'suspended' ? '조건에 맞는 계정이 없습니다.' : '계정이 없습니다.');
    cell.colSpan = 6;
    const row = el('tr');
    row.append(cell);
    body.replaceChildren(row);
  } else {
    body.replaceChildren(...visible.map(userRow));
  }
  const btn = document.getElementById('btn-users-more');
  if (btn) btn.hidden = !more;
  const summary = document.getElementById('users-summary');
  if (summary) summary.textContent = usersSummary(state.users, items, more);
}

async function loadUsers({ append = false, skeleton = false } = {}) {
  const seq = ++requestSeq.users;
  if (skeleton) showUsersSkeleton();
  const { role, status, q } = state.users;
  const from = append ? { items: state.users.items, cursor: state.users.cursor } : { items: [], cursor: null };
  const loaded = await collectUsers((cursor) => adminFetch(`/v1/admin/users${usersQuery({ role, q, cursor })}`), {
    ...from, status, isCurrent: () => seq === requestSeq.users,
  }).catch((err) => {
    if (seq === requestSeq.users && !(err instanceof StaleSessionError)) settleSkeletons(['users-admin-list']);
    throw err;
  });
  if (seq !== requestSeq.users) return;
  const { items, cursor } = loaded;
  state.users.items = items;
  state.users.cursor = cursor;
  renderUsers(items, { more: Boolean(state.users.cursor) });
}

function clearUsers(text) {
  state.users = { role: state.users?.role || '', status: state.users?.status || 'active', q: '', cursor: null, items: [] };
  clearUserRows(text);
}

function clearUserRows(text) {
  const body = document.getElementById('users-admin-list');
  if (body) {
    const cell = el('td', 'ops-empty', text);
    cell.colSpan = 6;
    const row = el('tr');
    row.append(cell);
    body.replaceChildren(row);
  }
  const btn = document.getElementById('btn-users-more');
  if (btn) btn.hidden = true;
  const summary = document.getElementById('users-summary');
  if (summary) summary.textContent = '';
}

function setConnected(connected) {
  state.connected = connected;
  const node = document.getElementById('btn-collect-usage');
  if (node) node.disabled = !connected;
}

function showSignedIn(session) {
  const card = document.getElementById('auth-card');
  if (card) card.hidden = true;
  const loginForm = document.getElementById('login-form');
  const bar = document.getElementById('session-bar');
  const area = document.getElementById('console-area');
  if (loginForm) loginForm.hidden = true;
  if (bar) bar.hidden = false;
  if (area) area.hidden = false;
  const info = document.getElementById('session-info');
  if (info) {
    info.textContent = session.email;
    info.title = `세션 만료 ${formatDateTime(new Date(session.expiresAt).toISOString())}`;
  }
  const title = document.getElementById('auth-title');
  if (title) title.textContent = '운영자 세션';
  clearTimeout(expiryTimer);
  expiryTimer = setTimeout(() => endSession({ message: SESSION_EXPIRED }), Math.max(0, session.expiresAt - Date.now()));
}

// 세션을 끝내고 화면 데이터를 지운다. signOut이면 서버 세션도 끝낸다.
function endSession({ message = '', signOut = false } = {}) {
  clearTimeout(expiryTimer);
  expiryTimer = null;
  if (signOut) auth?.signOut();
  else auth?.clear();
  setConnected(false);
  resetPanels();
  const card = document.getElementById('auth-card');
  if (card) card.hidden = false;
  const loginForm = document.getElementById('login-form');
  const bar = document.getElementById('session-bar');
  const area = document.getElementById('console-area');
  if (loginForm) loginForm.hidden = false;
  if (bar) bar.hidden = true;
  if (area) area.hidden = true;
  const password = document.getElementById('login-password');
  if (password) password.value = '';
  const title = document.getElementById('auth-title');
  if (title) title.textContent = '운영자 로그인';
  setConnection('idle', '로그인 전');
  if (message) setStatus(message, signOut ? '' : 'error');
}

async function signInAndLoad() {
  if (!auth) throw new Error(AUTH_MESSAGES.not_configured);
  const email = document.getElementById('login-email')?.value || '';
  const passwordInput = document.getElementById('login-password');
  const password = passwordInput?.value || '';
  setConnection('busy', '로그인 중');
  const result = await auth.signIn({ email, password });
  if (passwordInput) passwordInput.value = '';
  if (!result.ok) {
    setConnection('error', '로그인 실패');
    throw new Error(AUTH_MESSAGES[result.code] || AUTH_MESSAGES.unavailable);
  }
  // 콘솔을 먼저 열고 자리를 표시한다. 운영자가 아니면 아래에서 바로 닫힌다(데이터는 서버가 막는다).
  showSignedIn(auth.session());
  showPanelSkeletons();
  let outcome;
  try {
    outcome = await loadAllPanels();
  } catch (err) {
    // 학생·일반 계정 등 운영자가 아니면 서버가 403으로 거부한다. 세션을 바로 끝낸다.
    const denied = err instanceof AdminApiError && err.status === 403;
    endSession({ signOut: true });
    setConnection('error', denied ? '권한 없음' : '연결 오류');
    throw err;
  }
  return outcome;
}

function resetPanels() {
  const waiting = '로그인하면 표시됩니다.';
  for (const id of [
    'overview-alerts',
    'overview-budgets',
    'flags-list',
    'components-admin-list',
    'incidents-admin-list',
    'announcements-admin-list',
    'support-admin-list',
    'privacy-requests-list',
    'errors-admin-list',
    'audit-admin-list',
  ]) {
    fill(id, [], waiting);
  }
  fill('overview-metrics', [], waiting);
  clearUsers(waiting);
  for (const id of ['count-incidents', 'count-support', 'count-privacy']) setCount(id, 0);
  state.activeTicketId = null;
  state.auditCursor = null;
  // 숨기기만 하면 문의 본문과 쓰던 답변이 로그아웃한 화면에 남는다.
  replyDrafts.clear();
  pendingReply = { fingerprint: '', key: '' };
  document.getElementById('admin-ticket-subject')?.replaceChildren();
  document.getElementById('admin-ticket-messages')?.replaceChildren();
  document.getElementById('admin-reply-form')?.reset();
  const search = document.getElementById('user-search-q');
  if (search) search.value = '';
  const detail = document.getElementById('support-admin-detail');
  if (detail) detail.hidden = true;
  const empty = document.getElementById('support-admin-empty');
  if (empty) {
    empty.hidden = false;
    empty.textContent = TICKET_EMPTY;
  }
  const more = document.getElementById('btn-audit-more');
  if (more) more.hidden = true;
  const synced = document.getElementById('overview-synced');
  if (synced) synced.textContent = '로그인하면 최신 값을 불러옵니다.';
}

function initTabs() {
  const tabs = [...document.querySelectorAll('.ops-tab')];
  const panels = document.querySelectorAll('.ops-panel');
  const select = (tab, focus = false) => {
    for (const t of tabs) {
      const on = t === tab;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
    }
    for (const p of panels) p.hidden = p.dataset.panel !== tab.dataset.tab;
    if (focus) tab.focus();
  };
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => select(tab));
    tab.addEventListener('keydown', (e) => {
      const keys = { ArrowDown: index + 1, ArrowUp: index - 1, ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 };
      if (!(e.key in keys)) return;
      e.preventDefault();
      select(tabs[(keys[e.key] + tabs.length) % tabs.length], true);
    });
  });
}

function init() {
  initTabs();
  resetPanels();
  const cfg = globalThis.CLASSTIME_ADMIN_CONFIG || {};
  auth = createAdminAuth({ config: cfg });
  const envLabel = document.getElementById('ops-env-label');
  if (envLabel) envLabel.textContent = environmentLabel(apiBaseUrl());
  if (!apiBaseUrl() || !auth) setStatus(AUTH_MESSAGES.not_configured, 'error');
  const reset = document.getElementById('password-reset-link');
  const resetUrl = passwordResetUrl(cfg);
  if (reset && resetUrl) {
    reset.href = resetUrl;
    reset.hidden = false;
  }

  document.getElementById('login-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    runAction(document.getElementById('btn-login'), signInAndLoad, { success: loadedStatus('로그인했습니다.') });
  });

  document.getElementById('btn-logout')?.addEventListener('click', () => {
    endSession({ signOut: true, message: '로그아웃했습니다.' });
  });

  document.getElementById('btn-refresh')?.addEventListener('click', (e) => {
    runAction(e.currentTarget, loadAllPanels, { success: loadedStatus('새로 고쳤습니다.') });
  });

  document.getElementById('btn-collect-usage')?.addEventListener('click', (e) => {
    runAction(e.currentTarget, () => adminFetch('/v1/admin/usage:collect', { method: 'POST' }), {
      success: '사용량을 수집했습니다.',
      onDone: loadAllPanels,
    });
  });

  document.getElementById('incident-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const componentCode = document.getElementById('inc-component')?.value || 'api';
    const severity = document.getElementById('inc-severity')?.value || 'minor';
    const title = document.getElementById('inc-title')?.value.trim() || '';
    const initialMessage = document.getElementById('inc-message')?.value.trim() || undefined;
    runAction(
      form.querySelector('button[type="submit"]'),
      () =>
        adminFetch('/v1/admin/incidents', {
          method: 'POST',
          body: JSON.stringify({ componentCode, severity, title, publicVisible: true, ...(initialMessage ? { initialMessage } : {}) }),
        }),
      {
        confirmText: `상태 페이지에 "${title}" 장애를 공개 등록합니다. 계속할까요?`,
        success: '장애를 등록했습니다.',
        onDone: () => {
          form.reset();
          return loadAllPanels();
        },
      },
    );
  });

  document.getElementById('announcement-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const kind = document.getElementById('ann-kind')?.value || 'general';
    const audience = document.getElementById('ann-audience')?.value || 'all';
    const title = document.getElementById('ann-title')?.value.trim() || '';
    const body = document.getElementById('ann-body')?.value.trim() || '';
    runAction(
      form.querySelector('button[type="submit"]'),
      () =>
        adminFetch('/v1/admin/announcements', {
          method: 'POST',
          body: JSON.stringify({ kind, audience, title, body, status: 'published' }),
        }),
      {
        confirmText: `${label('announcementAudience', audience)} 대상으로 "${title}" 공지를 바로 게시합니다. 계속할까요?`,
        success: '공지를 게시했습니다.',
        onDone: () => {
          form.reset();
          return loadAllPanels();
        },
      },
    );
  });

  document.getElementById('support-filter')?.addEventListener('change', () => {
    if (state.connected) runAction(null, () => loadTickets({ skeleton: true }));
  });

  document.getElementById('user-search-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    state.users.q = document.getElementById('user-search-q')?.value.trim() || '';
    runAction(e.currentTarget.querySelector('button[type="submit"]'), () => loadUsers({ skeleton: true }));
  });
  for (const btn of document.querySelectorAll('#user-role-filter [data-role]')) {
    btn.addEventListener('click', () => {
      state.users.role = btn.dataset.role || '';
      for (const other of document.querySelectorAll('#user-role-filter [data-role]')) {
        other.setAttribute('aria-pressed', String(other === btn));
      }
      if (state.connected) runAction(btn, () => loadUsers({ skeleton: true }));
    });
  }
  for (const btn of document.querySelectorAll('#user-status-filter [data-status]')) {
    btn.addEventListener('click', () => {
      state.users.status = btn.dataset.status;
      for (const other of document.querySelectorAll('#user-status-filter [data-status]')) {
        other.setAttribute('aria-pressed', String(other === btn));
      }
      if (state.connected) runAction(btn, () => loadUsers({ skeleton: true }));
    });
  }
  document.getElementById('btn-users-more')?.addEventListener('click', (e) => {
    if (state.users.cursor) runAction(e.currentTarget, () => loadUsers({ append: true }));
  });
  document.getElementById('btn-users-reload')?.addEventListener('click', (e) => {
    if (state.connected) runAction(e.currentTarget, () => loadUsers());
  });

  document.getElementById('btn-audit-more')?.addEventListener('click', (e) => {
    if (!state.auditCursor) return;
    runAction(e.currentTarget, async () => {
      const page = await adminFetch(`/v1/admin/audit-logs?cursor=${encodeURIComponent(state.auditCursor)}`);
      renderAudit(page, true);
    });
  });

  const ticketPatch = (body, success) => (e) => {
    if (!state.activeTicketId) return;
    const id = state.activeTicketId;
    runAction(
      e.currentTarget,
      () => adminFetch(`/v1/admin/support-tickets/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
      {
        success,
        onDone: async () => {
          if (state.activeTicketId === id) await loadAdminTicket(id);
          await loadTickets();
        },
      },
    );
  };
  document.getElementById('btn-ticket-assign')?.addEventListener('click', ticketPatch({ assignToMe: true }, '내게 배정했습니다.'));
  for (const [btnId, status] of [
    ['btn-ticket-progress', 'in_progress'],
    ['btn-ticket-waiting', 'waiting_user'],
    ['btn-ticket-resolve', 'resolved'],
    ['btn-ticket-close', 'closed'],
  ]) {
    document.getElementById(btnId)?.addEventListener('click', ticketPatch({ status }, `문의 상태: ${label('ticketStatus', status)}`));
  }

  document.getElementById('admin-reply-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!state.activeTicketId) return;
    const form = e.currentTarget;
    const id = state.activeTicketId;
    const visibility = document.getElementById('admin-reply-vis')?.value || 'customer';
    const body = document.getElementById('admin-reply-body')?.value.trim() || '';
    // 실패한 답변을 같은 내용으로 다시 보내면 같은 키를 써서 서버가 이미 받은 답변이 두 번 등록되지 않게 한다.
    const fingerprint = JSON.stringify([id, visibility, body]);
    if (pendingReply.fingerprint !== fingerprint) pendingReply = { fingerprint, key: crypto.randomUUID() };
    const idempotencyKey = pendingReply.key;
    runAction(
      form.querySelector('button[type="submit"]'),
      () =>
        adminFetch(`/v1/admin/support-tickets/${id}/messages`, {
          method: 'POST',
          headers: { 'Idempotency-Key': idempotencyKey },
          body: JSON.stringify({ visibility, body }),
        }),
      {
        success: visibility === 'internal' ? '내부 메모를 남겼습니다.' : '답변을 등록했습니다.',
        onDone: async () => {
          pendingReply = { fingerprint: '', key: '' };
          replyDrafts.delete(id);
          // 보내는 동안 다른 문의를 열었으면 그 문의의 초안과 화면을 그대로 둔다.
          if (state.activeTicketId === id) {
            form.reset();
            await loadAdminTicket(id);
          }
          return loadTickets();
        },
      },
    );
  });
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', init);
}

export { state, switchReplyDraft, summarizePanelLoads, userLabel, AdminApiError, formatBytes, featureFlagAction, formatDateTime, environmentLabel, label, tone, PRIVACY_NEXT, passwordResetUrl, usersQuery, userStatus, filterUsers, usersSummary, collectUsers };

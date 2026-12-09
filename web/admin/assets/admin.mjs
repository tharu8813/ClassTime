let activeTicketId = null;

function apiBaseUrl() {
  const cfg = globalThis.CLASSTIME_ADMIN_CONFIG || {};
  return typeof cfg.apiBaseUrl === 'string' ? cfg.apiBaseUrl.replace(/\/+$/, '') : '';
}

function getToken() {
  const el = document.getElementById('admin-token');
  return el ? el.value.trim() : '';
}

function setStatus(text) {
  const el = document.getElementById('ops-status-msg');
  if (el) el.textContent = text;
}

// UI mirrors the server guard; it is not an authorization boundary.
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

async function adminFetch(path, options = {}) {
  const base = apiBaseUrl();
  if (!base) throw new Error('API 엔드포인트가 설정되지 않았습니다.');
  const token = getToken();
  if (!token) throw new Error('운영자 액세스 토큰을 입력하세요.');
  const headers = {
    Authorization: `Bearer ${token}`,
    ...(options.headers || {}),
  };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${base}${path}`, { ...options, headers });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(json?.error?.message || `요청 실패 (${res.status})`);
  }
  return json;
}

function makeItemCard(titleText, subText, actions = []) {
  const card = document.createElement('div');
  card.className = 'ops-card-sub ops-row ops-between';
  const left = document.createElement('div');
  const title = document.createElement('strong');
  title.textContent = titleText;
  const sub = document.createElement('div');
  sub.className = 'ops-muted';
  sub.textContent = subText;
  left.append(title, sub);
  const right = document.createElement('div');
  right.className = 'ops-row';
  for (const act of actions) right.append(act);
  card.append(left, right);
  return card;
}

function renderOverview(data) {
  const metricsRoot = document.getElementById('overview-metrics');
  if (metricsRoot) {
    metricsRoot.replaceChildren();
    const entries = [
      ['가입 사용자', `${data.metrics.registeredUsers}명`],
      ['최근 활성 사용자(30일)', `${data.metrics.recentActiveUsers}명`],
      ['게시 수업 수', `${data.metrics.publishedWorkspaces}개`],
      ['R2 저장소 사용량', formatBytes(data.metrics.totalStorageBytes)],
      ['대기 문의', `${data.queues.supportPending}건`],
      ['활성 장애', `${data.queues.activeIncidents}건`],
    ];
    for (const [label, value] of entries) {
      const box = document.createElement('div');
      box.className = 'ops-card-sub';
      const k = document.createElement('div');
      k.className = 'ops-muted';
      k.textContent = label;
      const v = document.createElement('strong');
      v.textContent = value;
      box.append(k, v);
      metricsRoot.append(box);
    }
  }

  const alertsRoot = document.getElementById('overview-alerts');
  if (alertsRoot) {
    alertsRoot.replaceChildren();
    if (!data.abuseIndicators || data.abuseIndicators.length === 0) {
      const p = document.createElement('p');
      p.className = 'ops-muted';
      p.textContent = '감지된 비정상 요청이나 한도 경보가 없습니다.';
      alertsRoot.append(p);
    } else {
      for (const ind of data.abuseIndicators) {
        alertsRoot.append(makeItemCard(`[${ind.severity}] ${ind.code}`, `${ind.message} (${ind.count})`));
      }
    }
  }

  const budgetsRoot = document.getElementById('overview-budgets');
  if (budgetsRoot) {
    budgetsRoot.replaceChildren();
    for (const b of data.budgets || []) {
      budgetsRoot.append(
        makeItemCard(
          `${b.componentCode} · ${b.metric}`,
          `상태: ${b.budgetStatus} · 관측: ${b.observedAmount ?? '-'} / 한도: ${b.limitAmount} ${b.unit}`,
        ),
      );
    }
  }
}

async function loadAllPanels() {
  const [overview, flags, components, incidents, announcements, tickets, privacy, errors, audits] = await Promise.all([
    adminFetch('/v1/admin/overview'),
    adminFetch('/v1/admin/feature-flags'),
    adminFetch('/v1/admin/components'),
    adminFetch('/v1/admin/incidents'),
    adminFetch('/v1/admin/announcements'),
    adminFetch('/v1/admin/support-tickets'),
    adminFetch('/v1/admin/privacy-requests'),
    adminFetch('/v1/admin/errors'),
    adminFetch('/v1/admin/audit-logs'),
  ]);

  renderOverview(overview.data);

  const flagsRoot = document.getElementById('flags-list');
  if (flagsRoot) {
    flagsRoot.replaceChildren();
    for (const flag of flags.data || []) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ops-btn';
      const action = featureFlagAction(flag);
      btn.disabled = action.disabled;
      btn.textContent = action.label;
      if (!action.disabled) {
        btn.addEventListener('click', () => {
          adminFetch(`/v1/admin/feature-flags/${flag.code}`, {
            method: 'PATCH',
            body: JSON.stringify({ enabled: !flag.enabled }),
          })
            .then(() => loadAllPanels())
            .catch((err) => setStatus(err.message));
        });
      }
      flagsRoot.append(makeItemCard(`${flag.code} (${flag.enabled ? 'ON' : 'OFF'})`, flag.description, [btn]));
    }
  }

  const compRoot = document.getElementById('components-admin-list');
  if (compRoot) {
    compRoot.replaceChildren();
    for (const comp of components.data || []) {
      const btnDegraded = document.createElement('button');
      btnDegraded.type = 'button';
      btnDegraded.className = 'ops-btn';
      btnDegraded.textContent = comp.status === 'operational' ? '지연 표시' : '정상 복구';
      btnDegraded.addEventListener('click', () => {
        const nextStatus = comp.status === 'operational' ? 'degraded' : 'operational';
        adminFetch(`/v1/admin/components/${comp.code}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: nextStatus }),
        })
          .then(() => loadAllPanels())
          .catch((err) => setStatus(err.message));
      });
      compRoot.append(makeItemCard(comp.name, `${comp.code} · ${comp.status}`, [btnDegraded]));
    }
  }

  const incRoot = document.getElementById('incidents-admin-list');
  if (incRoot) {
    incRoot.replaceChildren();
    for (const inc of incidents.data || []) {
      const actions = [];
      if (inc.status !== 'resolved') {
        const btnResolve = document.createElement('button');
        btnResolve.type = 'button';
        btnResolve.className = 'ops-btn';
        btnResolve.textContent = '해결 완료';
        btnResolve.addEventListener('click', () => {
          adminFetch(`/v1/admin/incidents/${inc.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: 'resolved' }),
          })
            .then(() => loadAllPanels())
            .catch((err) => setStatus(err.message));
        });
        actions.push(btnResolve);
      }
      incRoot.append(makeItemCard(`[${inc.severity}] ${inc.title}`, `${inc.componentCode} · ${inc.status}`, actions));
    }
  }

  const annRoot = document.getElementById('announcements-admin-list');
  if (annRoot) {
    annRoot.replaceChildren();
    for (const ann of announcements.data || []) {
      const actions = [];
      if (ann.status !== 'withdrawn') {
        const btnW = document.createElement('button');
        btnW.type = 'button';
        btnW.className = 'ops-btn';
        btnW.textContent = '철회';
        btnW.addEventListener('click', () => {
          adminFetch(`/v1/admin/announcements/${ann.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: 'withdrawn' }),
          })
            .then(() => loadAllPanels())
            .catch((err) => setStatus(err.message));
        });
        actions.push(btnW);
      }
      annRoot.append(makeItemCard(`[${ann.kind}] ${ann.title}`, `${ann.audience} · ${ann.status}`, actions));
    }
  }

  const supportRoot = document.getElementById('support-admin-list');
  if (supportRoot) {
    supportRoot.replaceChildren();
    for (const t of tickets.data || []) {
      const btnOpen = document.createElement('button');
      btnOpen.type = 'button';
      btnOpen.className = 'ops-btn';
      btnOpen.textContent = '열기';
      btnOpen.addEventListener('click', () => loadAdminTicket(t.id).catch((err) => setStatus(err.message)));
      supportRoot.append(makeItemCard(t.subject, `${t.category} · ${t.status} · 메시지 ${t.customerMessageCount}건`, [btnOpen]));
    }
  }

  const privRoot = document.getElementById('privacy-requests-list');
  if (privRoot) {
    privRoot.replaceChildren();
    for (const req of privacy.data || []) {
      const actions = [];
      if (req.status === 'received') {
        const btnV = document.createElement('button');
        btnV.type = 'button';
        btnV.className = 'ops-btn';
        btnV.textContent = '본인 확인 완료';
        btnV.addEventListener('click', () => {
          adminFetch(`/v1/admin/privacy-requests/${req.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: 'verified' }),
          })
            .then(() => loadAllPanels())
            .catch((err) => setStatus(err.message));
        });
        actions.push(btnV);
      }
      privRoot.append(makeItemCard(`${req.kind} (${req.status})`, `대상 사용자: ${req.subjectUserId}`, actions));
    }
  }

  const errRoot = document.getElementById('errors-admin-list');
  if (errRoot) {
    errRoot.replaceChildren();
    for (const err of errors.data || []) {
      errRoot.append(makeItemCard(`[${err.source}] ${err.code}`, `${err.summary} · ${err.occurredAt}`));
    }
  }

  const auditRoot = document.getElementById('audit-admin-list');
  if (auditRoot) {
    auditRoot.replaceChildren();
    for (const log of audits.data || []) {
      auditRoot.append(makeItemCard(`${log.action} (${log.result})`, `${log.actorKind} · ${log.targetType} · ${log.createdAt}`));
    }
  }

  setStatus('운영 데이터 동기화 완료');
}

async function loadAdminTicket(ticketId) {
  const res = await adminFetch(`/v1/admin/support-tickets/${ticketId}`);
  const detail = res.data;
  activeTicketId = detail.ticket.id;
  const box = document.getElementById('support-admin-detail');
  if (box) box.hidden = false;
  const subj = document.getElementById('admin-ticket-subject');
  if (subj) subj.textContent = `${detail.ticket.subject} (${detail.ticket.status})`;
  const msgRoot = document.getElementById('admin-ticket-messages');
  if (msgRoot) {
    msgRoot.replaceChildren();
    for (const msg of detail.messages || []) {
      msgRoot.append(makeItemCard(`${msg.senderKind} · ${msg.visibility}`, msg.body));
    }
  }
}

async function searchUsers(q) {
  const query = q ? `?q=${encodeURIComponent(q)}` : '';
  const res = await adminFetch(`/v1/admin/users${query}`);
  const root = document.getElementById('users-admin-list');
  if (!root) return;
  root.replaceChildren();
  for (const user of res.data || []) {
    const btnSusp = document.createElement('button');
    btnSusp.type = 'button';
    btnSusp.className = 'ops-btn';
    btnSusp.textContent = '이용 제한';
    btnSusp.addEventListener('click', () => {
      adminFetch(`/v1/admin/users/${user.id}:suspend`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'operator_action' }),
      })
        .then(() => setStatus(`계정 제한 적용: ${user.id}`))
        .catch((err) => setStatus(err.message));
    });
    const btnUnsusp = document.createElement('button');
    btnUnsusp.type = 'button';
    btnUnsusp.className = 'ops-btn';
    btnUnsusp.textContent = '제한 해제';
    btnUnsusp.addEventListener('click', () => {
      adminFetch(`/v1/admin/users/${user.id}:unsuspend`, { method: 'POST' })
        .then(() => setStatus(`계정 제한 해제: ${user.id}`))
        .catch((err) => setStatus(err.message));
    });
    root.append(makeItemCard(`${user.displayName} (${user.roles.join(', ') || 'none'})`, user.id, [btnSusp, btnUnsusp]));
  }
}

function initTabs() {
  const tabs = document.querySelectorAll('.ops-tab');
  const panels = document.querySelectorAll('.ops-panel');
  for (const tab of tabs) {
    tab.addEventListener('click', () => {
      const target = tab.dataset.tab;
      for (const t of tabs) t.classList.toggle('active', t === tab);
      for (const p of panels) p.hidden = p.dataset.panel !== target;
    });
  }
}

function init() {
  initTabs();

  document.getElementById('btn-connect')?.addEventListener('click', () => {
    loadAllPanels().catch((err) => setStatus(err.message));
  });

  document.getElementById('btn-collect-usage')?.addEventListener('click', () => {
    adminFetch('/v1/admin/usage:collect', { method: 'POST' })
      .then(() => loadAllPanels())
      .catch((err) => setStatus(err.message));
  });

  document.getElementById('incident-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const componentCode = document.getElementById('inc-component')?.value || 'api';
    const severity = document.getElementById('inc-severity')?.value || 'minor';
    const title = document.getElementById('inc-title')?.value.trim() || '';
    const initialMessage = document.getElementById('inc-message')?.value.trim() || undefined;
    adminFetch('/v1/admin/incidents', {
      method: 'POST',
      body: JSON.stringify({ componentCode, severity, title, publicVisible: true, ...(initialMessage ? { initialMessage } : {}) }),
    })
      .then(() => {
        e.target.reset();
        return loadAllPanels();
      })
      .catch((err) => setStatus(err.message));
  });

  document.getElementById('announcement-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const kind = document.getElementById('ann-kind')?.value || 'general';
    const audience = document.getElementById('ann-audience')?.value || 'all';
    const title = document.getElementById('ann-title')?.value.trim() || '';
    const body = document.getElementById('ann-body')?.value.trim() || '';
    adminFetch('/v1/admin/announcements', {
      method: 'POST',
      body: JSON.stringify({ kind, audience, title, body, status: 'published' }),
    })
      .then(() => {
        e.target.reset();
        return loadAllPanels();
      })
      .catch((err) => setStatus(err.message));
  });

  document.getElementById('user-search-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = document.getElementById('user-search-q')?.value.trim() || '';
    searchUsers(q).catch((err) => setStatus(err.message));
  });

  for (const [btnId, status] of [
    ['btn-ticket-progress', 'in_progress'],
    ['btn-ticket-resolve', 'resolved'],
    ['btn-ticket-close', 'closed'],
  ]) {
    document.getElementById(btnId)?.addEventListener('click', () => {
      if (!activeTicketId) return;
      adminFetch(`/v1/admin/support-tickets/${activeTicketId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      })
        .then(() => loadAdminTicket(activeTicketId))
        .catch((err) => setStatus(err.message));
    });
  }

  document.getElementById('admin-reply-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!activeTicketId) return;
    const visibility = document.getElementById('admin-reply-vis')?.value || 'customer';
    const body = document.getElementById('admin-reply-body')?.value.trim() || '';
    adminFetch(`/v1/admin/support-tickets/${activeTicketId}/messages`, {
      method: 'POST',
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({ visibility, body }),
    })
      .then(() => {
        e.target.reset();
        return loadAdminTicket(activeTicketId);
      })
      .catch((err) => setStatus(err.message));
  });
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', init);
}

export { formatBytes, featureFlagAction };

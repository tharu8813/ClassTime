// 알림 센터 (Student and Editor): one place for what the server, the account and the lectures send.
//  - On start, unconfirmed notices open in their own popup so they are read before work begins.
//  - A notice that arrives while the program is in use slides in at the top left and stays in the list.
//  - The bell next to 앱 설정 shows the unread count and opens the full list.
// Sources (all read-only IPC that already exists):
//  server  cloud:service-notices (operator console 장애·공지, both programs)
//  lecture cloud:enrollment-list + cloud:learning-list-announcements (Student: approvals and teacher notices)
//          cloud:workspace-collaboration-inbox (Editor: invitations to co-manage a lecture). That channel answers
//          only inside the co-manage session the lecture list binds, so the list hands its port over with
//          setTeacherInboxSource(); without one no invitation request is sent.
//  account cloud:changed (signed out by the server, account checks)
// Read state lives in localStorage; items that belong to an account are tagged with it and hidden from others.
import { api, el, action, clear, removeDialog, formatWhen } from './dom.mjs';
import { svgIcon } from './icons.mjs';
import { createOnlineDialog, emptyState, pill } from './online-ui.mjs';

const STORE_KEY = 'classtime.notifications.v1';
const LEGACY_DISMISSED_KEY = 'classtime.serviceNotices.dismissed';
const MAX_ITEMS = 150;
const POLL_MS = 5 * 60_000;
const STARTUP_WAIT_MS = 8_000;
const OLD_ANNOUNCEMENT_MS = 14 * 24 * 60 * 60_000;
const TOAST_MS = 15_000;
const MAX_TOASTS = 3;
// Coming back to the window refreshes at most this often (each refresh asks the server several times).
export const FOCUS_REFRESH_MS = 60_000;

export const SOURCE_LABELS = Object.freeze({ server: '서버', lecture: '수업', account: '계정' });
const SERVER_KINDS = Object.freeze({ maintenance: '점검', general: '공지', release: '업데이트', security: '보안' });
const ENROLLMENT_EVENTS = Object.freeze({
  active: ['참여 승인', lesson => `「${lesson}」 강의 참여가 승인되었습니다. 이제 강의를 열 수 있습니다.`, 'ok'],
  rejected: ['참여 거절', lesson => `「${lesson}」 강의 참여 신청이 거절되었습니다.`, 'warn'],
  blocked: ['참여 차단', lesson => `「${lesson}」 강의에서 참여가 차단되었습니다. 선생님에게 문의하세요.`, 'warn']
});

// ------------------------------------------------------------------ pure state (tested without a DOM)

export function createNotificationState() { return { items: [], enrollments: {}, looked: {} }; }

export function readStore(storage = globalThis.localStorage) {
  const state = createNotificationState();
  try {
    const parsed = JSON.parse(storage?.getItem(STORE_KEY) || 'null');
    if (parsed && Array.isArray(parsed.items)) state.items = parsed.items.filter(validItem);
    if (parsed?.enrollments && typeof parsed.enrollments === 'object') state.enrollments = parsed.enrollments;
    if (parsed?.looked && typeof parsed.looked === 'object') state.looked = parsed.looked;
  } catch { /* unreadable: start empty */ }
  return state;
}

export function writeStore(state, storage = globalThis.localStorage) {
  try { storage?.setItem(STORE_KEY, JSON.stringify({ items: state.items.slice(0, MAX_ITEMS), enrollments: state.enrollments, looked: state.looked })); } catch { /* optional storage */ }
}

function validItem(item) {
  return item && typeof item.id === 'string' && typeof item.title === 'string' && Object.hasOwn(SOURCE_LABELS, item.source);
}

const timeOf = item => Date.parse(item?.at || '') || 0;

/**
 * Merges one source's current list into the state. Returns the items that are new and unread.
 * prune: items of that scope that the server no longer lists (ended notice, withdrawn announcement) are removed.
 */
export function mergeNotifications(state, scope, incoming, { prune = true } = {}) {
  const byId = new Map(state.items.map(item => [item.id, item]));
  const fresh = [];
  const seen = new Set();
  for (const raw of incoming) {
    if (!validItem(raw)) continue;
    seen.add(raw.id);
    const existing = byId.get(raw.id);
    if (existing) {
      Object.assign(existing, { title: raw.title, body: raw.body || '', context: raw.context || '', kind: raw.kind || existing.kind });
      continue;
    }
    const item = { ...raw, scope, body: raw.body || '', context: raw.context || '', read: raw.read === true };
    byId.set(item.id, item);
    if (!item.read) fresh.push(item);
  }
  let items = [...byId.values()];
  if (prune) items = items.filter(item => item.scope !== scope || seen.has(item.id));
  state.items = items.sort((a, b) => timeOf(b) - timeOf(a)).slice(0, MAX_ITEMS);
  return fresh.filter(item => state.items.includes(item));
}

/** Items the current account may see: server items for everyone, the rest only for their owner. */
export function visibleNotifications(state, owner) {
  return state.items.filter(item => !item.owner || item.owner === owner);
}

export function unreadCount(state, owner) {
  return visibleNotifications(state, owner).filter(item => !item.read).length;
}

export function markRead(state, ids) {
  const set = ids instanceof Set ? ids : new Set(ids);
  let changed = false;
  for (const item of state.items) if (set.has(item.id) && !item.read) { item.read = true; changed = true; }
  return changed;
}

/** Operator notices (cloud:service-notices) as items. A notice dismissed by the old card stays read. */
export function serverItems(notices, legacyDismissed = new Set()) {
  return (Array.isArray(notices) ? notices : []).filter(n => n && typeof n.id === 'string' && n.title).map(n => ({
    id: `server:${n.id}`, source: 'server', kind: SERVER_KINDS[n.kind] || '공지', tone: n.kind === 'maintenance' || n.kind === 'security' ? 'warn' : 'info',
    title: n.title, body: n.body || '', at: n.startsAt || null, read: legacyDismissed.has(n.id)
  }));
}

/** Teacher notices of one lecture. Ones much older than this PC's first look are filed as read. */
export function announcementItems(enrollment, announcements, { owner, firstLook = false, now = Date.now() } = {}) {
  const lesson = enrollment?.lessonTitle || '온라인 수업';
  return (Array.isArray(announcements) ? announcements : []).filter(a => a && a.id && !a.withdrawnAt).map(a => ({
    id: `lecture:${enrollment.workspaceId}:${a.id}`, source: 'lecture', kind: '수업 공지', tone: 'info', owner,
    title: a.title || '공지', body: a.body || '', context: lesson, at: a.createdAt || null,
    read: firstLook && now - (Date.parse(a.createdAt || '') || 0) > OLD_ANNOUNCEMENT_MS
  }));
}

/** Approval changes since the last look. The first look only records the statuses. */
export function enrollmentEvents(state, enrollments, { owner, now = Date.now() } = {}) {
  const events = [];
  const known = state.enrollments[owner] || null;
  const next = {};
  for (const item of Array.isArray(enrollments) ? enrollments : []) {
    if (!item?.id || !item.status) continue;
    next[item.id] = item.status;
    const before = known?.[item.id];
    const event = ENROLLMENT_EVENTS[item.status];
    // The first look only records; a lecture joined just now already said so on screen.
    if (!known || before === undefined || before === item.status || !event) continue;
    const lesson = item.lessonTitle || '온라인 수업';
    events.push({ id: `enroll:${item.id}:${item.status}:${item.updatedAt || now}`, source: 'lecture', kind: event[0], tone: event[2], owner,
      title: event[1](lesson), body: '', context: lesson, at: item.updatedAt || new Date(now).toISOString() });
  }
  state.enrollments = { ...state.enrollments, [owner]: next };
  return events;
}

export function invitationItems(invitations, { owner }) {
  return (Array.isArray(invitations) ? invitations : []).filter(i => i && i.id).map(i => ({
    id: `invite:${i.id}`, source: 'lecture', kind: '공동 관리 초대', tone: 'info', owner,
    title: `「${i.title || '강의'}」 공동 관리 초대`,
    body: `${i.expiresAt ? `${formatWhen(i.expiresAt)}까지 ` : ''}수락할 수 있습니다. 온라인 강의 목록의 「교사 초대함」에서 수락하거나 거절하세요.`,
    at: i.createdAt || null
  }));
}

/** The server ended this PC's sign-in (reason.code set). Signing out here leaves no reason and no alert.
 *  It carries no owner: the person reading it is signed out by then. */
export function accountEvent(previous, account, { now = Date.now() } = {}) {
  if (!account?.configured || !previous?.signedIn || account.signedIn || !account.reason?.code) return null;
  const message = account.reason.message || '로그인이 만료되었거나 다른 곳에서 로그아웃되었습니다.';
  return { id: `account:signed-out:${now}`, source: 'account', kind: '로그인', tone: 'warn',
    title: '계정 로그인이 끝났습니다', body: `${message} 작업 내용은 이 PC에 그대로 있습니다. 다시 로그인하면 이어서 저장합니다.`, at: new Date(now).toISOString() };
}

// ------------------------------------------------------------------ runtime

let center = null;
let teacherInbox = null;

/**
 * The lecture list (cloud-workspace-ui.mjs) shares the invitation inbox of its bound co-manage session.
 * Returns a function that withdraws it again (only while it is still the current source).
 */
export function setTeacherInboxSource(source) {
  const next = typeof source === 'function' ? source : null;
  teacherInbox = next;
  if (next && center?.started) void center.refresh();
  return () => { if (teacherInbox === next) teacherInbox = null; };
}

/** Pure: whether coming back to the window may refresh again. */
export function focusRefreshDue(lastRefreshAt, now, interval = FOCUS_REFRESH_MS) {
  return !Number.isFinite(lastRefreshAt) || now - lastRefreshAt >= interval;
}

function legacyDismissed(storage = globalThis.localStorage) {
  try {
    const list = JSON.parse(storage?.getItem(LEGACY_DISMISSED_KEY) || '[]');
    return new Set(Array.isArray(list) ? list.filter(id => typeof id === 'string') : []);
  } catch { return new Set(); }
}

async function call(channel, payload) {
  if (typeof api.invoke !== 'function') return null;
  try { return await api.invoke(channel, payload); } catch { return null; }
}

export function createNotificationCenter(role, { now = Date.now } = {}) {
  const state = readStore();
  const listeners = new Set();
  let account = null;
  let phase = 'starting'; // starting → popup (startup notices) → running
  let held = []; // new while the startup popup is open: shown as cards once it closes
  let toastHost = null;
  let panel = null;
  let refreshing = null;
  const owner = () => (account?.signedIn ? account.email || 'signed-in' : null);

  const emit = () => { writeStore(state); for (const listener of listeners) listener(); };

  function add(scope, items, options) {
    const fresh = mergeNotifications(state, scope, items, options);
    emit();
    if (phase === 'running') for (const item of fresh) showToast(item);
    else if (phase === 'popup') held.push(...fresh);
    return fresh;
  }

  async function fetchServer(force) {
    const result = await call('cloud:service-notices', { force });
    if (!result || !Array.isArray(result.notices)) return;
    add('server', serverItems(result.notices, legacyDismissed()));
  }

  async function fetchStudentLectures() {
    const who = owner();
    if (!who) return;
    const res = await call('cloud:enrollment-list', {});
    if (!res?.ok || !Array.isArray(res.items) || owner() !== who) return;
    add('enroll', enrollmentEvents(state, res.items, { owner: who }), { prune: false });
    if (res.cached) return; // offline: keep the announcements already listed
    const active = res.items.filter(item => item.status === 'active' && item.isLive !== false && item.workspaceId);
    await Promise.all(active.map(async enrollment => {
      const scope = `lecture:${enrollment.workspaceId}`;
      const looked = state.looked[who] || {};
      const firstLook = !looked[enrollment.workspaceId];
      const list = await call('cloud:learning-list-announcements', { cloudWorkspaceId: enrollment.workspaceId });
      if (!list?.ok || owner() !== who) return;
      state.looked = { ...state.looked, [who]: { ...(state.looked[who] || {}), [enrollment.workspaceId]: true } };
      add(scope, announcementItems(enrollment, list.items, { owner: who, firstLook }));
    }));
  }

  async function fetchTeacherLectures() {
    const who = owner(), source = teacherInbox;
    if (!who || !source) return;
    let res = null;
    try { res = await source(); } catch { return; }
    if (res?.ok !== true || !Array.isArray(res.items) || owner() !== who) return;
    add('invite', invitationItems(res.items, { owner: who }));
  }

  function refresh(force = false) {
    if (refreshing) return refreshing;
    refreshing = Promise.allSettled([
      fetchServer(force),
      role === 'student' ? fetchStudentLectures() : fetchTeacherLectures()
    ]).finally(() => { refreshing = null; });
    return refreshing;
  }

  function onAccount(next) {
    if (!next) return;
    const previous = account;
    account = next;
    const event = accountEvent(previous, next);
    if (event) add('account', [event], { prune: false });
    else emit();
    if (previous && previous.signedIn !== next.signedIn) void refresh();
  }

  // ---------------------------------------------------------------- top-left cards during use
  function showToast(item) {
    if (typeof document === 'undefined' || !document.body) return;
    if (!toastHost?.isConnected) {
      toastHost = el('div', 'notification-toasts');
      toastHost.setAttribute('aria-live', 'polite');
      document.body.append(toastHost);
    }
    while (toastHost.children.length >= MAX_TOASTS) toastHost.children[0].remove();
    const card = el('section', 'notification-toast');
    card.setAttribute('role', 'status');
    card.dataset.tone = item.tone || 'info';
    const head = el('header', 'notification-toast-head');
    head.append(svgIcon('bell'), el('span', 'notification-toast-source', `${SOURCE_LABELS[item.source]} · ${item.kind || '알림'}`));
    const dismiss = action('', () => card.remove(), 'button subtle compact icon-only notification-toast-close', 'close');
    dismiss.title = '닫기'; dismiss.setAttribute('aria-label', '알림 닫기');
    head.append(dismiss);
    const title = el('strong', 'notification-toast-title', item.title);
    const body = item.body ? el('p', 'notification-toast-body', item.body) : null;
    const foot = el('footer', 'notification-toast-actions');
    foot.append(
      action('모두 보기', () => { card.remove(); openPanel(); }, 'button subtle compact'),
      action('확인', () => { markRead(state, [item.id]); emit(); card.remove(); }, 'button primary compact'));
    card.append(...[head, item.context ? el('span', 'notification-toast-context', item.context) : null, title, body, foot].filter(Boolean));
    toastHost.append(card);
    // Server notices (점검·보안) stay until read; the rest step aside and wait in the bell.
    if (item.source !== 'server') setTimeout(() => card.remove(), TOAST_MS);
  }

  // ---------------------------------------------------------------- list rendering shared by popup and panel
  function renderRows(host, items, { onOpen, readButtons = true } = {}) {
    clear(host);
    if (!items.length) { host.append(emptyState('알림이 없습니다', '서버·계정·수업에서 보낸 공지와 알림이 여기에 모입니다.')); return; }
    const list = el('div', 'online-list notification-list');
    for (const item of items) {
      const row = el('article', `online-row notification-row${item.read ? '' : ' is-unread'}`);
      row.dataset.source = item.source;
      const main = el('div', 'online-row-main');
      const title = el('strong', 'online-row-title');
      title.append(pill(SOURCE_LABELS[item.source], item.source === 'server' ? item.tone : item.source === 'account' ? 'warn' : 'info'), el('span', '', item.title));
      const meta = [item.kind, item.context, item.at ? formatWhen(item.at) : ''].filter(Boolean).join(' · ');
      main.append(title, el('span', 'small-muted', meta));
      if (item.body) main.append(el('p', 'notification-row-body', item.body));
      row.append(main);
      if (readButtons && !item.read) {
        const tools = el('div', 'online-row-actions');
        tools.append(action('읽음', () => { markRead(state, [item.id]); emit(); onOpen?.(); }, 'button subtle compact'));
        row.append(tools);
      }
      list.append(row);
    }
    host.append(list);
  }

  // ---------------------------------------------------------------- startup popup
  function openStartupPopup(items) {
    if (typeof document === 'undefined') { phase = 'running'; return; }
    const previous = document.activeElement;
    const ui = createOnlineDialog({ id: 'notification-startup-title', title: '공지사항',
      subtitle: `확인하지 않은 공지 ${items.length}건이 있습니다.`, className: 'notification-dialog', compact: true });
    renderRows(ui.body, items, { readButtons: false });
    const ids = items.map(item => item.id);
    const finish = (read) => {
      if (read) { markRead(state, ids); emit(); }
      phase = 'running';
      for (const item of held.splice(0)) if (!item.read) showToast(item);
      if (ui.dialog.open) ui.dialog.close();
      removeDialog(ui.dialog, previous);
    };
    ui.setFooter({ start: [action('나중에 보기', () => finish(false), 'button subtle')], buttons: [action('확인', () => finish(true), 'button primary')] });
    ui.dialog.addEventListener('cancel', event => { event.preventDefault?.(); finish(false); });
    ui.open();
  }

  // ---------------------------------------------------------------- bell panel
  function openPanel() {
    if (typeof document === 'undefined') return;
    if (panel?.dialog?.isConnected) { panel.dialog.focus?.(); return; }
    const previous = document.activeElement;
    const ui = createOnlineDialog({ id: 'notification-panel-title', title: '알림', subtitle: '서버·계정·수업에서 보낸 공지와 알림입니다.', className: 'notification-dialog', compact: true });
    panel = ui;
    let filter = 'all';
    const tabs = [['all', '전체'], ['server', '서버'], ['lecture', '수업'], ['account', '계정']];
    const paint = () => {
      const all = visibleNotifications(state, owner());
      const unread = all.filter(item => !item.read).length;
      ui.setTabs(tabs.map(([id, label]) => {
        const count = id === 'all' ? unread : all.filter(item => item.source === id && !item.read).length;
        return [id, count ? `${label} ${count}` : label];
      }), filter, next => { filter = next; paint(); });
      renderRows(ui.body, filter === 'all' ? all : all.filter(item => item.source === filter), { onOpen: paint });
      readAll.disabled = !unread;
    };
    const refreshBtn = action('새로 고침', async () => { refreshBtn.disabled = true; await refresh(true); refreshBtn.disabled = false; }, 'button subtle compact', 'refresh');
    const readAll = action('모두 읽음', () => { markRead(state, visibleNotifications(state, owner()).map(item => item.id)); emit(); }, 'button subtle');
    const close = () => { listeners.delete(paint); if (panel === ui) panel = null; if (ui.dialog.open) ui.dialog.close(); removeDialog(ui.dialog, previous); };
    ui.setFooter({ start: [refreshBtn], buttons: [readAll, action('닫기', close, 'button')] });
    ui.dialog.addEventListener('cancel', event => { event.preventDefault?.(); close(); });
    listeners.add(paint);
    paint();
    ui.open();
  }

  async function start() {
    if (typeof api.invoke === 'function') {
      account = await call('cloud:auth-state');
      if (typeof api.onCloudChange === 'function') api.onCloudChange(payload => { if (payload?.account) onAccount(payload.account); });
      if (role === 'student' && typeof api.onCloudEnrollmentEvent === 'function') api.onCloudEnrollmentEvent(() => { void refresh(); });
    }
    // Wait a short while for every source; anything later arrives as a top-left card instead.
    await Promise.race([refresh(true), new Promise(resolve => { setTimeout(resolve, STARTUP_WAIT_MS)?.unref?.(); })]);
    const pending = visibleNotifications(state, owner()).filter(item => !item.read);
    if (pending.length) { phase = 'popup'; openStartupPopup(pending); }
    else phase = 'running';
    setInterval(() => { void refresh(); }, POLL_MS)?.unref?.();
    // A focus right after start or after the last focus refresh adds nothing but requests (429 risk).
    let lastFocusRefresh = now();
    globalThis.window?.addEventListener?.('focus', () => {
      if (!focusRefreshDue(lastFocusRefresh, now())) return;
      lastFocusRefresh = now();
      void refresh();
    });
  }

  return {
    start, refresh, openPanel,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    unread: () => unreadCount(state, owner())
  };
}

function ensureCenter(role = globalThis.document?.body?.dataset?.role || 'student') {
  if (!center) center = createNotificationCenter(role);
  return center;
}

/** Starts collecting notices once per window. Safe offline and when the cloud is not configured. */
export function startNotificationCenter(role) {
  if (typeof document === 'undefined' || center?.started) return;
  const c = ensureCenter(role);
  c.started = true;
  void c.start();
}

/** The bell next to 앱 설정, placed before `before` (the settings button) when given. Returns a dispose
 *  function; a bell whose screen was cleared away also stops listening on its next update. */
export function mountNotificationButton(host, { role, className = 'button subtle compact icon-only', before = null } = {}) {
  if (!host || typeof api.invoke !== 'function') return () => {};
  const c = ensureCenter(role);
  const button = action('', () => c.openPanel(), `${className} notification-bell`, 'bell');
  const count = el('span', 'notification-badge');
  count.setAttribute('aria-hidden', 'true');
  button.append(count);
  let mounted = false;
  const paint = () => {
    if (button.isConnected) mounted = true;
    else if (mounted) { unsubscribe(); return; }
    const unread = c.unread();
    count.textContent = unread > 99 ? '99+' : String(unread);
    count.hidden = !unread;
    const label = unread ? `알림 ${unread}건 읽지 않음` : '알림';
    button.title = label;
    button.setAttribute('aria-label', label);
  };
  if (before && before.parentElement === host) host.insertBefore(button, before);
  else host.append(button);
  paint();
  const unsubscribe = c.subscribe(paint);
  return () => { unsubscribe(); button.remove?.(); };
}

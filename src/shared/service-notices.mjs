// Operator announcements (ClassTime 운영자 콘솔 > 장애·공지) shown in Student and Editor.
// The main process fetches them (cloud:service-notices) and raises a Windows notification for a new one;
// this card keeps the newest unconfirmed notice on screen until the user presses 확인.
import { api, el, action } from './dom.mjs';

const DISMISSED_KEY = 'classtime.serviceNotices.dismissed';
const POLL_MS = 5 * 60_000;
const KIND_LABELS = Object.freeze({ maintenance: '점검', general: '공지', release: '업데이트', security: '보안' });

let started = false;
let card = null;
let notices = [];

function readDismissed(storage = globalThis.localStorage) {
  try {
    const list = JSON.parse(storage?.getItem(DISMISSED_KEY) || '[]');
    return new Set(Array.isArray(list) ? list.filter(id => typeof id === 'string') : []);
  } catch { return new Set(); }
}

function saveDismissed(set, storage = globalThis.localStorage) {
  try { storage?.setItem(DISMISSED_KEY, JSON.stringify([...set].slice(-200))); } catch { /* optional storage */ }
}

/** Notices still to show, newest first. */
export function pendingNotices(list, dismissed) {
  return (Array.isArray(list) ? list : []).filter(notice => notice && typeof notice.id === 'string' && !dismissed.has(notice.id));
}

function paint() {
  const pending = pendingNotices(notices, readDismissed());
  if (!pending.length) { card?.remove(); card = null; return; }
  const notice = pending[0];
  if (!card) {
    card = el('section', 'service-notice');
    card.setAttribute('role', 'status');
    card.setAttribute('aria-live', 'polite');
    document.body.append(card);
  }
  card.dataset.kind = notice.kind || 'general';
  const head = el('header', 'service-notice-head');
  head.append(el('span', 'service-notice-kind', KIND_LABELS[notice.kind] || '공지'), el('strong', 'service-notice-title', notice.title));
  if (pending.length > 1) head.append(el('span', 'service-notice-more', `외 ${pending.length - 1}건`));
  const body = notice.body ? el('p', 'service-notice-body', notice.body) : null;
  const done = action('확인', () => {
    const dismissed = readDismissed();
    dismissed.add(notice.id);
    saveDismissed(dismissed);
    paint();
  }, 'button primary compact');
  done.setAttribute('aria-label', `공지 확인: ${notice.title}`);
  const foot = el('footer', 'service-notice-actions');
  foot.append(done);
  card.replaceChildren(...[head, body, foot].filter(Boolean));
}

async function refresh(force = false) {
  try {
    const result = await api.invoke('cloud:service-notices', { force });
    notices = Array.isArray(result?.notices) ? result.notices : [];
    paint();
  } catch { /* offline, preview or server not set up: keep what is shown */ }
}

/** Starts the notice card once per window. Safe to call when the cloud is not configured. */
export function startServiceNotices() {
  if (started || typeof document === 'undefined') return;
  started = true;
  void refresh(true);
  setInterval(() => { void refresh(); }, POLL_MS);
  window.addEventListener('focus', () => { void refresh(); });
}

'use strict';
// Service announcements posted from the operator console (GET /v1/service-status, public, no sign-in).
// The programs did not read them at all, so a notice reached nobody. The window asks for them on start,
// every few minutes and when it regains focus; a notice that this PC has not seen yet also raises one
// Windows notification. Seen IDs are kept in userData so a restart does not notify again.
const fs = require('node:fs/promises');
const path = require('node:path');
const { writeAtomic } = require('../../core/atomic-file.cjs');

const FILE_NAME = 'service-notices-seen.json';
const MIN_FETCH_INTERVAL_MS = 60_000;
const MAX_SEEN = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS = new Set(['maintenance', 'general', 'release', 'security']);
const STATUSES = new Set(['operational', 'degraded', 'outage', 'maintenance']);

const text = (value, max) => (typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, max) : '');
const time = value => (typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : null);

/** Keeps only the announcements for this program's role, in a fixed shape. */
function pickNotices(body, role, now = Date.now()) {
  const data = body && typeof body === 'object' ? (body.data && typeof body.data === 'object' ? body.data : body) : {};
  const list = Array.isArray(data.announcements) ? data.announcements : [];
  const notices = [];
  for (const item of list.slice(0, 50)) {
    if (!item || typeof item !== 'object' || !UUID.test(String(item.id))) continue;
    if (item.audience !== 'all' && item.audience !== role) continue;
    const endsAt = time(item.endsAt);
    if (endsAt && Date.parse(endsAt) <= now) continue;
    const title = text(item.title, 200);
    if (!title) continue;
    notices.push({ id: String(item.id).toLowerCase(), title, body: text(item.body, 2000), kind: KINDS.has(item.kind) ? item.kind : 'general', startsAt: time(item.startsAt), endsAt });
  }
  notices.sort((a, b) => String(b.startsAt).localeCompare(String(a.startsAt)));
  return {
    notices,
    overallStatus: STATUSES.has(data.overallStatus) ? data.overallStatus : null,
    maintenanceMode: data.maintenanceMode === true
  };
}

function createServiceNotices({ api, role, userData, notify = () => {}, log = () => {}, now = Date.now }) {
  const file = userData ? path.join(userData, FILE_NAME) : null;
  let seen = null;
  let last = { notices: [], overallStatus: null, maintenanceMode: false };
  let lastFetch = 0;
  let inflight = null;

  async function loadSeen() {
    if (seen) return seen;
    seen = new Set();
    if (!file) return seen;
    try {
      const parsed = JSON.parse(await fs.readFile(file, 'utf8'));
      if (Array.isArray(parsed?.seen)) for (const id of parsed.seen) if (UUID.test(String(id))) seen.add(String(id).toLowerCase());
    } catch { /* first run or unreadable: notify again rather than never */ }
    return seen;
  }

  async function remember(ids) {
    const set = await loadSeen();
    for (const id of ids) set.add(id);
    const kept = [...set].slice(-MAX_SEEN);
    seen = new Set(kept);
    if (file) await writeAtomic(file, JSON.stringify({ format: 'classtime-service-notices-seen', seen: kept })).catch(error => log(`[cloud] 공지 확인 기록 저장 실패: ${error.message}`));
  }

  async function refresh() {
    if (!api) return last;
    const body = await api.request('GET', '/v1/service-status', { auth: false, retry: false });
    last = pickNotices(body, role, now());
    const set = await loadSeen();
    const fresh = last.notices.filter(notice => !set.has(notice.id));
    if (fresh.length) {
      // One system notification for the newest notice; the window lists the rest.
      try { notify(fresh[0], fresh.length); } catch (error) { log(`[cloud] 공지 알림 실패: ${error.message}`); }
      await remember(fresh.map(notice => notice.id));
    }
    return last;
  }

  return {
    /** Current notices for this role. Network at most once a minute; errors keep the previous list. */
    async list({ force = false } = {}) {
      if (!force && now() - lastFetch < MIN_FETCH_INTERVAL_MS) return last;
      if (inflight) return inflight;
      lastFetch = now();
      inflight = refresh()
        .catch(error => { log(`[cloud] 서비스 공지 확인 실패: ${error.code || error.message}`); return last; })
        .finally(() => { inflight = null; });
      return inflight;
    }
  };
}

module.exports = { createServiceNotices, pickNotices };

// ClassTime site — 서버 상태 page (site/status/). Reads the public, anonymous GET /v1/service-status.
// The status is measured by the API server itself (workers/api/src/services/health-probes.ts).
(() => {
  const API = 'https://api-dev.class-time.app/v1/service-status';
  const REFRESH_MS = 60_000;

  /** Newest public update of an incident (the API lists them oldest first). */
  const latestUpdate = updates => (updates || []).reduce((best, u) => {
    const at = Date.parse(u?.createdAt);
    if (!u || Number.isNaN(at)) return best;
    return !best || at >= Date.parse(best.createdAt) ? u : best;
  }, null);

  /** Short reason shown when the status could not be read. */
  const failureText = (status, retryAfter) => {
    if (status === 429) {
      const seconds = Number(retryAfter);
      return Number.isFinite(seconds) && seconds > 0
        ? `확인 요청이 너무 많습니다. ${Math.ceil(seconds)}초 뒤 다시 확인하세요.`
        : '확인 요청이 너무 많습니다. 잠시 뒤 다시 확인하세요.';
    }
    if (status >= 500) return '서버가 응답하지 않습니다. 잠시 뒤 다시 확인하세요.';
    return '인터넷 연결을 확인하거나 잠시 뒤 다시 확인하세요.';
  };
  if (typeof globalThis !== 'undefined') globalThis.ClassTimeStatus = { latestUpdate, failureText };

  if (typeof document === 'undefined') return;
  const $ = id => document.getElementById(id);
  const overall = $('status-overall');
  if (!overall) return;

  const LABEL = {
    operational: '정상',
    degraded: '느림',
    outage: '장애',
    maintenance: '점검 중',
    unknown: '확인 안 됨'
  };
  const OVERALL = {
    operational: '모든 서비스가 정상입니다',
    degraded: '일부 서비스가 느리거나 불안정합니다',
    outage: '일부 서비스에 장애가 있습니다',
    maintenance: '서비스 점검 중입니다',
    error: '서버 상태를 확인하지 못했습니다'
  };
  const SEVERITY = { minor: '경미', major: '주요', critical: '심각' };
  const PHASE = { investigating: '원인 확인 중', identified: '원인 확인됨', monitoring: '모니터링 중', resolved: '해결됨' };

  const node = (tag, cls, text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const time = iso => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });
  };

  function render(data) {
    const state = OVERALL[data.overallStatus] ? data.overallStatus : 'degraded';
    overall.dataset.state = state;
    $('status-title').textContent = OVERALL[state];
    $('status-checked').textContent = `마지막 확인: ${new Date().toLocaleTimeString('ko-KR')}`;

    const list = $('status-components');
    list.replaceChildren(...(data.components || []).filter(c => c.status !== 'unknown').map(c => {
      const item = node('li', 'status-item');
      item.dataset.state = LABEL[c.status] ? c.status : 'unknown';
      item.append(node('span', 'status-name', c.name), node('span', 'status-badge', LABEL[c.status] || LABEL.unknown));
      return item;
    }));

    const incidents = (data.incidents || []).filter(i => i.status !== 'resolved');
    $('status-incidents-block').hidden = !incidents.length;
    $('status-incidents').replaceChildren(...incidents.map(i => {
      const item = node('li', 'status-note');
      item.append(node('strong', '', i.title), node('span', 'status-meta', `${SEVERITY[i.severity] || ''} · ${PHASE[i.status] || ''} · ${time(i.openedAt)}`));
      const last = latestUpdate(i.updates);
      if (last?.body) item.append(node('p', '', last.body));
      return item;
    }));

    const notices = data.announcements || [];
    $('status-notices-block').hidden = !notices.length;
    $('status-notices').replaceChildren(...notices.map(a => {
      const item = node('li', 'status-note');
      item.append(node('strong', '', a.title), node('span', 'status-meta', time(a.startsAt)));
      if (a.body) item.append(node('p', '', a.body));
      return item;
    }));
  }

  // Never leave the last good component list under a failure title: mark every row as not checked.
  function showFailure(status, retryAfter) {
    overall.dataset.state = 'error';
    $('status-title').textContent = OVERALL.error;
    $('status-checked').textContent = failureText(status, retryAfter);
    const list = $('status-components');
    // Nothing was ever read: remove the placeholders instead of leaving them loading forever.
    if ([...list.children].some(item => item.classList?.contains('status-skel'))) list.replaceChildren();
    for (const item of list.children) {
      item.dataset.state = 'unknown';
      const badge = item.querySelector('.status-badge');
      if (badge) badge.textContent = LABEL.unknown;
    }
  }

  let loading = false;
  let lastLoad = 0;
  async function load() {
    if (loading) return;
    loading = true;
    lastLoad = Date.now();
    const button = $('status-refresh');
    if (button) button.disabled = true;
    try {
      const res = await fetch(API, { headers: { Accept: 'application/json' }, cache: 'no-store' });
      if (!res.ok) { showFailure(res.status, res.headers.get('Retry-After')); return; }
      const body = await res.json();
      render(body.data || body);
    } catch {
      showFailure(0);
    } finally {
      loading = false;
      if (button) button.disabled = false;
    }
  }

  $('status-refresh')?.addEventListener('click', load);
  load();
  setInterval(() => { if (!document.hidden) load(); }, REFRESH_MS);
  // Coming back to a background tab: refresh at once instead of showing a result up to a minute old.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Date.now() - lastLoad > REFRESH_MS / 2) load();
  });
})();

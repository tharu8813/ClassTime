// ClassTime site — 서버 상태 page (site/status/). Reads the public, anonymous GET /v1/service-status.
// The status is measured by the API server itself (workers/api/src/services/health-probes.ts).
(() => {
  const API = 'https://api-dev.class-time.app/v1/service-status';
  const REFRESH_MS = 60_000;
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
    error: '서버에 연결하지 못했습니다'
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
      const last = (i.updates || [])[0];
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

  async function load() {
    try {
      const res = await fetch(API, { headers: { Accept: 'application/json' }, cache: 'no-store' });
      if (!res.ok) throw new Error(String(res.status));
      const body = await res.json();
      render(body.data || body);
    } catch {
      overall.dataset.state = 'error';
      $('status-title').textContent = OVERALL.error;
      $('status-checked').textContent = '인터넷 연결을 확인하거나 잠시 뒤 다시 확인하세요.';
    }
  }

  $('status-refresh')?.addEventListener('click', load);
  load();
  setInterval(() => { if (!document.hidden) load(); }, REFRESH_MS);
})();

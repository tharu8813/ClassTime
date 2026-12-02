import { api, el, action, clear, badge } from './dom.mjs';
import { svgIcon } from './icons.mjs';
import { DB_SETUP_GUIDES } from './db-setup-guide.mjs';

// The procedure is shown, never performed: students must be able to repeat it at the competition.
function setupGuide(guide) {
  const details = el('details', 'runtime-more db-setup-guide');
  details.append(el('summary', '', '설정 방법 보기'));
  details.append(el('p', 'small-muted db-guide-lead', `${guide.title}. 앱은 이 설정을 바꾸지 않습니다.`));
  let number = 0;
  for (const part of guide.sections) {
    const block = el('div', 'db-guide-block');
    block.append(el('h4', 'settings-card-title db-guide-heading', part.heading));
    const list = el('ol', 'db-guide-steps');
    list.start = number + 1;
    for (const step of part.steps) { number++; list.append(el('li', '', step)); }
    block.append(list);
    details.append(block);
  }
  return details;
}

// "대회 DB 환경" section of the app settings dialog (docs/COMPETITION_DESIGN.md §5).
// Runs the read-only MSSQL / MySQL checks and shows how to fix each failing item.
const ENGINES = [
  { engine: 'mssql', title: 'SQL Server', contest: 'C# 대회', target: '.\\SQLEXPRESS', account: 'sa', checks: '설치 · 서비스 · 인증 모드 · sa' },
  { engine: 'mysql', title: 'MySQL', contest: 'Java 대회', target: 'localhost:3306', account: 'root', checks: '설치 · 서비스 · 포트 · root' }
];
const ICONS = { pass: 'checkCircle', fail: 'error', warn: 'warning', skip: 'minus' };
const STATUS_TEXT = { pass: '통과', fail: '실패', warn: '확인 권장', skip: '확인 못 함' };
const PILL = { pass: 'success', fail: 'danger', warn: 'warn', skip: '' };
const CHIP_ICON = { ok: 'checkCircle', missing: 'error', warn: 'warning' };

function verdict(result) {
  if (!result) return { text: '점검 전', pill: '', chip: '', chipText: '점검 전' };
  if (result.items.some(item => item.status === 'fail')) return { text: '설정 필요', pill: 'danger', chip: 'missing', chipText: '설정 필요' };
  if (result.items.some(item => item.status === 'warn')) return { text: '확인 권장', pill: 'warn', chip: 'warn', chipText: '확인 권장' };
  return { text: '대회 설정과 같음', pill: 'success', chip: 'ok', chipText: '통과' };
}

function summaryLine(result) {
  const counts = { pass: 0, fail: 0, warn: 0, skip: 0 };
  for (const item of result.items) if (counts[item.status] !== undefined) counts[item.status] += 1;
  const when = new Date(result.checkedAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
  const parts = [when, `통과 ${counts.pass}/${result.items.length}`];
  if (counts.fail) parts.push(`실패 ${counts.fail}`);
  if (counts.warn) parts.push(`확인 권장 ${counts.warn}`);
  if (counts.skip) parts.push(`확인 못 함 ${counts.skip}`);
  return parts.join(' · ');
}

export function renderDbCheck(section, { onError } = {}) {
  const results = new Map();
  const views = new Map();
  const overview = el('div', 'settings-card db-check-overview');
  const chips = el('div', 'runtime-chips');
  const runAll = action('둘 다 점검', () => runAllChecks(), 'button primary compact', 'checkCircle');
  const tools = el('div', 'row-buttons');
  tools.append(runAll);
  overview.append(
    el('p', 'small-muted', 'SQL Server(C# 대회)와 MySQL(Java 대회)이 전국 대회 설정과 같은지 확인합니다. 설정은 바꾸지 않으며, 마지막 항목에서 대회 계정으로 한 번만 접속합니다.'),
    chips,
    tools
  );
  section.append(overview);

  function paintChips() {
    clear(chips);
    for (const info of ENGINES) {
      const state = verdict(results.get(info.engine));
      const chip = el('button', `runtime-chip ${state.chip}`.trim());
      chip.type = 'button';
      chip.append(svgIcon(CHIP_ICON[state.chip] || 'database'), el('span', '', `${info.title} ${state.chipText}`));
      chip.title = `${info.title} 카드로 이동`;
      chip.addEventListener('click', () => views.get(info.engine).card.scrollIntoView?.({ block: 'start', behavior: 'smooth' }));
      chips.append(chip);
    }
  }

  async function runCheck(info) {
    const view = views.get(info.engine);
    if (view.running) return;
    view.running = true;
    view.run.disabled = true;
    runAll.disabled = true;
    view.state.textContent = '점검 중…';
    clear(view.list);
    try {
      const result = await api.invoke('dbcheck:run', { engine: info.engine });
      results.set(info.engine, result);
      const state = verdict(result);
      clear(view.badgeSlot);
      view.badgeSlot.append(badge(state.text, state.pill));
      view.state.textContent = summaryLine(result);
      if (!result.items.length) view.list.append(el('li', 'small-muted db-check-empty', '확인할 항목이 없습니다.'));
      for (const item of result.items) {
        const row = el('li', `db-check-item ${item.status}`);
        const main = el('div', 'db-check-main');
        const text = el('div', 'db-check-text');
        text.append(el('span', 'db-check-label', item.label));
        if (item.detail) text.append(el('span', 'small-muted', item.detail));
        main.append(svgIcon(ICONS[item.status] || 'info', 'db-check-icon'), text, badge(STATUS_TEXT[item.status] || item.status, PILL[item.status] || ''));
        row.append(main);
        if (item.fix) row.append(el('p', 'db-check-fix', item.fix));
        view.list.append(row);
      }
      paintChips();
    } catch (error) {
      results.delete(info.engine);
      clear(view.badgeSlot);
      view.badgeSlot.append(badge('점검 전', ''));
      view.state.textContent = `점검하지 못했습니다: ${error?.message || error}`;
      paintChips();
      onError?.(error);
    } finally {
      view.running = false;
      view.run.disabled = false;
      runAll.disabled = [...views.values()].some(item => item.running);
    }
  }

  function runAllChecks() {
    return (async () => {
      for (const info of ENGINES) await runCheck(info);
    })();
  }

  for (const info of ENGINES) {
    const card = el('section', 'settings-card runtime-card db-check-card');
    card.id = `db-check-${info.engine}`;
    const title = el('div', 'runtime-title');
    title.append(el('strong', '', `${info.title} · ${info.contest}`));
    const badgeSlot = el('span', 'db-check-badge');
    badgeSlot.append(badge('점검 전', ''));
    const run = action(`${info.title} 점검`, () => runCheck(info), 'button subtle compact', 'refresh');
    const tools = el('div', 'db-check-head-tools');
    tools.append(badgeSlot, run);
    const head = el('div', 'runtime-head');
    head.append(title, tools);
    const facts = el('dl', 'db-check-facts');
    const fact = (label, value, path = false) => {
      facts.append(el('dt', '', label), el('dd', path ? 'settings-path' : '', value));
    };
    fact('접속', info.target, true);
    fact('계정', info.account, true);
    fact('항목', info.checks);
    const state = el('p', 'small-muted db-check-state', '아직 점검하지 않았습니다.');
    const list = el('ul', 'db-check-list');
    card.append(head, facts, state, list, setupGuide(DB_SETUP_GUIDES[info.engine]));
    views.set(info.engine, { card, badgeSlot, state, list, run, running: false });
    section.append(card);
  }
  paintChips();
}

import { api, el, action, clear, badge } from './dom.mjs';
import { svgIcon } from './icons.mjs';
import { DB_SETUP_GUIDES } from './db-setup-guide.mjs';

// The procedure is shown, never performed: students must be able to repeat it at the competition.
function setupGuide(guide) {
  const details = el('details', 'runtime-more db-setup-guide');
  details.append(el('summary', '', `설정 방법 보기 — ${guide.title}`));
  let number = 0;
  for (const part of guide.sections) {
    details.append(el('h4', 'db-guide-heading', part.heading));
    const list = el('ol', 'db-guide-steps');
    list.start = number + 1;
    for (const step of part.steps) { number++; list.append(el('li', '', step)); }
    details.append(list);
  }
  return details;
}

// "대회 DB 환경" section of the app settings dialog (docs/COMPETITION_DESIGN.md §5).
// Runs the read-only MSSQL / MySQL checks and shows how to fix each failing item.
const ENGINES = [
  { engine: 'mssql', title: 'MSSQL · C# 대회', summary: '.\\SQLEXPRESS · SQL Server 및 Windows 인증 모드 · sa 로그인' },
  { engine: 'mysql', title: 'MySQL · Java 대회', summary: 'localhost:3306 · root 로그인' }
];
const ICONS = { pass: 'checkCircle', fail: 'error', warn: 'warning', skip: 'minus' };
const STATUS_TEXT = { pass: '통과', fail: '실패', warn: '확인 권장', skip: '확인 못 함' };

export function renderDbCheck(section, { onError } = {}) {
  section.append(el('p', 'small-muted', '이 PC에 설치된 SQL Server·MySQL이 전국 대회 설정과 같은지 확인합니다. 설정은 바꾸지 않으며, 마지막 항목에서 대회 계정으로 한 번 접속해 봅니다.'));
  for (const info of ENGINES) {
    const card = el('section', 'runtime-card db-check-card');
    const head = el('div', 'space-between'), state = el('span', 'small-muted', '아직 점검하지 않았습니다.');
    const list = el('ul', 'db-check-list');
    const run = action('점검', async () => {
      run.disabled = true; state.textContent = '점검 중…'; clear(list);
      try {
        const result = await api.invoke('dbcheck:run', { engine: info.engine });
        clear(head); head.append(el('strong', '', info.title), result.ok ? badge('대회 설정과 같음', 'success') : badge('설정 필요', 'danger'));
        state.textContent = `${new Date(result.checkedAt).toLocaleTimeString()} 점검${result.version ? ` · 버전 ${result.version}` : ''}`;
        for (const item of result.items) {
          const row = el('li', `db-check-item ${item.status}`);
          row.append(svgIcon(ICONS[item.status] || 'info', 'db-check-icon'), el('span', 'db-check-label', item.label), el('span', 'small-muted', `${STATUS_TEXT[item.status] || item.status}${item.detail ? ` · ${item.detail}` : ''}`));
          if (item.fix) row.append(el('p', 'db-check-fix', item.fix));
          list.append(row);
        }
      } catch (error) {
        state.textContent = `점검하지 못했습니다: ${error?.message || error}`;
        onError?.(error);
      } finally { run.disabled = false; }
    }, 'button subtle compact');
    head.append(el('strong', '', info.title));
    const top = el('div', 'space-between'); top.append(el('span', 'small-muted', info.summary), run);
    card.append(head, top, state, list, setupGuide(DB_SETUP_GUIDES[info.engine]));
    section.append(card);
  }
}

import { renderGradebook } from '../../../src/teacher-gradebook.mjs';
const actual = window.classTime;
const ipcMs = [];
let dataCounts;
const instrumented = {
  async invoke(channel, payload) {
    const start = performance.now();
    const data = await actual.invoke(channel, payload);
    if (channel === 'teacher:gradebook') {
      ipcMs.push(performance.now() - start);
      dataCounts = { students: data.students.length, records: data.records.length };
    }
    return data;
  }
};
// contextBridge exposes a read-only global, so instrument the timing outside
// the bridge by using its read once per load and the gradebook's prefetch
// option only on the initial render. Refresh timings are measured separately.
window.runGradebookSmoke = async () => {
  const host = document.getElementById('host'), controller = { show() {} };
  const ide = { settings: { activeView: 'dashboard' }, showView: id => controller.show(id) };
  const tick = () => new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error('Electron frame callback unavailable')), 5000);
    requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(deadline); resolve(); }));
  });
  const waitFor = async predicate => {
    const limit = performance.now() + 10000;
    while (!predicate()) {
      if (performance.now() > limit) throw new Error('Timed out waiting for gradebook DOM');
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  };
  const button = (label, scope = host) => [...scope.querySelectorAll('button')].find(b => b.textContent.trim() === label);
  const visiblePage = () => host.querySelector('[data-page]:not([hidden])');
  const cards = () => host.querySelectorAll('.gradebook-record').length;
  const start = performance.now();
  const data = await instrumented.invoke('teacher:gradebook');
  const afterRead = performance.now();
  await renderGradebook(host, {}, { ide, controller, prefetchedData: data });
  await tick();
  const initialRenderMs = performance.now() - afterRead, initialEndToFrameMs = performance.now() - start;
  const initialCards = cards();
  const tabStart = performance.now();
  controller.show('submissions'); await tick();
  const firstPageCards = cards(), firstTabToFrameMs = performance.now() - tabStart;
  controller.show('students');
  const search = visiblePage().querySelector('input[aria-label="학생 및 제출 검색"]');
  search.value = '동명이인'; search.dispatchEvent(new Event('input'));
  // The name cell also contains the signature badge. Read only its direct
  // text node, not the concatenated textContent of the badge.
  const nameOf = cell => [...(cell?.childNodes || [])].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent).join('').trim();
  const matchingRows = [...visiblePage().querySelectorAll('tbody tr')].filter(row => nameOf(row.cells[0]) === '동명이인');
  if (matchingRows.length !== 2) throw new Error('Expected two same-name students, found ' + matchingRows.length);
  const firstStudent = matchingRows.find(row => row.cells[1]?.textContent.trim() === '2' && row.cells[2]?.textContent.trim() === '1' && row.cells[3]?.textContent.trim() === '1');
  if (!firstStudent) throw new Error('Expected first student row not present: ' + JSON.stringify(matchingRows.map(row => [...row.cells].slice(0, 4).map(cell => cell.textContent))));
  button('제출 보기', firstStudent).click();
  await waitFor(() => visiblePage()?.getAttribute('data-page') === 'submissions' && cards() === 5);
  const scopedCards = cards();
  const scopedLabel = visiblePage().querySelector('.gradebook-student-scope').textContent;
  if (!scopedLabel.includes('2학년 1반 1번 동명이인')) throw new Error('Unexpected student scope: ' + scopedLabel);
  button('검색 결과 전체 선택', visiblePage()).click();
  await waitFor(() => visiblePage().textContent.includes('선택 5건'));
  await actual.failNextRead();
  button('새로 고침', visiblePage()).click();
  await waitFor(() => !!host.querySelector('.gradebook-refresh-error:not([hidden])'));
  const staleHidden = [...host.querySelectorAll('[data-page]')].every(page => page.hidden && page.inert);
  const retryStart = performance.now();
  button('성적 데이터 다시 불러오기').click();
  await waitFor(() => visiblePage()?.getAttribute('data-page') === 'submissions' && cards() === 5);
  await tick();
  const retryEndToFrameMs = performance.now() - retryStart;
  const restoredSelection = visiblePage().textContent.includes('선택 5건');
  return { method: 'Electron BrowserWindow, real Chromium DOM and SQLite IPC, hidden window; Monaco not opened', ...dataCounts,
    ipcMs, initialRenderMs, initialEndToFrameMs, firstTabToFrameMs, retryEndToFrameMs,
    initialCards, firstPageCards, scopedCards, restoredCards: cards(), restoredSelection, staleHidden,
    viewport: { width: innerWidth, height: innerHeight }, rootScrollWidth: host.scrollWidth };
};

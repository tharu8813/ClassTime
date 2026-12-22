import { api, el, action, labeled, clear, createDialog, closeDialog } from './dom.mjs';
import { skeleton } from './skeleton.mjs';

export function chooseNugetPackage(existing = []) {
  return new Promise(resolve => {
    const previous = document.activeElement;
    const dialog = createDialog('app-settings-dialog nuget-browser', { label: 'NuGet 패키지 추가' });
    const search = el('form', 'nuget-search-form');
    const query = labeled('패키지 검색', '');
    query.input.placeholder = '예: Newtonsoft.Json';
    query.input.maxLength = 120;
    const prerelease = el('input'); prerelease.type = 'checkbox';
    const toggle = el('label', 'row-buttons'); toggle.append(prerelease, el('span', '', '시험판 포함'));
    const submit = el('button', 'button primary', '검색'); submit.type = 'submit';
    search.append(query.wrap, toggle, submit);
    const status = el('p', 'small-muted', '패키지 이름을 입력하여 검색하세요.');
    status.setAttribute('role', 'status');
    const results = el('div', 'nuget-search-results');
    const more = action('다음 결과', () => runSearch(skip + 20), 'button subtle');
    more.hidden = true;
    const id = labeled('패키지 ID', ''), version = labeled('정확한 버전', '');
    id.input.maxLength = version.input.maxLength = 100;
    const manual = el('div', 'nuget-manual-fields'); manual.append(id.wrap, version.wrap);
    const error = el('p', 'field-warning'); error.setAttribute('role', 'alert');
    let done = false, request = 0, skip = 0, activeQuery = '', activePrerelease = false;
    function finish(pkg) {
      if (done) return;
      done = true; request++;
      closeDialog(dialog, previous);
      resolve(pkg);
    }
    function add() {
      const pkg = { id: id.input.value.trim(), version: version.input.value.trim() };
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(pkg.id) || !/^\d+(?:\.\d+){1,3}(?:[-+][0-9A-Za-z.-]+)?$/.test(pkg.version)) {
        error.textContent = '패키지 ID와 정확한 버전을 입력하세요.'; return;
      }
      if (existing.some(item => item.id.toLowerCase() === pkg.id.toLowerCase())) {
        error.textContent = '이미 추가된 패키지입니다.'; return;
      }
      finish(pkg);
    }
    async function runSearch(offset = 0) {
      if (!offset) { activeQuery = query.input.value.trim(); activePrerelease = prerelease.checked; }
      if (!activeQuery) { status.textContent = '검색어를 입력하세요.'; return; }
      const ticket = ++request;
      submit.disabled = more.disabled = true; more.hidden = true;
      status.textContent = '';
      results.replaceChildren(skeleton('NuGet.org에서 검색 중…'));
      try {
        const data = await api.invoke('workspace:nuget-search', { query: activeQuery, prerelease: activePrerelease, skip: offset });
        if (done || ticket !== request) return;
        skip = offset; clear(results);
        status.textContent = data.packages.length ? '패키지와 버전을 선택하세요.' : '검색 결과가 없습니다.';
        for (const pkg of data.packages) {
          const card = el('section', 'nuget-search-result');
          card.append(el('strong', '', pkg.id), el('p', 'small-muted', [pkg.authors, pkg.downloads === null ? '' : '다운로드 ' + pkg.downloads.toLocaleString('ko-KR')].filter(Boolean).join(' · ')), el('p', '', pkg.description));
          const field = el('label', 'field'), select = el('select', 'field-input');
          field.append(el('span', 'field-label', '버전'), select);
          for (const v of pkg.versions) { const option = el('option', '', v); option.value = v; select.append(option); }
          const pick = action('선택', () => { id.input.value = pkg.id; version.input.value = select.value; error.textContent = ''; id.input.focus(); }, 'button subtle');
          if (existing.some(item => item.id.toLowerCase() === pkg.id.toLowerCase())) { pick.disabled = true; pick.textContent = '추가됨'; }
          card.append(field, pick); results.append(card);
        }
        more.hidden = !data.hasMore;
      } catch (err) {
        if (done || ticket !== request) return;
        clear(results);
        status.textContent = '온라인 검색에 실패했습니다. 다시 검색하거나 아래에서 직접 입력하세요. (' + (err?.message || '연결 오류') + ')';
      } finally {
        if (!done && ticket === request) submit.disabled = more.disabled = false;
      }
    }
    search.addEventListener('submit', event => { event.preventDefault(); runSearch(); });
    const footer = el('footer', 'row-buttons');
    footer.append(action('취소', () => finish(null), 'button subtle'), action('추가', add, 'button primary'));
    dialog.append(el('h2', '', 'NuGet 패키지 추가'), el('p', 'small-muted', '공식 NuGet.org에서 검색합니다. 선택한 패키지 ID와 버전은 문제에 저장되며, 실제 사용에는 패키지 복원이 필요합니다.'), search, status, results, more,
      el('h3', '', '선택한 패키지 / 직접 입력'), manual, error, footer);
    dialog.addEventListener('cancel', event => { event.preventDefault(); finish(null); });
    dialog.addEventListener('close', () => finish(null));
    document.body.append(dialog); dialog.showModal(); query.input.focus();
  });
}

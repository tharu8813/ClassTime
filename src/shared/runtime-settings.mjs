import { api, el, action, clear, badge, toast } from './dom.mjs';
import { svgIcon } from './icons.mjs';
import { skeletonText } from './skeleton.mjs';

// "실행 환경" and "실행 환경 팩" of the app settings dialog (docs/RUNTIME_DESIGN.md §4.1, R6), and the
// teacher's quick pack view in the activity bar. Install / import / activate / verify / remove ClassTime's
// private Java, Python, .NET and GCC; bundle installed ones into an offline .ctpack and install from one.
const PHASES = { download: '내려받는 중', 'verify-download': '해시 확인 중', extract: '압축 푸는 중', copy: '복사 중', smoke: '실행 확인 중', register: '등록 중', verify: '검사 중',
  'pack-archive': '공식 배포 파일 준비 중', 'pack-hash': '파일 목록 만드는 중', 'pack-compress': '압축하는 중', 'pack-write': '팩 파일 쓰는 중', 'pack-extract': '팩 푸는 중' };
const SOURCES = { download: '공식 배포본', import: '이 PC에서 복사', bundled: '설치 파일 포함', pack: '실행 환경 팩 (공식 배포본)', 'pack-folder': '실행 환경 팩 (출처 확인 불가)' };
const LANGUAGE_LABEL = { java: 'Java', python: 'Python', csharp: 'C#', c: 'C/C++' };
const REASONS = {
  'same-series': base => `이 PC의 ${base}와 같은 계열입니다.`,
  'nearest-series': base => `이 PC의 ${base}와 가장 가까운 고정 버전입니다.`,
  default: () => '이 PC에서 찾지 못해 기본 LTS 버전을 추천합니다.'
};
const PACK_LIMIT = 4 * 1024 ** 3; // one .ctpack must fit a FAT32 USB stick
const CHANGED = 'classtime:toolchains-changed';
const mb = bytes => bytes >= 1_000_000_000 ? `${(bytes / 1_000_000_000).toFixed(2)}GB` : `${(bytes / 1_000_000).toFixed(bytes < 100_000_000 ? 1 : 0)}MB`;
const announce = () => { if (typeof CustomEvent === 'function') globalThis.window?.dispatchEvent?.(new CustomEvent(CHANGED)); };
const listenChanges = callback => {
  const target = globalThis.window;
  target?.addEventListener?.(CHANGED, callback);
  return () => target?.removeEventListener?.(CHANGED, callback);
};

// Progress lines keyed by language ('pack' for pack jobs), fed by main-process progress events.
function progressRegistry() {
  const views = new Map(), latest = new Map(), cancelRequested = new Set();
  const keyFor = key => key === 'pack-install' ? 'pack' : key;
  function paint(view, data) {
    const percent = Number(data?.total) > 0 && Number.isFinite(Number(data?.done)) ? Math.max(0, Math.min(100, Math.round(100 * data.done / data.total))) : null;
    view.line.textContent = data ? `${data.itemLanguage ? (LANGUAGE_LABEL[data.itemLanguage] || data.itemLanguage) + ' · ' : ''}${PHASES[data.phase] || data.phase}${percent !== null && data.total > 1 ? ` ${percent}%` : ''}` : '준비 중…';
    if (data?.phase === 'download' && percent !== null && data.total > 1) view.line.textContent += ` (${mb(data.done)} / ${mb(data.total)})`;
    if (cancelRequested.has(keyFor(view.key))) view.line.textContent += ' · 취소 요청 중';
    if (view.bar?.style) view.bar.style.width = `${percent ?? 0}%`;
    if (percent !== null) view.track.setAttribute('aria-valuenow', String(percent));
    else view.track.removeAttribute?.('aria-valuenow');
    view.cancel.disabled = cancelRequested.has(keyFor(view.key));
  }
  const unsubscribe = api?.onToolchainProgress?.(data => {
    latest.set(data.language, data);
    for (const view of views.values()) if (keyFor(view.key) === data.language) paint(view, data);
  }) || (() => {});
  function box(key, busy = false, cancelLabel = '취소') {
    const wrap = el('div', 'runtime-progress'), line = el('span', 'small-muted', busy ? '작업 진행 중…' : ''), track = el('div', 'progress-track'), bar = el('div', 'progress-value');
    line.setAttribute('role', 'status');
    track.setAttribute('role', 'progressbar'); track.setAttribute('aria-label', '실행 환경 작업 진행률');
    const cancel = action(cancelLabel, async () => {
      const job = keyFor(key);
      if (cancelRequested.has(job) || wrap.hidden) return;
      cancelRequested.add(job);
      const refresh = () => { for (const view of views.values()) if (keyFor(view.key) === job) paint(view, latest.get(job)); };
      refresh();
      try {
        if (!await api.invoke('toolchain:cancel', { language: job })) {
          cancelRequested.delete(job); refresh(); toast('취소할 작업이 없거나 작업이 이미 끝났습니다.', 'info');
        }
      } catch (error) { cancelRequested.delete(job); refresh(); toast(error?.message || '취소 요청에 실패했습니다.', 'error'); }
    }, 'button subtle compact');
    track.append(bar); wrap.append(line, track, cancel);
    wrap.hidden = !busy;
    const view = { key, box: wrap, line, bar, track, cancel };
    views.set(key, view);
    if (busy) paint(view, latest.get(keyFor(key)));
    return wrap;
  }
  function start(key) {
    latest.delete(keyFor(key)); cancelRequested.delete(keyFor(key));
    const view = views.get(key);
    if (view) { view.box.hidden = false; paint(view); }
  }
  function finish(key) { latest.delete(keyFor(key)); cancelRequested.delete(keyFor(key)); }
  return { box, get: key => views.get(key), start, finish, clear: () => views.clear(), dispose: unsubscribe };
}

// Runs one toolchain job: shows its progress line, toasts the result, reports errors, then refreshes.
function jobRunner(progress, onError, after, onStart = () => {}) {
  const busy = new Set();
  const lockKey = key => key === 'pack-install' ? 'pack' : key;
  const run = (key, task, success) => async () => {
    if (busy.has(lockKey(key))) return;
    busy.add(lockKey(key));
    try {
      onStart(key);
      progress.start(key);
      const result = await task();
      if (result && success) { const message = success(result); if (message) toast(message, 'success'); }
      if (result) announce();
      return result;
    } catch (error) {
      if (!/취소/.test(error.message || '') && error.code !== 'CANCELED') onError(error, key); else toast('작업을 취소했습니다.', 'info');
    } finally { busy.delete(lockKey(key)); progress.finish(key); await after(); }
  };
  run.busy = key => busy.has(lockKey(key));
  return run;
}

export function renderRuntimeSettings(section, { onError = error => toast(error.message, 'error') } = {}) {
  const overview = el('div', 'settings-card runtime-overview');
  const chips = el('div', 'runtime-chips');
  const storeLine = el('div', 'runtime-store'), storePath = el('span', 'settings-path');
  storePath.append(skeletonText('확인하고 있습니다…', 'long'));
  storeLine.append(el('span', 'small-muted', '전용 저장소'), storePath, action('이 PC 다시 검색', () => load(true), 'button subtle compact', 'refresh'));
  const scanStatus = el('p', 'small-muted runtime-scan-status', '실행 환경 검사 중…'); scanStatus.setAttribute('role', 'status');
  overview.append(el('p', 'small-muted', '수업에 필요한 언어만 설치하세요. ClassTime 전용 실행 환경은 PC의 PATH·레지스트리를 바꾸지 않습니다. 공식 배포본 내려받기에는 인터넷이 필요합니다.'), chips, scanStatus, storeLine,
    el('p', 'small-muted', '인터넷이 없는 PC에서는 이 PC의 기존 도구를 가져오거나 아래의 실행 환경 팩(.ctpack)을 사용하세요.'));
  const body = el('div', 'runtime-list');
  section.append(overview, body);
  const progress = progressRegistry();
  let disposed = false, generation = 0;
  const failures = new Map(), cards = new Map(), preferences = new Map();
  function paintBusy(key) {
    const view = cards.get(key);
    if (!view) return;
    const busy = view.info.busy || run.busy(key);
    view.group.setAttribute('aria-busy', String(busy));
    view.status.textContent = busy ? '작업 중' : view.label;
    view.status.classList?.toggle?.('warn', busy || view.tone === 'warn');
    view.status.classList?.toggle?.('success', !busy && view.tone === 'success');
    view.status.classList?.toggle?.('danger', !busy && view.tone === 'danger');
    for (const control of view.controls) control.disabled = busy;
  }
  const run = jobRunner(progress, (error, key) => { failures.set(key, error?.message || String(error)); onError(error); }, async () => {
    for (const key of cards.keys()) paintBusy(key);
    await load(false);
  }, key => { failures.delete(key); paintBusy(key); });

  function languageCard(info) {
    const group = el('div', `runtime-language runtime-${info.language}`);
    const card = el('section', 'settings-card runtime-card');
    card.id = `runtime-card-${info.language}`; card.tabIndex = -1; card.setAttribute('aria-label', `${info.label} 실행 환경`);
    group.append(card);
    const head = el('div', 'runtime-head'), title = el('div', 'runtime-title');
    title.append(el('strong', '', info.label), el('span', 'small-muted', info.product));
    const busy = info.busy || run.busy(info.language);
    const label = info.active ? `사용 중 ${info.active.version}` : info.installed.some(item => item.healthy) ? '사용할 버전 선택 필요' : info.installed.length ? '검사 또는 재설치 필요' : '설치 필요';
    const tone = info.active ? 'success' : info.installed.some(item => item.healthy) ? 'warn' : 'danger';
    const status = badge(label, tone);
    // Store the status/control handles separately from the progress cancel button.
    const view = { info, group, status, label, tone, controls: [] };
    const jobAction = (...args) => { const button = action(...args); view.controls.push(button); return button; };
    cards.set(info.language, view);
    head.append(title, status);
    card.append(head);
    if (info.active) {
      const active = el('div', 'runtime-active');
      active.append(el('span', '', SOURCES[info.active.source] || '저장소'), el('span', 'settings-path', info.active.root));
      card.append(active);
    }
    card.append(progress.box(info.language, busy));
    if (failures.has(info.language)) { const failure = el('p', 'warning-note', `최근 작업 실패: ${failures.get(info.language)}. 상태를 확인한 뒤 다시 시도하세요.`); failure.setAttribute('role', 'alert'); card.append(failure); }

    // The recommended next step, as one callout with one primary button.
    const recommended = info.recommended && info.catalog.find(entry => entry.id === info.recommended.id);
    const primary = info.detected.find(item => item.primary && item.complete);
    if (recommended && !info.installed.some(item => item.source?.catalogId === recommended.id)) {
      const callout = el('div', 'runtime-reco'), text = el('div', 'runtime-reco-text');
      text.append(el('span', 'runtime-reco-title', `추천: ${info.product} ${recommended.version}`), el('span', 'small-muted', REASONS[info.recommended.reason]?.(info.recommended.basedOn) || ''));
      const buttons = el('div', 'row-buttons');
      if (primary && !info.installed.some(item => item.source?.from === primary.root && item.version === primary.version)) {
        buttons.append(jobAction(`이 PC의 ${info.label} ${primary.version} 복사해서 쓰기`, run(info.language,
          () => api.invoke('toolchain:import', { language: info.language, root: primary.root, version: primary.version }),
          record => `${info.label} ${record.version}을(를) ClassTime 전용으로 준비했습니다.`), 'button subtle compact'));
      }
      buttons.append(jobAction(`${recommended.version} 내려받기 (${mb(recommended.size)})`, run(info.language,
        () => api.invoke('toolchain:install', { catalogId: recommended.id }),
        record => `${info.label} ${record.version} 설치를 마쳤습니다.`), 'button primary compact', 'import'));
      callout.append(text, buttons);
      card.append(callout);
    }

    // Installed toolchains hang under the language card on a stem, one row each.
    // The active one is marked instead of offering [사용].
    if (info.installed.length) {
      const list = el('div', 'runtime-installed');
      list.setAttribute('aria-label', `${info.label} 설치된 버전`);
      list.append(el('span', 'runtime-installed-label', '설치된 버전'));
      for (const item of info.installed) {
        const row = el('div', 'runtime-row');
        const label = el('div', 'runtime-row-text');
        label.append(el('span', 'runtime-version', item.version),
          el('span', 'small-muted', [SOURCES[item.source?.kind] || '알 수 없음', item.features?.tkinter ? 'tkinter' : '', item.bytes ? mb(item.bytes) : ''].filter(Boolean).join(' · ')));
        const tools = el('div', 'row-buttons');
        if (!item.healthy) tools.append(badge('손상됨', 'danger'));
        if (info.active?.id === item.id && item.healthy) tools.append(badge('사용 중', 'success'));
        else if (item.healthy) tools.append(jobAction('사용', run(info.language, () => api.invoke('toolchain:activate', { language: info.language, id: item.id }), () => `${info.label} ${item.version}을(를) 사용합니다.`), 'button subtle compact'));
        tools.append(jobAction('검사', run(info.language, () => api.invoke('toolchain:verify', { id: item.id }).then(result => {
          if (!result.ok) throw new Error(`검사 실패: ${result.problems.join(' / ')}`);
          return result;
        }), () => `${info.label} ${item.version} 검사를 통과했습니다.`), 'button subtle compact'),
        jobAction('제거', run(info.language, () => api.invoke('toolchain:remove', { id: item.id }), removed => removed ? `${info.label} ${item.version}을(를) 제거했습니다.` : null), 'button danger compact'));
        row.append(label, tools);
        list.append(row);
      }
      group.append(list);
    }

    // Everything else: other pinned versions, other runtimes found on this PC, a hand-picked folder.
    const more = el('details', 'runtime-more');
    more.append(el('summary', '', '다른 버전 · 이 PC에서 가져오기'));
    const pick = el('select', 'field-input');
    const remembered = preferences.get(info.language);
    more.open = remembered?.open === true;
    more.addEventListener('toggle', () => preferences.set(info.language, { open: more.open, version: pick.value }));
    view.controls.push(pick);
    pick.setAttribute('aria-label', `${info.label} 버전`);
    for (const entry of info.catalog) { const option = el('option', '', `${entry.version} (${mb(entry.size)}) · ${entry.license}`); option.value = entry.id; pick.append(option); }
    if (remembered && info.catalog.some(entry => entry.id === remembered.version)) pick.value = remembered.version;
    pick.addEventListener('change', () => preferences.set(info.language, { open: more.open, version: pick.value }));
    const downloadRow = el('div', 'runtime-more-row');
    if (info.catalog.length) downloadRow.append(pick, jobAction('선택한 버전 내려받기', run(info.language, () => api.invoke('toolchain:install', { catalogId: pick.value }), record => `${info.label} ${record.version} 설치를 마쳤습니다.`), 'button subtle compact', 'import'));
    more.append(el('span', 'settings-card-title', '공식 배포본'), info.catalog.length ? downloadRow : el('p', 'small-muted', '현재 제공되는 다운로드 버전이 없습니다.'), el('span', 'settings-card-title', '이 PC에서 찾은 실행 환경'));
    if (!info.detected.length) more.append(el('p', 'small-muted', `이 PC에서 ${info.label} 실행 환경을 찾지 못했습니다.`));
    for (const item of info.detected) {
      const row = el('div', 'runtime-row'), text = el('div', 'runtime-row-text');
      text.append(el('span', 'runtime-version', `${item.version || '버전 알 수 없음'}${item.primary ? ' (기본)' : ''}`),
        el('span', 'settings-path', item.complete ? item.root : `${item.root} — 사용할 수 없음: ${item.missing.join(', ')}`));
      row.append(text);
      if (item.complete) row.append(jobAction('가져오기', run(info.language, () => api.invoke('toolchain:import', { language: info.language, root: item.root, version: item.version }), record => `${info.label} ${record.version}을(를) 가져왔습니다.`), 'button subtle compact'));
      more.append(row);
    }
    more.append(jobAction('폴더 직접 선택…', run(info.language, () => api.invoke('toolchain:import-folder', { language: info.language }), record => record && `${info.label} ${record.version}을(를) 가져왔습니다.`), 'button subtle compact', 'folderOpen'));
    card.append(more);
    paintBusy(info.language);
    return group;
  }

  function summary(state) {
    clear(chips);
    for (const info of state.languages) {
      const chip = el('button', `runtime-chip ${info.active ? 'ok' : 'missing'}`);
      chip.type = 'button';
      const label = info.busy || run.busy(info.language) ? '작업 중' : info.active ? info.active.version : info.installed.some(item => item.healthy) ? '버전 선택 필요' : info.installed.length ? '검사 필요' : '설치 필요';
      chip.append(svgIcon(info.active ? 'checkCircle' : 'warning'), el('span', '', `${info.label} ${label}`));
      chip.title = info.active ? `${info.product} ${info.active.version} 사용 중` : `${info.product}이(가) 없습니다. 아래에서 설치하세요.`;
      chip.addEventListener('click', () => {
        const target = body.querySelector?.(`#runtime-card-${info.language}`);
        const reduced = globalThis.document?.documentElement?.dataset?.reducedMotion === 'true' || globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
        target?.scrollIntoView?.({ block: 'start', behavior: reduced ? 'instant' : 'smooth' });
        target?.focus?.({ preventScroll: true });
      });
      chips.append(chip);
    }
  }

  async function load(refresh) {
    if (disposed) return;
    const request = ++generation;
    if (refresh) scanStatus.textContent = '실행 환경 검사 중…';
    try {
      const state = await api.invoke('toolchain:overview', { refresh });
      if (disposed || request !== generation) return;
      clear(body); progress.clear(); cards.clear();
      const ready = state.languages.filter(info => info.active && !info.busy && !run.busy(info.language)).length;
      scanStatus.textContent = `사용 가능한 환경 ${ready}/${state.languages.length}개 · 필요한 언어만 준비하세요.`;
      storePath.textContent = state.storeRoot;
      summary(state);
      for (const info of state.languages) body.append(languageCard(info));
    } catch (error) {
      if (disposed || request !== generation) return;
      scanStatus.textContent = `실행 환경 검사 실패: ${error?.message || error}. [이 PC 다시 검색]으로 재시도하세요.`;
    }
  }
  const stopListening = listenChanges(() => load(false));
  const disposePack = renderRuntimePack(section, { onError });
  load(true);
  return () => { disposed = true; progress.dispose(); stopListening(); disposePack(); };
}

// The offline pack (.ctpack): make one from installed runtimes, or install from one.
// `compact` stacks the two halves for the narrow side panel; `onOpenSettings` adds a link to full settings.
export function renderRuntimePack(host, { onError = error => toast(error.message, 'error'), compact = false, onOpenSettings = null } = {}) {
  const root = el('div', `runtime-pack${compact ? ' compact' : ''}`);
  const intro = el('p', 'small-muted', '인터넷이 되는 PC에서 설치한 실행 환경을 .ctpack 파일 하나로 묶어 USB로 옮깁니다. 받는 PC에서는 공식 배포본인지 이 앱의 카탈로그 해시로 다시 확인합니다.');
  const halves = el('div', 'runtime-pack-halves');
  const make = el('section', 'settings-card runtime-pack-make'), install = el('section', 'settings-card runtime-pack-install');
  halves.append(make, install);
  root.append(intro, halves);
  if (onOpenSettings) root.append(action('실행 환경 설치·관리 열기', onOpenSettings, 'button subtle compact runtime-pack-settings', 'settings'));
  host.append(root);
  const progress = progressRegistry();
  let disposed = false, selectionInitialized = false, opening = false, loadGeneration = 0, selectionReady = false;
  let selectedIds = new Set(), installButton = null;
  function syncPackActions() {
    const locked = opening || run.busy('pack');
    create.disabled = locked || !selectionReady || !selectedIds.size;
    open.disabled = locked;
    if (installButton) installButton.disabled = locked;
    for (const input of picks.querySelectorAll?.('input') || []) input.disabled = locked || !selectionReady;
  }

  // -- 팩 만들기
  const picks = el('div', 'runtime-pack-picks'), total = el('div', 'runtime-pack-total'), makeProgress = progress.box('pack');
  const create = action('팩 만들기…', async () => {
    if (opening || run.busy('pack') || !selectionReady || !selectedIds.size) return;
    const ids = [...picks.querySelectorAll?.('input:checked') || []].map(input => input.value);
    await run('pack', async () => {
      const made = await api.invoke('toolchain:pack-create', { ids });
      for (const note of made?.notes || []) toast(note, 'info');
      return made;
    }, made => made && `팩을 만들었습니다: ${made.path} (${mb(made.size)})`)();
  }, 'button primary', 'export');
  make.append(el('h4', 'runtime-pack-heading', '팩 만들기'), el('p', 'small-muted', '넣을 실행 환경을 고르세요. 팩 하나는 4GB(USB FAT32 한계)까지입니다. 공식 설치 파일이 캐시에 없으면 팩 생성 중 다시 내려받을 수 있습니다.'), picks, total, makeProgress, create);
  function updateTotal(items) {
    const checked = new Set([...picks.querySelectorAll?.('input:checked') || []].map(input => input.value));
    const bytes = items.filter(item => checked.has(item.id)).reduce((sum, item) => sum + (item.bytes || 0), 0);
    selectedIds = checked;
    total.textContent = checked.size ? `${checked.size}개 선택 · 약 ${mb(bytes)} (압축 전)` : '선택한 실행 환경이 없습니다.';
    total.classList?.toggle?.('over', bytes > PACK_LIMIT);
    if (bytes > PACK_LIMIT) total.textContent += ' — 4GB를 넘으면 팩을 나눠 만드세요.';
    syncPackActions();
  }
  function renderPicks(state) {
    clear(picks);
    const items = state.languages.flatMap(info => info.installed.filter(item => item.healthy).map(item => ({ ...item, label: info.label })));
    selectionReady = true;
    if (!items.length) {
      selectedIds.clear(); selectionInitialized = false;
      picks.append(el('p', 'empty-message small-muted', '팩에 넣을 실행 환경이 없습니다. 먼저 [실행 환경]에서 설치하세요. (설치 파일에 포함된 JDK는 팩에 넣지 않아도 됩니다.)'));
      total.textContent = ''; syncPackActions(); return;
    }
    for (const item of items) {
      const label = el('label', 'runtime-pack-pick'), input = el('input');
      input.type = 'checkbox'; input.value = item.id; input.checked = !selectionInitialized || selectedIds.has(item.id);
      input.addEventListener('change', () => updateTotal(items));
      const text = el('span', 'runtime-row-text');
      text.append(el('span', 'runtime-version', `${item.label} ${item.version}`), el('span', 'small-muted', SOURCES[item.source?.kind] || item.source?.kind || ''));
      label.append(input, text, el('span', 'runtime-pack-size', item.bytes ? mb(item.bytes) : ''));
      picks.append(label);
    }
    updateTotal(items); selectionInitialized = true;
  }

  // -- 팩에서 설치
  const preview = el('div', 'runtime-pack-preview');
  const open = action('팩 파일 열기…', async () => {
    if (opening || run.busy('pack')) return;
    opening = true; syncPackActions();
    try {
      const pack = await api.invoke('toolchain:pack-open');
      if (!pack || disposed) return;
      showPack(pack);
    } catch (error) { onError(error); }
    finally { opening = false; if (!disposed) syncPackActions(); }
  }, 'button subtle', 'folderOpen');
  install.append(el('h4', 'runtime-pack-heading', '팩에서 설치'), el('p', 'small-muted', 'USB로 받은 .ctpack 파일을 열어 내용을 확인한 뒤 설치합니다. 인터넷이 필요 없습니다.'), open, preview);
  const WORD = { installed: '설치함', already: '이미 있음', skipped: '건너뜀', failed: '실패' };
  function showPack(pack) {
    clear(preview);
    installButton = null;
    const head = el('div', 'runtime-pack-file');
    head.append(svgIcon('box'), el('span', 'runtime-version', pack.name), el('span', 'small-muted', `${mb(pack.size)}${pack.createdAt ? ` · ${new Date(pack.createdAt).toLocaleString()}` : ''}`));
    preview.append(head);
    for (const m of pack.toolchains) {
      const row = el('div', 'runtime-row');
      row.append(el('span', 'runtime-version', `${LANGUAGE_LABEL[m.language] || m.language} ${m.version}`), badge(m.verified ? '공식 배포본 확인' : '출처 확인 불가', m.verified ? 'success' : 'warn'));
      preview.append(row);
    }
    preview.append(progress.box('pack-install', false, '취소'));
    const button = action('이 팩 설치', async () => {
      if (opening || run.busy('pack')) return;
      const outcome = await run('pack-install', () => api.invoke('toolchain:pack-install', { token: pack.token }))();
      if (!outcome || disposed) return;
      installButton = null;
      clear(preview);
      const failed = outcome.results.filter(r => r.status === 'failed').length;
      const skipped = outcome.results.filter(r => r.status === 'skipped').length;
      preview.append(el('span', 'settings-card-title', '설치 결과'), el('p', failed ? 'warning-note' : 'small-muted', `설치 ${outcome.results.filter(r => r.status === 'installed').length}개 · 이미 있음 ${outcome.results.filter(r => r.status === 'already').length}개 · 건너뜀 ${skipped}개 · 실패 ${failed}개${failed ? '. 실패 항목을 확인하고 팩을 다시 열어 시도하세요.' : ''}`));
      for (const r of outcome.results) {
        const row = el('div', 'runtime-row');
        row.append(el('span', 'runtime-version', `${LANGUAGE_LABEL[r.language] || r.language} ${r.version}`),
          badge(WORD[r.status] || r.status, r.status === 'failed' ? 'danger' : r.status === 'installed' ? 'success' : ''));
        preview.append(row);
        if (r.error) preview.append(el('p', 'warning-note', r.error));
      }
    }, 'button primary', 'import');
    installButton = button; preview.append(button); syncPackActions();
  }

  async function load() {
    if (disposed) return;
    const request = ++loadGeneration;
    try {
      const state = await api.invoke('toolchain:overview', { refresh: false });
      if (!disposed && request === loadGeneration) renderPicks(state);
    } catch (error) {
      if (disposed || request !== loadGeneration) return;
      selectionReady = false;
      clear(picks); picks.append(el('p', 'warning-note', `실행 환경을 확인하지 못했습니다: ${error?.message || error}`),
        action('실행 환경 목록 다시 불러오기', load, 'button subtle compact', 'refresh'));
      total.textContent = ''; syncPackActions();
    }
  }
  const run = jobRunner(progress, onError, async () => {
    for (const key of ['pack', 'pack-install']) { const view = progress.get(key); if (view) view.box.hidden = true; }
    if (!disposed) syncPackActions();
  }, syncPackActions);
  const stopListening = listenChanges(() => load());
  syncPackActions();
  load();
  return () => { disposed = true; progress.dispose(); stopListening(); };
}

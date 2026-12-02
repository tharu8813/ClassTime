import { api, el, action, clear, badge, toast } from './dom.mjs';

// "실행 환경" section of the app settings dialog (docs/RUNTIME_DESIGN.md §4.1).
// Install / import / activate / verify / remove ClassTime's private Java, Python and .NET.
const PHASES = { download: '내려받는 중', 'verify-download': '해시 확인 중', extract: '압축 푸는 중', copy: '복사 중', smoke: '실행 확인 중', register: '등록 중', verify: '검사 중',
  'pack-archive': '공식 배포 파일 준비 중', 'pack-hash': '파일 목록 만드는 중', 'pack-compress': '압축하는 중', 'pack-write': '팩 파일 쓰는 중', 'pack-extract': '팩 푸는 중' };
const SOURCES = { download: '공식 배포본', import: '이 PC에서 복사', bundled: '설치 파일 포함', pack: '실행 환경 팩 (공식 배포본)', 'pack-folder': '실행 환경 팩 (출처 확인 불가)' };
const LANGUAGE_LABEL = { java: 'Java', python: 'Python', csharp: 'C#', c: 'C/C++' };
const REASONS = {
  'same-series': base => `이 PC의 ${base}와 같은 계열입니다.`,
  'nearest-series': base => `이 PC의 ${base}와 가장 가까운 고정 버전입니다.`,
  default: () => '이 PC에서 찾지 못해 기본 LTS 버전을 추천합니다.'
};
const mb = bytes => `${(bytes / 1_000_000).toFixed(bytes < 100_000_000 ? 1 : 0)}MB`;

export function renderRuntimeSettings(section, { onError = error => toast(error.message, 'error') } = {}) {
  const status = el('p', 'small-muted', '실행 환경을 확인하고 있습니다…');
  const body = el('div', 'runtime-list');
  section.append(el('p', 'small-muted', 'ClassTime은 PC의 PATH·레지스트리를 바꾸지 않고 전용 폴더에 Java·Python·.NET을 설치해 수업에서만 사용합니다. 인터넷은 "내려받기"를 누를 때만 사용합니다.'), status, body);
  const progress = new Map(); // language → { line, bar }
  let state = null, disposed = false;

  const unsubscribe = api?.onToolchainProgress?.(data => {
    const view = progress.get(data.language);
    if (!view) return;
    const percent = data.total ? Math.min(100, Math.round(100 * data.done / data.total)) : null;
    view.line.textContent = `${PHASES[data.phase] || data.phase}${percent !== null && data.total > 1 ? ` ${percent}% (${mb(data.done)} / ${mb(data.total)})` : ''}`;
    if (view.bar) view.bar.style.width = `${percent ?? 0}%`;
  }) || (() => {});

  const run = (language, task, success) => async () => {
    try {
      const card = progress.get(language);
      if (card) { card.box.hidden = false; card.line.textContent = '준비 중…'; }
      const result = await task();
      if (result && success) toast(success(result), 'success');
    } catch (error) {
      if (!/취소/.test(error.message || '')) onError(error); else toast('작업을 취소했습니다.', 'info');
    } finally { await load(false); }
  };

  function languageCard(info) {
    const card = el('section', 'runtime-card');
    const head = el('div', 'space-between');
    const title = el('strong', '', `${info.label} · ${info.product}`);
    head.append(title, info.active ? badge(`사용 중 ${info.active.version}`, 'success') : badge('설치 필요', 'danger'));
    card.append(head);
    if (info.active) card.append(el('p', 'small-muted', `${SOURCES[info.active.source] || '저장소'} · ${info.active.root}`));

    // Progress line (also shown while another window runs the job).
    const box = el('div', 'runtime-progress'), line = el('span', 'small-muted', info.busy ? '작업 진행 중…' : ''), track = el('div', 'progress-track'), bar = el('div', 'progress-value');
    track.append(bar); box.append(line, track, action('취소', () => api.invoke('toolchain:cancel', { language: info.language }), 'button subtle compact'));
    box.hidden = !info.busy;
    progress.set(info.language, { box, line, bar });
    card.append(box);

    // Recommended next step.
    const recommended = info.recommended && info.catalog.find(entry => entry.id === info.recommended.id);
    const primary = info.detected.find(item => item.primary && item.complete);
    if (recommended && !info.installed.some(item => item.source?.catalogId === recommended.id)) {
      card.append(el('p', 'small-muted', `추천: ${info.product} ${recommended.version} — ${REASONS[info.recommended.reason](info.recommended.basedOn)}`));
      const buttons = el('div', 'row-buttons');
      if (primary && !info.installed.some(item => item.source?.from === primary.root && item.version === primary.version)) {
        buttons.append(action(`이 PC의 ${info.label} ${primary.version} 복사해서 쓰기`, run(info.language,
          () => api.invoke('toolchain:import', { language: info.language, root: primary.root, version: primary.version }),
          record => `${info.label} ${record.version}을(를) ClassTime 전용으로 준비했습니다.`), 'button subtle'));
      }
      buttons.append(action(`${recommended.version} 내려받기 (${mb(recommended.size)})`, run(info.language,
        () => api.invoke('toolchain:install', { catalogId: recommended.id }),
        record => `${info.label} ${record.version} 설치를 마쳤습니다.`), 'button primary'));
      card.append(buttons);
    }

    // Installed toolchains.
    for (const item of info.installed) {
      const row = el('div', 'space-between runtime-row');
      const label = el('span', '', `${item.version} · ${SOURCES[item.source?.kind] || '알 수 없음'}${item.features?.tkinter ? ' · tkinter' : ''}${item.bytes ? ` · ${mb(item.bytes)}` : ''}`);
      const tools = el('div', 'row-buttons');
      if (!item.healthy) tools.append(badge('손상됨', 'danger'));
      if (item.healthy && info.active?.id !== item.id) tools.append(action('사용', run(info.language, () => api.invoke('toolchain:activate', { language: info.language, id: item.id }), () => `${info.label} ${item.version}을(를) 사용합니다.`), 'button subtle compact'));
      tools.append(action('검사', run(info.language, () => api.invoke('toolchain:verify', { id: item.id }).then(result => {
        if (!result.ok) throw new Error(`검사 실패: ${result.problems.join(' / ')}`);
        return result;
      }), () => `${info.label} ${item.version} 검사를 통과했습니다.`), 'button subtle compact'),
      action('제거', run(info.language, () => api.invoke('toolchain:remove', { id: item.id }), removed => removed ? `${info.label} ${item.version}을(를) 제거했습니다.` : null), 'button danger compact'));
      row.append(label, tools);
      card.append(row);
    }

    // Everything else: other pinned versions, other runtimes found on this PC, a hand-picked folder.
    const more = el('details', 'runtime-more');
    more.append(el('summary', '', '다른 버전·가져오기'));
    const pick = el('select', 'field-input');
    for (const entry of info.catalog) { const option = el('option', '', `${entry.version} (${mb(entry.size)}) · ${entry.license}`); option.value = entry.id; pick.append(option); }
    const downloadRow = el('div', 'row-buttons');
    downloadRow.append(pick, action('선택한 버전 내려받기', run(info.language, () => api.invoke('toolchain:install', { catalogId: pick.value }), record => `${info.label} ${record.version} 설치를 마쳤습니다.`), 'button subtle'));
    more.append(downloadRow);
    if (!info.detected.length) more.append(el('p', 'small-muted', `이 PC에서 ${info.label} 실행 환경을 찾지 못했습니다.`));
    for (const item of info.detected) {
      const row = el('div', 'space-between runtime-row');
      row.append(el('span', item.complete ? '' : 'small-muted', `${item.version || '버전 알 수 없음'}${item.primary ? ' (기본)' : ''} · ${item.root}${item.complete ? '' : ` — 사용할 수 없음: ${item.missing.join(', ')}`}`));
      if (item.complete) row.append(action('가져오기', run(info.language, () => api.invoke('toolchain:import', { language: info.language, root: item.root, version: item.version }), record => `${info.label} ${record.version}을(를) 가져왔습니다.`), 'button subtle compact'));
      more.append(row);
    }
    more.append(action('폴더 직접 선택…', run(info.language, () => api.invoke('toolchain:import-folder', { language: info.language }), record => record && `${info.label} ${record.version}을(를) 가져왔습니다.`), 'button subtle'));
    card.append(more);
    return card;
  }

  // R6: offline runtime packs (.ctpack) for computer rooms without internet.
  function packCard() {
    const card = el('section', 'runtime-card runtime-pack');
    card.append(el('h4', '', '실행 환경 팩 (인터넷 없는 PC용)'),
      el('p', 'small-muted', '인터넷이 되는 PC에서 설치한 실행 환경을 .ctpack 파일 하나로 묶어 USB로 옮깁니다. 공식 배포본은 받는 PC에서 이 앱의 카탈로그 해시로 다시 확인합니다. 팩 하나는 4GB(USB FAT32 한계)까지입니다.'));
    const box = el('div', 'runtime-progress'); box.hidden = true;
    const line = el('span', 'small-muted'), track = el('div', 'progress-track'), bar = el('div', 'progress-value');
    track.append(bar); box.append(line, track, action('취소', () => api.invoke('toolchain:cancel', { language: 'pack' }), 'button subtle compact'));
    progress.set('pack', { box, line, bar });
    const installed = state.languages.flatMap(info => info.installed.filter(item => item.healthy).map(item => ({ ...item, label: info.label })));
    const picks = el('div', 'runtime-pack-picks');
    for (const item of installed) {
      const label = el('label', 'run-config-check'), input = el('input'); input.type = 'checkbox'; input.value = item.id; input.checked = true;
      label.append(input, el('span', '', ` ${item.label} ${item.version} · ${SOURCES[item.source?.kind] || item.source?.kind || ''}${item.bytes ? ` · ${mb(item.bytes)}` : ''}`));
      picks.append(label);
    }
    const create = action('실행 환경 팩 만들기…', run('pack', async () => {
      const ids = [...picks.querySelectorAll('input:checked')].map(input => input.value);
      const made = await api.invoke('toolchain:pack-create', { ids });
      for (const note of made?.notes || []) toast(note, 'info');
      return made;
    }, made => made && `팩을 만들었습니다: ${made.path} (${mb(made.size)})`), 'button primary');
    create.disabled = !installed.length;
    const preview = el('div', 'runtime-pack-preview');
    const open = action('팩에서 설치…', async () => {
      try {
        const pack = await api.invoke('toolchain:pack-open');
        clear(preview); if (!pack) return;
        preview.append(el('p', '', `${pack.name} · ${mb(pack.size)}${pack.createdAt ? ` · ${new Date(pack.createdAt).toLocaleString()}` : ''}`));
        for (const m of pack.toolchains) {
          const row = el('div', 'runtime-row');
          row.append(el('span', '', `${LANGUAGE_LABEL[m.language] || m.language} ${m.version}`), badge(m.verified ? '공식 배포본 확인' : '출처 확인 불가', m.verified ? 'ok' : 'warn'));
          preview.append(row);
        }
        preview.append(action('이 팩 설치', run('pack', async () => {
          const outcome = await api.invoke('toolchain:pack-install', { token: pack.token });
          if (!outcome) return null;
          const word = { installed: '설치함', already: '이미 있음', skipped: '건너뜀', failed: '실패' };
          clear(preview);
          for (const r of outcome.results) preview.append(el('p', r.status === 'failed' ? 'warning-note' : 'small-muted', `${LANGUAGE_LABEL[r.language] || r.language} ${r.version}: ${word[r.status]}${r.error ? ` — ${r.error}` : ''}`));
          return outcome;
        }, outcome => outcome && `팩 설치를 마쳤습니다 (${outcome.results.filter(r => r.status === 'installed').length}개 설치)`), 'button primary'));
      } catch (error) { onError(error); }
    }, 'button subtle');
    card.append(installed.length ? picks : el('p', 'small-muted', '팩에 넣을 실행 환경이 없습니다. 먼저 위에서 설치하세요.'), el('div', 'row-buttons'), box, preview);
    card.querySelector('.row-buttons').append(create, open);
    return card;
  }

  async function load(refresh) {
    if (disposed) return;
    try {
      state = await api.invoke('toolchain:overview', { refresh });
      clear(body); progress.clear();
      status.textContent = `전용 저장소: ${state.storeRoot}`;
      for (const info of state.languages) body.append(languageCard(info));
      body.append(action('이 PC 다시 검색', () => load(true), 'button subtle'), packCard());
    } catch (error) {
      status.textContent = `실행 환경을 확인하지 못했습니다: ${error?.message || error}`;
    }
  }
  load(true);
  return () => { disposed = true; unsubscribe(); };
}

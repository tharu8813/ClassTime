import { api, el, action, clear, toast, confirmAction, createDialog, removeDialog } from './dom.mjs';
import { IDE_DEFAULTS, FONT_FAMILIES, EDITOR_LANGUAGES, EDITOR_LANGUAGE_LABELS, COLOR_KEYS, JAVA_ECLIPSE_COLORS, normalizeColor, readIdeSettings, writeIdeSettings, SHORTCUT_LABELS, shortcutIssues, validateShortcuts } from './ide-settings.mjs';
import { renderRuntimeSettings } from './runtime-settings.mjs';
import { renderDbCheck } from './db-check.mjs';
import { openStartupWizard } from './startup-wizard.mjs';
import { renderAiSettings } from './ai-settings.mjs';
import { renderUpdateSettings } from './update-settings.mjs';
import { openCloudAccountDialog } from './cloud-account.mjs';
import { skeletonText } from './skeleton.mjs';

let active = null;
function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB']; let v = n / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}
const toggleClass = (node, name, on) => node.classList?.toggle?.(name, on);
const SECTION_INFO = {
  general: '앱을 열었을 때 처음 보이는 화면을 고릅니다.',
  appearance: '화면 색, 언어별 편집기 모양, 자동완성을 조정합니다.',
  shortcuts: '편집기에서 쓰는 단축키입니다. Ctrl+S, Shift+F5처럼 입력하세요.',
  runtime: 'Java, Python, C#, C/C++ 실행 환경을 준비하고 오프라인 실습실용 팩을 관리합니다.',
  update: '새 버전을 확인하고 다운로드 및 설치 방법을 관리합니다.',
  database: '전국 대회와 같은 DB 설정인지 점검합니다.',
  ai: '서비스를 연결하고 도우미에서 쓸 기본 모델을 선택합니다.',
  storage: '파일 저장 대화상자의 시작 위치와 빌드 캐시를 관리합니다.',
  advanced: '앱 상태를 검사하고 저장된 설정과 로컬 데이터를 초기화합니다.'
};

// Search destinations only: never index credentials or dynamic provider data.
const SEARCH_TERMS = {
  // ClassTime 계정 has its own popup (cloud-account.mjs); 일반 keeps a button that opens it, so these words still lead there.
  general: '일반 시작 화면 최근 수업 워크스페이스 도움말 마법사 온보딩 ClassTime 계정 로그인 로그아웃 온라인 클라우드 연결 회원가입 비밀번호 이메일',
  appearance: '모양 테마 밝게 어둡게 고대비 강조색 화면 글자 크기 글꼴 폰트 font 편집기 모션 애니메이션 자동완성 줄 번호 탭 문법 색 미니맵',
  shortcuts: '단축키 키보드 충돌 기본값 ctrl f5',
  runtime: '실행 환경 런타임 설치 검사 다운로드 Java Python C# C C++ .NET GCC JDK 오프라인 팩 ctpack USB',
  database: '대회 DB 데이터베이스 SQL',
  ai: '클리오 AI 모델 서비스 연결',
  update: '업데이트 버전 다운로드 설치 취소 재시도 안정 베타',
  storage: '저장 위치 내보내기 폴더 빌드 캐시',
  advanced: '고급 진단 오류 로그 초기화 복원 기본값 데이터 무결성'
};
export function matchesSettingsSearch(key, query) {
  const terms = (SEARCH_TERMS[key] || '').toLocaleLowerCase();
  return String(query || '').trim().toLocaleLowerCase().split(/\s+/).every(word => terms.includes(word));
}

// One settings window for both apps. Changes stay in the form until [설정 저장]; runtime, DB,
// storage and diagnostics act immediately because they are actions, not preferences.
export function openAppSettings({ role = document.body.dataset.role || 'teacher', focus = null } = {}) {
  // The account is no longer a settings tab: older callers asking for it get the account popup.
  if (focus === 'account') return openCloudAccountDialog({ role });
  if (active?.isConnected) { if (focus) active.revealSettingsSection?.(focus); else active.focus(); return active; }
  const previous = document.activeElement, dialog = createDialog('app-settings-dialog settings-dialog', { label: '앱 설정' }); active = dialog;
  let cleaned = false, dirty = false, closePending = null;
  let disposeRuntime = () => {}, disposeUpdate = () => {}, disposeAi = () => {};
  const cleanup = () => { if (cleaned) return; cleaned = true; disposeRuntime(); disposeUpdate(); disposeAi(); if (active === dialog) active = null; removeDialog(dialog, previous); };
  const close = () => { dialog.close(); cleanup(); };
  const requestClose = () => {
    if (!dirty) { close(); return true; }
    if (closePending) return closePending;
    closePending = confirmAction('저장하지 않은 설정을 버릴까요?', '저장하지 않고 닫기', { detail: '이번에 바꾼 설정은 적용되지 않습니다.', warning: true }).then(confirmed => {
      if (confirmed && !cleaned) close();
      return confirmed;
    }).finally(() => { closePending = null; });
    return closePending;
  };
  const feedback = el('p', 'field-warning settings-feedback'); feedback.setAttribute('role', 'alert');
  const showError = error => { if (cleaned) return; feedback.textContent = error?.message || String(error); feedback.scrollIntoView?.({ block: 'nearest' }); };
  const settingAction = (label, handler, className, icon) => action(label, () => Promise.resolve().then(handler).catch(showError), className, icon);

  const header = el('header', 'settings-header'), titles = el('div', 'settings-titles');
  titles.append(el('h2', '', '앱 설정'), el('p', 'small-muted', role === 'student' ? 'ClassTime Student' : 'ClassTime Editor'));
  header.append(titles, settingAction('닫기', requestClose, 'button subtle compact', 'close'));
  const layout = el('div', 'settings-layout'), nav = el('nav', 'settings-nav'), content = el('div', 'settings-content');
  nav.setAttribute('aria-label', '설정 항목');
  layout.append(nav, content);
  const searchRow = el('div', 'settings-search-row');
  const search = el('input', 'field-input settings-search');
  search.type = 'search'; search.placeholder = '설정 검색 (예: 글꼴, Java, 단축키)';
  search.setAttribute('aria-label', '설정 검색');
  const searchStatus = el('span', 'small-muted settings-search-status');
  searchStatus.setAttribute('role', 'status');
  searchRow.append(search, searchStatus);
  dialog.append(header, searchRow, layout, feedback);

  const settings = readIdeSettings(), controls = new Map(), sections = new Map(), navButtons = new Map();
  const status = el('span', 'settings-status small-muted', '변경한 개인 설정은 [설정 저장]을 누르면 적용됩니다.');
  status.setAttribute('role', 'status');
  const footer = el('footer', 'settings-footer');
  let activeSection = 'general';
  const updateFooter = () => { footer.hidden = !dirty && !['general', 'appearance', 'shortcuts'].includes(activeSection); };
  const markDirty = () => { feedback.textContent = ''; dirty = true; updateFooter(); status.textContent = '저장하지 않은 변경 사항이 있습니다.'; toggleClass(status, 'pending', true); };
  function filterSettings() {
    let count = 0;
    for (const [key, button] of navButtons) {
      button.hidden = !matchesSettingsSearch(key, search.value);
      if (!button.hidden) count++;
    }
    searchStatus.textContent = search.value.trim() ? (count ? `${count}개 관련 항목 · 왼쪽에서 선택하세요.` : '검색 결과가 없습니다. 다른 단어를 입력하세요.') : '';
    if (count && navButtons.get(activeSection)?.hidden) {
      const first = [...navButtons].find(([, button]) => !button.hidden);
      if (first) setActive(first[0]);
    }
    if (!count) for (const section of sections.values()) section.hidden = true;
    else if (sections.get(activeSection)?.hidden) setActive(activeSection);
  }
  search.addEventListener('input', filterSettings);
  search.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Escape' && search.value) {
      event.preventDefault(); event.stopPropagation();
      search.value = ''; filterSettings();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const first = [...navButtons].find(([, button]) => !button.hidden);
      if (first) revealSection(sections.get(first[0]));
    }
  });
  function setActive(key) {
    activeSection = key;
    for (const [name, section] of sections) section.hidden = name !== key;
    content.scrollTop = 0;
    updateFooter();
    for (const [name, button] of navButtons) {
      toggleClass(button, 'active', name === key);
      if (name === key) button.setAttribute('aria-current', 'true');
      else button.removeAttribute?.('aria-current');
    }
    const button = navButtons.get(key);
    if (!button || typeof button.getBoundingClientRect !== 'function' || typeof nav.getBoundingClientRect !== 'function') return;
    const navBox = nav.getBoundingClientRect(), box = button.getBoundingClientRect();
    if (box.top < navBox.top || box.bottom > navBox.bottom) nav.scrollTop += box.top - navBox.top - 8;
    if (box.left < navBox.left || box.right > navBox.right) nav.scrollLeft += box.left - navBox.left - 8;
  }
  function revealSection(group) {
    for (const [key, section] of sections) if (section === group) {
      if (navButtons.get(key)?.hidden) { search.value = ''; filterSettings(); }
      setActive(key);
    }
    group.focus?.({ preventScroll: true });
  }
  dialog.revealSettingsSection = key => { if (sections.has(key)) revealSection(sections.get(key)); };
  function section(key, title, icon) {
    const group = el('section', `settings-section settings-${key}-section`);
    const heading = el('h3', '', title);
    heading.id = `settings-${key}`;
    group.tabIndex = -1;
    group.setAttribute('aria-labelledby', heading.id);
    const head = el('div', 'settings-section-head');
    head.append(heading);
    if (SECTION_INFO[key]) head.append(el('p', 'small-muted', SECTION_INFO[key]));
    if (['runtime', 'database', 'ai', 'update', 'storage', 'advanced'].includes(key)) head.append(el('p', 'small-muted', '이 항목의 관리 작업과 즉시 적용되는 설정은 개인 설정 저장과 별개입니다.'));
    group.append(head);
    content.append(group);
    const button = action(title, () => revealSection(group), 'button subtle settings-nav-button', icon);
    nav.append(button); navButtons.set(key, button);
    sections.set(key, group);
    return group;
  }
  const card = (parent, title) => { const box = el('div', 'settings-card'); if (title) box.append(el('h4', 'settings-card-title', title)); parent.append(box); return box; };
  // A row is a <label> so clicking the description focuses (or toggles) the control.
  function row(parent, label, hint, control) {
    const line = el('label', 'settings-row'), text = el('span', 'settings-row-text');
    text.append(el('span', 'settings-row-label', label));
    if (hint) text.append(el('span', 'settings-row-hint', hint));
    line.append(text, control);
    parent.append(line);
    return line;
  }
  function select(parent, key, label, hint, choices) {
    const input = el('select', 'field-input');
    for (const [value, title] of choices) { const option = el('option', '', title); option.value = value; input.append(option); }
    input.value = settings[key];
    input.addEventListener('change', markDirty);
    row(parent, label, hint, input); controls.set(key, input);
    return input;
  }
  // Segmented choice: a radio group of buttons. The control object mimics an input's value.
  function choice(parent, key, label, options, { swatch = false } = {}) {
    const group = el('div', `segmented settings-choice${swatch ? ' swatches' : ''}`);
    group.setAttribute('role', 'radiogroup'); group.setAttribute('aria-label', label);
    let value = settings[key];
    const buttons = new Map();
    const paint = () => { for (const [v, button] of buttons) { toggleClass(button, 'selected', v === value); button.setAttribute('aria-checked', String(v === value)); button.tabIndex = v === value ? 0 : -1; } };
    const choose = v => { if (value === v) return; value = v; paint(); markDirty(); onChange?.(); };
    for (const [index, [v, title]] of options.entries()) {
      const button = action(title, () => choose(v), `button compact segment${swatch ? ` swatch swatch-${v}` : ''}`);
      button.setAttribute('role', 'radio');
      button.addEventListener('keydown', event => {
        if (event.isComposing || event.keyCode === 229) return;
        const count = options.length;
        const next = { ArrowLeft: (index + count - 1) % count, ArrowUp: (index + count - 1) % count, ArrowRight: (index + 1) % count, ArrowDown: (index + 1) % count, Home: 0, End: count - 1 }[event.key];
        if (!Number.isInteger(next)) return;
        event.preventDefault(); event.stopPropagation();
        const target = options[next][0]; choose(target); buttons.get(target)?.focus();
      });
      buttons.set(v, button); group.append(button);
    }
    let onChange = null;
    const control = { get value() { return value; }, set value(v) { value = v; paint(); }, focus: () => buttons.get(value)?.focus(), onChange: fn => { onChange = fn; } };
    paint();
    const line = el('div', 'settings-row'), text = el('span', 'settings-row-text');
    text.append(el('span', 'settings-row-label', label));
    line.append(text, group); parent.append(line);
    controls.set(key, control);
    return control;
  }
  function toggle(parent, key, label, hint) {
    const input = el('input', 'settings-switch');
    input.type = 'checkbox'; input.checked = settings[key];
    input.setAttribute('role', 'switch');
    input.addEventListener('change', markDirty);
    row(parent, label, hint, input); controls.set(key, input);
  }

  // 일반
  const general = card(section('general', '일반', 'settings'));
  select(general, role === 'student' ? 'studentStart' : 'teacherStart', '앱 시작 화면', role === 'student' ? '앱을 열면 먼저 보이는 화면' : '워크스페이스 편집 또는 성적 관리 (성적 관리는 워크스페이스를 연 뒤 사용할 수 있습니다)', role === 'student'
    ? [['home', '학습 공간'], ['recent', '최근 수업 이어하기']]
    : [['workspace', '워크스페이스'], ['gradebook', '성적 관리']]);
  if (role === 'teacher' && !['workspace', 'gradebook'].includes(settings.teacherStart)) controls.get('teacherStart').value = 'workspace';
  if (globalThis.classtimeSettingsScope !== 'preview') {
    const guide = card(sections.get('general'), '도움말');
    guide.append(settingAction('실행 환경 준비', () => revealSection(sections.get('runtime')), 'button subtle compact', 'box'), settingAction('시작 마법사 다시 열기', async () => {
      if (await requestClose()) return openStartupWizard(role);
    }, 'button subtle compact', 'info'));
  }

  // ClassTime 계정 (docs/backend/AUTH_ARCHITECTURE.md) opens in its own popup; not in the teacher's student preview.
  if (globalThis.classtimeSettingsScope !== 'preview') {
    const accountCard = card(sections.get('general'), 'ClassTime 계정');
    accountCard.append(el('p', 'small-muted', '로그인·로그아웃과 서버 연결 상태는 별도 창에서 관리합니다. 제목 표시줄의 계정 버튼으로도 열 수 있습니다.'),
      settingAction('ClassTime 계정 열기', () => openCloudAccountDialog({ role }), 'button subtle compact', 'user'));
  }

  // 모양과 편집기
  const appearance = section('appearance', '모양과 편집기', 'code');
  const look = card(appearance, '화면');
  choice(look, 'theme', '테마', [['vs-dark', '어둡게'], ['vs', '밝게'], ['hc-black', '고대비']]);
  choice(look, 'accent', '강조색', [['blue', '파랑'], ['green', '초록'], ['orange', '주황']], { swatch: true });
  select(look, 'uiTextSize', '화면 글자 크기', '공통 UI 글자 크기입니다. 코드 편집기 글꼴은 아래에서 따로 설정합니다.', [['compact', '작게'], ['normal', '기본'], ['large', '크게']]);
  toggle(look, 'reducedMotion', '애니메이션 줄이기', '화면 전환과 알림 움직임을 끕니다.');
  const editor = card(appearance, '코드 편집기');
  const family = select(editor, 'fontFamily', '코드 글꼴', '설치되지 않은 글꼴은 Consolas로 표시합니다.', [['cascadia', 'Cascadia Code'], ['consolas', 'Consolas'], ['d2coding', 'D2Coding']]);
  const size = el('input', 'field-input settings-number');
  size.type = 'number'; size.min = 10; size.max = 32; size.step = 1; size.required = true; size.value = settings.fontSize;
  size.addEventListener('input', markDirty);
  row(editor, '글꼴 크기', '10~32', size); controls.set('fontSize', size);
  const preview = el('pre', 'settings-font-preview', 'int total = score + 10;  // 0O 1lI {}[]');
  preview.setAttribute('aria-hidden', 'true');
  const paintPreview = () => {
    if (!preview.style) return;
    preview.dataset.previewTheme = controls.get('theme').value;
    preview.style.fontFamily = FONT_FAMILIES[family.value] || FONT_FAMILIES.cascadia;
    const px = Number(size.value); preview.style.fontSize = `${px >= 10 && px <= 32 ? px : settings.fontSize}px`;
  };
  family.addEventListener('change', paintPreview); size.addEventListener('input', paintPreview); paintPreview();
  editor.append(preview);
  toggle(editor, 'autoIndent', '자동 들여쓰기', '줄을 바꾸면 들여쓰기를 이어 갑니다.');
  toggle(editor, 'lineNumbers', '줄 번호', '편집기 왼쪽에 줄 번호를 표시합니다.');
  toggle(editor, 'minimap', '미니맵', '편집기 오른쪽에 코드 전체 축소 화면을 표시합니다.');

  const langCard = card(appearance, '언어별 스타일');
  langCard.append(el('p', 'small-muted settings-lang-note', '글꼴·탭·문법 색은 언어마다 저장됩니다. 비운 문법 색은 Java에서는 Eclipse 기본 색(밝은/어두운 테마), 그 외 언어에서는 공통 테마 색을 따릅니다. C와 C++는 문법 색을 함께 씁니다.'));
  const styles = structuredClone(settings.languageStyles);
  for (const style of Object.values(styles)) if (style.lineHeight === 0) style.lineHeight = null;
  let langId = EDITOR_LANGUAGES[0];
  const langTabs = el('div', 'settings-language-tabs'), langPanel = el('div');
  langTabs.setAttribute('role', 'tablist');
  langTabs.setAttribute('aria-label', '편집 언어');
  langPanel.id = 'settings-language-panel';
  langPanel.setAttribute('role', 'tabpanel');
  const languageTabs = EDITOR_LANGUAGES.map((id, index) => {
    const tab = el('button', 'button subtle', EDITOR_LANGUAGE_LABELS[id]);
    tab.type = 'button';
    tab.id = `settings-language-${id}`;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', langPanel.id);
    tab.addEventListener('click', () => changeLanguage(id));
    tab.addEventListener('keydown', event => {
      const count = EDITOR_LANGUAGES.length;
      const next = { ArrowLeft: (index + count - 1) % count, ArrowRight: (index + 1) % count, Home: 0, End: count - 1 }[event.key];
      if (!Number.isInteger(next)) return;
      event.preventDefault();
      changeLanguage(EDITOR_LANGUAGES[next]);
      languageTabs[next].focus();
    });
    return tab;
  });
  langTabs.append(...languageTabs);
  langCard.append(langTabs, langPanel);
  const langFont = el('select', 'field-input');
  for (const [value, title] of [['inherit', '공통 글꼴'], ['cascadia', 'Cascadia Code'], ['consolas', 'Consolas'], ['d2coding', 'D2Coding']]) {
    const option = el('option', '', title); option.value = value; langFont.append(option);
  }
  row(langPanel, '이 언어 글꼴', '공통 글꼴을 그대로 쓰거나 이 언어만 바꿉니다.', langFont);
  const langSize = el('input', 'field-input settings-number');
  langSize.type = 'number'; langSize.min = 10; langSize.max = 32; langSize.placeholder = '공통';
  row(langPanel, '이 언어 글꼴 크기', '비우면 공통 크기를 씁니다. 10~32', langSize);
  const tabSize = el('select', 'field-input');
  for (const [value, title] of [['2', '2칸'], ['4', '4칸'], ['8', '8칸']]) { const option = el('option', '', title); option.value = value; tabSize.append(option); }
  row(langPanel, '탭 너비', '이 언어에서 Tab이 차지하는 칸', tabSize);
  const lineHeight = el('input', 'field-input settings-number');
  lineHeight.type = 'number'; lineHeight.min = 12; lineHeight.max = 48; lineHeight.placeholder = '자동';
  row(langPanel, '줄 간격', '비우면 글꼴에 맞춥니다. 12~48', lineHeight);
  const ligatures = el('input', 'settings-switch');
  ligatures.type = 'checkbox'; ligatures.setAttribute('role', 'switch');
  row(langPanel, '글자 묶음', '!= 와 => 같은 기호를 하나로 묶어 표시합니다.', ligatures);
  const colorLabels = { keyword: '키워드 색', string: '문자열 색', comment: '주석 색', number: '숫자 색' };
  const colorGrid = el('div', 'settings-color-grid'), colorInputs = {};
  for (const key of COLOR_KEYS) {
    const field = el('label', 'settings-color-field'), input = el('input', 'field-input');
    input.placeholder = '테마 기본'; input.spellcheck = false; input.maxLength = 7; input.setAttribute('aria-label', colorLabels[key]);
    field.append(el('span', 'settings-row-label', colorLabels[key]), input);
    colorInputs[key] = input; colorGrid.append(field);
    input.addEventListener('input', () => { writeColors(); markDirty(); paintLanguagePreview(); });
  }
  const langPreview = el('pre', 'settings-font-preview');
  langPreview.setAttribute('aria-hidden', 'true');
  langPanel.append(colorGrid, langPreview);
  const usesSharedColors = () => langId === 'c' || langId === 'cpp';
  const readOptionalNumber = input => input.validity?.badInput ? NaN : String(input.value).trim() === '' ? null : Number(input.value);
  function writeStyle() {
    const style = styles[langId];
    style.fontFamily = langFont.value;
    style.fontSize = readOptionalNumber(langSize);
    style.tabSize = Number(tabSize.value);
    style.lineHeight = readOptionalNumber(lineHeight) ?? null;
    style.fontLigatures = ligatures.checked;
  }
  function writeColors() {
    for (const id of (usesSharedColors() ? ['c', 'cpp'] : [langId])) for (const key of COLOR_KEYS) styles[id][key] = colorInputs[key].value.trim();
  }
  const previewColors = { 'vs-dark': { keyword: '#569cd6', string: '#ce9178', comment: '#6a9955', number: '#b5cea8' },
    vs: { keyword: '#0000ff', string: '#a31515', comment: '#008000', number: '#098658' },
    'hc-black': { keyword: '#569cd6', string: '#ce9178', comment: '#7ee787', number: '#b5cea8' } };
  function paintLanguagePreview() {
    if (!langPreview.replaceChildren && !langPreview.append) return;
    const style = styles[langId];
    const familyKey = style.fontFamily === 'inherit' ? family.value : style.fontFamily;
    if (langPreview.style) {
      langPreview.style.fontFamily = FONT_FAMILIES[familyKey] || FONT_FAMILIES.cascadia;
      const px = style.fontSize || Number(size.value);
      langPreview.style.fontSize = `${px >= 10 && px <= 32 ? px : settings.fontSize}px`;
      langPreview.style.fontLigatures = style.fontLigatures ? 'normal' : 'none';
      langPreview.style.lineHeight = style.lineHeight ? `${style.lineHeight}px` : '1.5';
    }
    clear(langPreview);
    const theme = controls.get('theme').value;
    langPreview.dataset.previewTheme = theme;
    const eclipse = langId === 'java' ? JAVA_ECLIPSE_COLORS[theme] : undefined;
    const fallback = eclipse || previewColors[theme] || previewColors['vs-dark'];
    const chosen = key => normalizeColor(usesSharedColors() ? (styles.cpp[key] || styles.c[key]) : style[key]) || fallback[key];
    const token = (text, key) => {
      const span = el('span', '', text);
      if (span.style) {
        span.style.color = chosen(key);
        if (key === 'keyword' && eclipse) span.style.fontWeight = eclipse.keywordStyle || 'normal';
      }
      return span;
    };
    langPreview.append(token('int', 'keyword'), el('span', '', ' total = '), token('10', 'number'), el('span', '', '; '), token('// 점수', 'comment'));
  }
  function paintLanguageFields() {
    languageTabs.forEach((tab, index) => {
      const selected = EDITOR_LANGUAGES[index] === langId;
      tab.tabIndex = selected ? 0 : -1;
      tab.setAttribute('aria-selected', String(selected));
      if (selected) langPanel.setAttribute('aria-labelledby', tab.id);
    });
    const style = styles[langId];
    langFont.value = style.fontFamily;
    langSize.value = style.fontSize == null ? '' : String(style.fontSize);
    tabSize.value = String(style.tabSize);
    lineHeight.value = style.lineHeight == null ? '' : String(style.lineHeight);
    ligatures.checked = style.fontLigatures !== false;
    for (const key of COLOR_KEYS) colorInputs[key].value = usesSharedColors() ? (styles.cpp[key] || styles.c[key] || '') : (style[key] || '');
    paintLanguagePreview();
  }
  function changeLanguage(id) {
    if (langId === id) return;
    writeStyle();
    writeColors();
    langId = id;
    paintLanguageFields();
  }
  for (const input of [langFont, tabSize]) input.addEventListener('change', () => { writeStyle(); markDirty(); paintLanguagePreview(); });
  ligatures.addEventListener('change', () => { writeStyle(); markDirty(); paintLanguagePreview(); });
  for (const input of [langSize, lineHeight]) input.addEventListener('input', () => { writeStyle(); markDirty(); paintLanguagePreview(); });
  family.addEventListener('change', paintLanguagePreview); size.addEventListener('input', paintLanguagePreview);
  controls.get('theme').onChange(() => { paintPreview(); paintLanguagePreview(); });
  paintLanguageFields();

  const completion = card(appearance, '자동완성');
  toggle(completion, 'completion', '자동완성 제안', '끄면 모든 언어의 제안이 멈춥니다.');
  const prefs = structuredClone(settings.completionOptions);
  const optionSwitch = (label, hint, key) => {
    const input = el('input', 'settings-switch');
    input.type = 'checkbox'; input.checked = key.includes('.') ? prefs.languages[key.split('.')[1]] : prefs[key];
    input.setAttribute('role', 'switch');
    input.addEventListener('change', () => {
      if (key.startsWith('languages.')) prefs.languages[key.slice(10)] = input.checked; else prefs[key] = input.checked;
      markDirty();
    });
    row(completion, label, hint, input);
  };
  optionSwitch('코드 조각', 'for, main처럼 자주 쓰는 틀을 제안합니다.', 'snippets');
  optionSwitch('키워드', '언어의 예약어를 제안합니다.', 'keywords');
  optionSwitch('문서 안 이름', '이 파일에 적힌 이름도 제안합니다.', 'wordBased');
  optionSwitch('점(.) 입력 시 제안', '점 뒤에서 함수와 필드를 제안합니다.', 'triggerCharacters');
  optionSwitch('매개변수 힌트', '괄호 안에서 인수 설명을 보여 줍니다.', 'parameterHints');
  const accept = el('select', 'field-input');
  for (const [value, title] of [['on', '엔터로 선택'], ['smart', '필요할 때만'], ['off', '사용 안 함']]) { const option = el('option', '', title); option.value = value; accept.append(option); }
  accept.value = prefs.acceptOnEnter; accept.addEventListener('change', () => { prefs.acceptOnEnter = accept.value; markDirty(); });
  row(completion, '엔터 키', '제안이 열려 있을 때 Enter의 동작', accept);
  const selection = el('select', 'field-input');
  for (const [value, title] of [['recentlyUsed', '최근 항목'], ['recentlyUsedByPrefix', '앞글자별 최근 항목'], ['first', '목록의 첫 항목']]) { const option = el('option', '', title); option.value = value; selection.append(option); }
  selection.value = prefs.selection; selection.addEventListener('change', () => { prefs.selection = selection.value; markDirty(); });
  row(completion, '제안 순서', '목록에서 먼저 가리킬 항목', selection);
  const delay = el('input', 'field-input settings-number');
  delay.type = 'number'; delay.min = 0; delay.max = 2000; delay.step = 1; delay.required = true; delay.value = prefs.delay;
  delay.addEventListener('input', () => { prefs.delay = Number(delay.value); markDirty(); });
  row(completion, '제안 지연', '입력을 멈춘 뒤 제안이 뜨기까지. 0~2000ms', delay);
  for (const id of EDITOR_LANGUAGES) optionSwitch(`${EDITOR_LANGUAGE_LABELS[id]} 자동완성`, '이 언어의 제안만 켜거나 끕니다.', `languages.${id}`);

  // 편집기 단축키
  const shortcuts = section('shortcuts', '편집기 단축키', 'key'), shortcutCard = card(shortcuts), shortcutGrid = el('div', 'settings-shortcuts'), shortcutFields = new Map();
  shortcutCard.append(shortcutGrid);
  const bindings = () => Object.fromEntries([...shortcutFields].map(([key, field]) => [key, field.input.value.trim()]));
  const shortcutSummary = el('p', 'small-muted'); shortcutSummary.setAttribute('role', 'status');
  shortcutCard.append(shortcutSummary);
  function showShortcutIssues() {
    const issues = shortcutIssues(bindings());
    const count = Object.keys(issues).length;
    shortcutSummary.textContent = count ? `확인이 필요한 단축키 ${count}개. 충돌을 해결한 뒤 저장하세요.` : '단축키 충돌 없음';
    for (const [key, field] of shortcutFields) {
      field.warning.textContent = issues[key] || '';
      field.warning.hidden = !issues[key];
      field.input.setAttribute('aria-invalid', String(Boolean(issues[key])));
    }
  }
  for (const [key, title] of Object.entries(SHORTCUT_LABELS)) {
    const wrap = el('label', 'field settings-shortcut'), input = el('input', 'field-input settings-kbd');
    input.value = settings.shortcuts[key]; input.spellcheck = false;
    const warning = el('span', 'field-warning');
    warning.hidden = true;
    warning.id = `settings-shortcut-${key}`;
    input.setAttribute('aria-describedby', warning.id);
    input.addEventListener('input', () => { markDirty(); showShortcutIssues(); });
    wrap.append(el('span', 'field-label', title), input, warning);
    shortcutFields.set(key, { input, warning });
    shortcutGrid.append(wrap);
  }
  const shortcutTools = el('div', 'row-buttons');
  shortcutTools.append(settingAction('단축키 기본값으로', () => {
    for (const [key, field] of shortcutFields) field.input.value = IDE_DEFAULTS.shortcuts[key];
    showShortcutIssues(); markDirty();
  }, 'button subtle compact', 'refresh'));
  shortcutCard.append(shortcutTools);
  showShortcutIssues();

  // 실행 환경 · 대회 DB (their own cards)
  const runtime = section('runtime', '실행 환경', 'box');
  disposeRuntime = renderRuntimeSettings(runtime, { onError: showError });
  const competitionDb = section('database', '대회 DB 환경', 'database');
  renderDbCheck(competitionDb);
  // 클리오 AI (docs/AI_ASSIST.md): sign-in, model and effort level, applied right away.
  disposeAi = renderAiSettings(section('ai', '클리오 AI', 'sparkle'), { onError: showError, role });
  // 업데이트 (docs/AI_UPDATE_ROADMAP.md): version, channel, automatic download and install.
  disposeUpdate = renderUpdateSettings(section('update', '업데이트', 'refresh'), { onError: showError });

  // 저장 위치
  const storage = section('storage', '저장 위치', 'folder'), places = card(storage, '폴더');
  const info = el('dl', 'settings-info');
  const infoRow = label => { const value = el('dd', 'settings-path'); value.append(skeletonText('확인하고 있습니다…', 'long')); info.append(el('dt', '', label), value); return value; };
  const exportPath = infoRow('기본 내보내기 폴더'), dataPath = infoRow('앱 데이터 (설정·기록)');
  const storageWarning = el('p', 'warning-note'); storageWarning.hidden = true;
  const showStorage = result => {
    exportPath.textContent = result.saveDirectory || '시스템 기본값 (문서 폴더)';
    dataPath.textContent = result.userData;
    storageWarning.textContent = result.configWarning || ''; storageWarning.hidden = !result.configWarning;
  };
  api.invoke('settings:storage').then(showStorage).catch(error => { dataPath.textContent = error.message; });
  const folderButtons = el('div', 'row-buttons');
  folderButtons.append(settingAction('기본 내보내기 폴더 선택', async () => { const result = await api.invoke('settings:save-folder'); if (result) showStorage(result); }, 'button subtle compact', 'folderOpen'),
    settingAction('내보내기 폴더 기본값 복원', async () => showStorage(await api.invoke('settings:save-folder', { reset: true })), 'button subtle compact', 'refresh'));
  places.append(info, storageWarning, folderButtons,
    el('p', 'small-muted', '새 파일을 저장할 때 처음 열리는 폴더이며 이 PC의 모든 프로필에 공통입니다. 이미 만든 수업·워크스페이스 파일은 옮기지 않습니다.'));
  const cache = card(storage, '빌드 캐시'), cacheLine = el('div', 'space-between settings-cache');
  const cacheText = el('span', 'settings-cache-size');
  cacheText.append(skeletonText('빌드 캐시 크기를 확인하고 있습니다…'));
  const cacheLabel = result => `빌드 캐시 ${formatBytes(result.bytes)}`;
  let cacheCleared = false;
  api.invoke('run:cache-size')
    .then(cacheLabel, () => '빌드 캐시 크기를 확인할 수 없습니다.')
    .then(label => { if (!cacheCleared) cacheText.textContent = label; });
  cacheLine.append(cacheText, settingAction('빌드 캐시 비우기', async () => {
    const result = await api.invoke('run:cache-clear');
    cacheCleared = true;
    cacheText.textContent = cacheLabel(result);
    toast('빌드 캐시를 비웠습니다.', 'success');
  }, 'button subtle compact', 'trash'));
  cache.append(cacheLine, el('p', 'small-muted', '비운 뒤 처음 실행할 때 다시 컴파일하므로 조금 느릴 수 있습니다. 작성한 코드와 진도는 그대로입니다.'));

  // 고급
  const advanced = section('advanced', '고급', 'terminal'), tools = card(advanced, '진단');
  const diagnostic = el('pre', 'terminal settings-diagnostic', '검사 결과와 최근 오류 로그가 여기에 표시됩니다.');
  const diagnosticButtons = el('div', 'row-buttons');
  diagnosticButtons.append(settingAction('실행 환경·오류 로그 확인', async () => { diagnostic.textContent = JSON.stringify(await api.invoke('settings:diagnostics'), null, 2); }, 'button subtle compact', 'info'),
    settingAction('데이터 무결성 검사', async () => { const result = await api.invoke('settings:check-data'); diagnostic.textContent = result.message; }, 'button subtle compact', 'checkCircle'));
  tools.append(diagnosticButtons, diagnostic);
  const danger = card(advanced, '초기화');
  const addReset = (host, label, detail, button) => {
    const line = el('div', 'settings-row settings-reset-row'), copy = el('div', 'settings-row-text');
    copy.append(el('span', 'settings-row-label', label), el('span', 'settings-row-hint', detail));
    line.append(copy, button);
    host.append(line);
  };
  addReset(danger, '현재 프로필의 개인 설정', '현재 프로필의 테마, 편집기, 단축키와 패널 배치를 기본값으로 복원합니다.',
    settingAction('개인 화면·편집기 설정 초기화', async () => {
      if (!await confirmAction('현재 프로필의 개인 설정을 초기화할까요?', '개인 설정 초기화', {
        detail: '화면·편집기·단축키와 패널 배치를 기본값으로 되돌립니다.', warning: true })) return;
      writeIdeSettings(IDE_DEFAULTS); close(); toast('개인 설정을 초기화했습니다.', 'success');
    }, 'button subtle compact', 'refresh'));
  let resetting = false;
  const reset = async id => {
    if (resetting) return;
    resetting = true;
    try {
      if (dirty && !await confirmAction('저장하지 않은 설정을 버리고 초기화할까요?', '초기화 계속', { warning: true })) return;
      await api.invoke('settings:reset', id);
    } finally { resetting = false; }
  };
  api.invoke('settings:reset-options').then(options => {
    if (cleaned || !options.length) return;
    for (const { id, label, detail } of options) {
      const button = settingAction('초기화', () => reset(id), 'button subtle compact');
      button.setAttribute('aria-label', `${label} 초기화`);
      addReset(danger, label, detail, button);
    }
    const full = card(advanced, '완전 초기화');
    toggleClass(full, 'settings-reset-danger', true);
    addReset(full, '모든 초기화 항목을 한 번에 적용',
      '위 항목을 모두 초기화하고 앱을 다시 시작합니다. 직접 저장한 수업·워크스페이스·제출 파일과 외부 DB는 보존됩니다.',
      settingAction('완전 초기화', () => reset('all'), 'button danger compact', 'trash'));
  }).catch(showError);

  const footerButtons = el('div', 'row-buttons');
  footerButtons.append(settingAction('취소', requestClose, 'button subtle'), settingAction('설정 저장', () => {
    const fontSize = Number(controls.get('fontSize').value);
    if (!Number.isInteger(fontSize) || fontSize < 10 || fontSize > 32) { revealSection(sections.get('appearance')); controls.get('fontSize').focus(); throw new Error('글꼴 크기는 10~32 사이 정수로 입력하세요.'); }
    writeStyle(); writeColors();
    for (const id of EDITOR_LANGUAGES) {
      const style = styles[id];
      const showLanguage = () => { langId = id; paintLanguageFields(); revealSection(sections.get('appearance')); };
      if (style.fontSize != null && (!Number.isInteger(style.fontSize) || style.fontSize < 10 || style.fontSize > 32)) { showLanguage(); langSize.focus(); throw new Error(`${EDITOR_LANGUAGE_LABELS[id]} 글꼴 크기는 비우거나 10~32 사이 정수로 입력하세요.`); }
      if (style.lineHeight != null && (!Number.isInteger(style.lineHeight) || style.lineHeight < 12 || style.lineHeight > 48)) { showLanguage(); lineHeight.focus(); throw new Error(`${EDITOR_LANGUAGE_LABELS[id]} 줄 간격은 비우거나 12~48 사이 정수로 입력하세요.`); }
      for (const key of COLOR_KEYS) if (style[key] && !normalizeColor(style[key])) { showLanguage(); colorInputs[key].focus(); throw new Error(`${EDITOR_LANGUAGE_LABELS[id]} ${colorLabels[key]}은 #RGB 또는 #RRGGBB 형식이어야 합니다.`); }
      for (const key of COLOR_KEYS) style[key] = normalizeColor(style[key]);
    }
    const delayValue = Number(delay.value);
    if (String(delay.value).trim() === '' || delay.validity?.badInput || !Number.isInteger(delayValue) || delayValue < 0 || delayValue > 2000) { revealSection(sections.get('appearance')); delay.focus(); throw new Error('제안 지연은 0~2000 사이 정수로 입력하세요.'); }
    const next = readIdeSettings();
    for (const [key, input] of controls) next[key] = input.type === 'checkbox' ? input.checked : key === 'fontSize' ? fontSize : input.value;
    next.languageStyles = styles;
    next.completionOptions = { ...prefs, enabled: next.completion, delay: delayValue };
    showShortcutIssues();
    try { next.shortcuts = validateShortcuts(bindings()); } catch (error) { revealSection(sections.get('shortcuts')); const first = Object.keys(shortcutIssues(bindings()))[0]; shortcutFields.get(first)?.input.focus(); throw error; }
    writeIdeSettings(next); dirty = false; close(); toast('설정을 저장했습니다.', 'success');
  }, 'button primary', 'save'));
  footer.append(status, footerButtons);
  dialog.append(footer);
  dialog.addEventListener('keydown', event => event.stopPropagation());
  dialog.addEventListener('close', cleanup);
  dialog.addEventListener('cancel', event => { event.preventDefault(); Promise.resolve(requestClose()).catch(showError); });
  document.body.append(dialog);
  dialog.showModal();
  if (sections.has(focus)) {
    revealSection(sections.get(focus));
  } else setActive('general');
  return dialog;
}

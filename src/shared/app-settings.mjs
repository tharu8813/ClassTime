import { api, el, action, labeled, toast } from './dom.mjs';
import { IDE_DEFAULTS, readIdeSettings, writeIdeSettings, SHORTCUT_LABELS, shortcutIssues, validateShortcuts } from './ide-settings.mjs';
import { renderRuntimeSettings } from './runtime-settings.mjs';
import { renderDbCheck } from './db-check.mjs';

let active = null;
function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB']; let v = n / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}
export function openAppSettings({ role = document.body.dataset.role || 'teacher', focus = null } = {}) {
  if (active?.isConnected) { active.focus(); return active; }
  const previous = document.activeElement, dialog = el('dialog', 'app-settings-dialog settings-dialog'); active = dialog;
  let cleaned = false;
  let disposeRuntime = () => {};
  const cleanup = () => { if (cleaned) return; cleaned = true; disposeRuntime(); dialog.remove(); if (active === dialog) active = null; if (previous?.isConnected) previous.focus(); };
  const close = () => { dialog.close(); cleanup(); };
  dialog.setAttribute('aria-label', '앱 설정');
  const feedback = el('p', 'field-warning settings-feedback'); feedback.setAttribute('role', 'alert');
  const settingAction = (label, handler, className, icon) => action(label, () => Promise.resolve().then(handler).catch(error => {
    feedback.textContent = error.message || String(error); feedback.scrollIntoView?.({ block: 'nearest' });
  }), className, icon);
  const header = el('header', 'space-between settings-header');
  header.append(el('h2', '', '앱 설정'), settingAction('닫기', close, 'button subtle', 'close'));
  const layout = el('div', 'settings-layout'), nav = el('nav', 'settings-nav'), content = el('div', 'settings-content');
  nav.setAttribute('aria-label', '설정 항목');
  layout.append(nav, content);
  dialog.append(header, layout, feedback);
  const settings = readIdeSettings(), controls = new Map(), sections = new Map();
  function revealSection(group) {
    group.scrollIntoView?.({ block: 'start' });
    group.focus?.({ preventScroll: true });
  }
  function section(key, title, icon) {
    const group = el('section', 'settings-section');
    const heading = el('h3', '', title);
    heading.id = `settings-${key}`;
    group.tabIndex = -1;
    group.setAttribute('aria-labelledby', heading.id);
    group.append(heading);
    content.append(group);
    nav.append(action(title, () => revealSection(group), 'button subtle settings-nav-button', icon));
    sections.set(key, group);
    return group;
  }
  const general = section('general', '일반', 'settings');
  function select(group, key, label, choices) {
    const field = el('label', 'field'); field.append(el('span', 'field-label', label)); const input = el('select', 'field-input');
    for (const [value, title] of choices) { const option = el('option', '', title); option.value = value; input.append(option); }
    input.value = settings[key]; field.append(input); group.append(field); controls.set(key, input);
  }
  select(general, role === 'student' ? 'studentStart' : 'teacherStart', '앱 시작 화면', role === 'student'
    ? [['home', '학습 공간'], ['recent', '최근 수업 이어하기']]
    : [['workspace', '워크스페이스'], ['gradebook', '공식 성적']]);
  if (role === 'teacher' && !['workspace', 'gradebook'].includes(settings.teacherStart)) controls.get('teacherStart').value = 'workspace';
  const appearance = section('appearance', '모양과 편집기', 'code');
  appearance.classList?.add('settings-appearance');
  select(appearance, 'theme', '테마', [['vs-dark', '어두운 테마'], ['vs', '밝은 테마'], ['hc-black', '고대비 테마']]);
  select(appearance, 'accent', '강조색', [['blue', '파랑'], ['green', '초록'], ['orange', '주황']]);
  select(appearance, 'fontFamily', '코드 글꼴', [['cascadia', 'Cascadia Code'], ['consolas', 'Consolas'], ['d2coding', 'D2Coding']]);
  appearance.append(el('p', 'small-muted', '설치되지 않은 글꼴은 Consolas 또는 시스템 고정폭 글꼴로 표시합니다. 고대비 테마에서는 전용 강조색을 유지합니다.'));
  const font = labeled('글꼴 크기', settings.fontSize); font.input.type = 'number'; font.input.min = 10; font.input.max = 32; appearance.append(font.wrap); controls.set('fontSize', font.input);
  for (const [key, title] of [['autoIndent', '자동 들여쓰기'], ['completion', '자동완성 제안'], ['minimap', '미니맵'], ['lineNumbers', '줄 번호'], ['reducedMotion', '애니메이션 줄이기']]) {
    const field = labeled(title); field.input.type = 'checkbox'; field.input.checked = settings[key]; appearance.append(field.wrap); controls.set(key, field.input);
  }
  const shortcuts = section('shortcuts', '편집기 단축키', 'key'), shortcutFields = new Map();
  const bindings = () => Object.fromEntries([...shortcutFields].map(([key, field]) => [key, field.input.value.trim()]));
  function showShortcutIssues() {
    const issues = shortcutIssues(bindings());
    for (const [key, field] of shortcutFields) {
      field.warning.textContent = issues[key] || '';
      field.warning.hidden = !issues[key];
      field.input.setAttribute('aria-invalid', String(Boolean(issues[key])));
    }
  }
  for (const [key, title] of Object.entries(SHORTCUT_LABELS)) {
    const field = labeled(title, settings.shortcuts[key]);
    const warning = el('span', 'field-warning');
    warning.hidden = true;
    warning.id = `settings-shortcut-${key}`;
    field.input.setAttribute('aria-describedby', warning.id);
    field.input.addEventListener('input', showShortcutIssues);
    field.wrap.append(warning);
    shortcutFields.set(key, { input: field.input, warning });
    shortcuts.append(field.wrap);
  }
  const runtime = section('runtime', '실행 환경', 'box');
  disposeRuntime = renderRuntimeSettings(runtime, { onError: error => { feedback.textContent = error.message || String(error); feedback.scrollIntoView?.({ block: 'nearest' }); } });
  const competitionDb = section('database', '대회 DB 환경', 'database');
  renderDbCheck(competitionDb);
  const storage = section('storage', '저장 위치', 'folder'), storageText = el('p', 'small-muted', '저장 위치를 확인하고 있습니다…'); storage.append(storageText);
  const showStorage = info => { storageText.textContent = `학습·설정 데이터: ${info.userData}\n기본 내보내기 폴더: ${info.saveDirectory || '시스템 기본값'}${info.configWarning ? '\n' + info.configWarning : ''}`; };
  api.invoke('settings:storage').then(showStorage).catch(error => { storageText.textContent = error.message; });
  storage.append(settingAction('기본 내보내기 폴더 선택', async () => { const result = await api.invoke('settings:save-folder'); if (result) showStorage(result); }, 'button subtle'),
    settingAction('내보내기 폴더 기본값 복원', async () => showStorage(await api.invoke('settings:save-folder', { reset: true })), 'button subtle'),
    el('p', 'small-muted', '새 파일 저장 대화상자의 시작 위치이며 이 앱의 모든 프로필에 공통으로 적용됩니다. 기존 학습 DB와 백업은 이동하지 않습니다. 백업 위치는 백업 기능에서 선택하세요.'));
  const cacheText = el('p', 'small-muted', '빌드 캐시 크기를 확인하고 있습니다…');
  const cacheLabel = info => `빌드 캐시 ${formatBytes(info.bytes)}`;
  let cacheCleared = false;
  api.invoke('run:cache-size')
    .then(cacheLabel, () => '빌드 캐시 크기를 확인할 수 없습니다.')
    .then(label => { if (!cacheCleared) cacheText.textContent = label; });
  storage.append(cacheText, settingAction('빌드 캐시 비우기', async () => {
    const result = await api.invoke('run:cache-clear');
    cacheCleared = true;
    cacheText.textContent = cacheLabel(result);
    toast('빌드 캐시를 비웠습니다.', 'success');
  }, 'button subtle'), el('p', 'small-muted', '빌드 캐시를 비운 뒤 처음 실행할 때 프로그램을 다시 컴파일합니다. 작성한 코드와 진도는 보관됩니다.'));
  const advanced = section('advanced', '고급', 'terminal'), diagnostic = el('pre', 'terminal settings-diagnostic', '검사 결과와 최근 오류 로그가 여기에 표시됩니다.');
  advanced.append(settingAction('실행 환경·오류 로그 확인', async () => { diagnostic.textContent = JSON.stringify(await api.invoke('settings:diagnostics'), null, 2); }, 'button subtle'),
    settingAction('데이터 무결성 검사', async () => { const result = await api.invoke('settings:check-data'); diagnostic.textContent = result.message; }, 'button subtle'), diagnostic);
  const actions = el('footer', 'row-buttons settings-footer');
  actions.append(settingAction('설정 저장', () => {
    const fontSize = Number(controls.get('fontSize').value);
    if (!Number.isInteger(fontSize) || fontSize < 10 || fontSize > 32) { controls.get('fontSize').focus(); throw new Error('글꼴 크기는 10~32 사이 정수로 입력하세요.'); }
    const next = readIdeSettings();
    for (const [key, input] of controls) next[key] = input.type === 'checkbox' ? input.checked : key === 'fontSize' ? fontSize : input.value;
    showShortcutIssues();
    next.shortcuts = validateShortcuts(bindings());
    writeIdeSettings(next); close(); toast('설정을 저장했습니다.', 'success');
  }, 'button primary', 'save'), settingAction('개인 화면·편집기 설정 초기화', () => {
    if (!confirm('현재 프로필의 화면·편집기·단축키 설정을 초기화할까요? 코드·진도·성적과 저장 위치는 유지합니다.')) return;
    writeIdeSettings(IDE_DEFAULTS); close(); toast('개인 설정을 초기화했습니다.', 'success');
  }, 'button subtle'));
  dialog.append(actions);
  dialog.addEventListener('close', cleanup);
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  document.body.append(dialog);
  dialog.showModal();
  if (sections.has(focus)) revealSection(sections.get(focus));
  return dialog;
}

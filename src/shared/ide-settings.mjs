export const IDE_DEFAULTS = Object.freeze({ theme: 'vs-dark', uiTextSize: 'normal', fontSize: 14, minimap: false, lineNumbers: true,
  fontFamily: 'cascadia', accent: 'blue', autoIndent: true, completion: true, teacherStart: 'workspace', studentStart: 'home',
  panelSide: 'left', descriptionView: 'split', reducedMotion: false, sidebarWidth: 285, aiPanelWidth: 380, statementWidth: null, outputHeight: 210, testsPaneWidth: 420,
  sidebarCollapsed: false, panelCollapsed: false, activePanelTab: 'console', activeView: 'explorer',
  languageStyles: null, completionOptions: null,
  shortcuts: { save: 'Ctrl+S', run: 'F5', stop: 'Shift+F5', check: 'Ctrl+Enter', format: 'Ctrl+Shift+F', nextFile: 'Ctrl+Tab', palette: 'Ctrl+Shift+P' } });
export const PANEL_TABS = Object.freeze(['console', 'problems', 'tests', 'diagnostics']);
export const SIDE_VIEWS = Object.freeze(['explorer', 'properties', 'tests', 'run']);
// The teacher's gradebook adds its own side views; keep them in the saved-layout vocabulary.
const GRADEBOOK_VIEWS = Object.freeze(['dashboard', 'students', 'submissions', 'stats']);
// 강의 운영 pages (online lecture) and the authoring 배포 view: kept across restarts like the others.
const TEACHER_EXTRA_VIEWS = Object.freeze(['distribute', 'online-publish', 'online-students', 'online-live', 'online-grading', 'online-gradebook', 'online-notices']);
export const FONT_FAMILIES = Object.freeze({ cascadia: 'Cascadia Code, Consolas, monospace', consolas: 'Consolas, monospace', d2coding: 'D2Coding, Consolas, monospace' });
export const EDITOR_LANGUAGES = Object.freeze(['java', 'python', 'c', 'cpp', 'csharp']);
export const EDITOR_LANGUAGE_LABELS = Object.freeze({ java: 'Java', python: 'Python', c: 'C', cpp: 'C++', csharp: 'C#' });
export const COLOR_KEYS = Object.freeze(['keyword', 'string', 'comment', 'number']);
// Eclipse JDT default syntax colors (JavaUIPreferenceInitializer and e4-dark_jdt_syntaxhighlighting.css).
// An empty user color follows the current theme instead of persisting a fixed light/dark color.
export const JAVA_ECLIPSE_COLORS = Object.freeze({
  vs: Object.freeze({ keyword: '#7f0055', string: '#2a00ff', comment: '#3f7f5f', number: '#000000',
    doc: '#3f5fbf', identifier: '#000000', delimiter: '#000000', bracket: '#000000', annotation: '#646464', keywordStyle: 'bold' }),
  'vs-dark': Object.freeze({ keyword: '#cc6c1d', string: '#17c6a3', comment: '#808080', number: '#6897bb',
    doc: '#808080', identifier: '#d9e8f7', delimiter: '#e6e6fa', bracket: '#f9faf4', annotation: '#a0a0a0', keywordStyle: '' })
});
const COLOR_PATTERN = /^#(?:[0-9a-f]{6})$/i;
const SHORT_COLOR = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i;
export function normalizeColor(value) {
  const text = String(value ?? '').trim();
  const short = text.match(SHORT_COLOR);
  const expanded = short ? `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}` : text;
  return COLOR_PATTERN.test(expanded) ? expanded.toLowerCase() : '';
}
export function defaultLanguageStyle() {
  return { fontFamily: 'inherit', fontSize: null, tabSize: 4, fontLigatures: true, lineHeight: 0, keyword: '', string: '', comment: '', number: '' };
}
export function defaultCompletionOptions() {
  return { enabled: true, snippets: true, keywords: true, wordBased: true, triggerCharacters: true, parameterHints: true,
    acceptOnEnter: 'on', delay: 80, selection: 'recentlyUsed', languages: Object.fromEntries(EDITOR_LANGUAGES.map(id => [id, true])) };
}
export function normalizeLanguageStyles(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return Object.fromEntries(EDITOR_LANGUAGES.map(id => {
    const style = source[id] && typeof source[id] === 'object' ? source[id] : {};
    const fontSize = Number.isInteger(style.fontSize) && style.fontSize >= 10 && style.fontSize <= 32 ? style.fontSize : null;
    const lineHeight = Number.isInteger(style.lineHeight) && style.lineHeight >= 12 && style.lineHeight <= 48 ? style.lineHeight : 0;
    return [id, { fontFamily: style.fontFamily === 'inherit' || !Object.hasOwn(FONT_FAMILIES, style.fontFamily) ? 'inherit' : style.fontFamily,
      fontSize, tabSize: [2, 4, 8].includes(style.tabSize) ? style.tabSize : 4, fontLigatures: style.fontLigatures !== false, lineHeight,
      keyword: normalizeColor(style.keyword), string: normalizeColor(style.string), comment: normalizeColor(style.comment), number: normalizeColor(style.number) }];
  }));
}
export function normalizeCompletionOptions(settings) {
  const raw = settings?.completionOptions && typeof settings.completionOptions === 'object' ? settings.completionOptions : {};
  const enabled = settings?.completion === false || raw.enabled === false ? false : true;
  const languages = Object.fromEntries(EDITOR_LANGUAGES.map(id => [id, raw.languages?.[id] !== false]));
  return { enabled, snippets: raw.snippets !== false, keywords: raw.keywords !== false, wordBased: raw.wordBased !== false,
    triggerCharacters: raw.triggerCharacters !== false, parameterHints: raw.parameterHints !== false,
    acceptOnEnter: ['on', 'smart', 'off'].includes(raw.acceptOnEnter) ? raw.acceptOnEnter : 'on',
    delay: Number.isInteger(raw.delay) && raw.delay >= 0 && raw.delay <= 2000 ? raw.delay : 80,
    selection: ['first', 'recentlyUsed', 'recentlyUsedByPrefix'].includes(raw.selection) ? raw.selection : 'recentlyUsed', languages };
}
export function completionEnabled(settings, language) {
  if (!settings || settings.completion === false || settings.completionOptions?.enabled === false) return false;
  if (language && settings.completionOptions?.languages?.[language] === false) return false;
  return true;
}
export const SHORTCUT_LABELS = Object.freeze({ save: '저장', run: '실행', stop: '중지', check: '정답 확인',
  format: '코드 정리', nextFile: '파일 탭 전환', palette: '명령 팔레트' });
const SHORTCUT_PATTERN = /^(?:(?:Ctrl|Shift|Alt)\+)*(?:[A-Z]|F(?:[1-9]|1[0-2])|Enter|Tab)$/;
// Modifiers are sorted so Ctrl+Shift+F and Shift+Ctrl+F count as the same binding.
export function canonicalShortcut(value) {
  const parts = String(value).split('+');
  return [...parts.slice(0, -1).sort(), parts.at(-1)].join('+');
}
// One message per action, so the settings form can mark every side of a conflict
// instead of only the field the user just edited.
export function shortcutIssues(shortcuts) {
  const issues = {}, byBinding = new Map();
  for (const key of Object.keys(IDE_DEFAULTS.shortcuts)) {
    const value = shortcuts[key];
    if (typeof value !== 'string' || !SHORTCUT_PATTERN.test(value)) {
      issues[key] = '단축키는 Ctrl+S, Shift+F5 같은 형식으로 입력하세요.';
      continue;
    }
    const canonical = canonicalShortcut(value);
    byBinding.set(canonical, [...(byBinding.get(canonical) || []), key]);
    if (key !== 'format' && canonical === 'Ctrl+Shift+F') issues[key] = 'Ctrl+Shift+F는 코드 정리용으로 예약되어 있습니다.';
  }
  for (const [binding, keys] of byBinding) {
    if (keys.length < 2) continue;
    for (const key of keys) {
      const others = keys.filter(other => other !== key).map(other => SHORTCUT_LABELS[other] || other);
      issues[key] = `${binding} 단축키가 다른 동작(${others.join(', ')})과 충돌합니다.`;
    }
  }
  return issues;
}
export function validateShortcuts(shortcuts) {
  const issues = shortcutIssues(shortcuts);
  for (const key of Object.keys(IDE_DEFAULTS.shortcuts)) {
    if (issues[key]) throw new Error(`${SHORTCUT_LABELS[key] || key} 단축키: ${issues[key]}`);
  }
  return shortcuts;
}
// Window-level shortcut matching for commands that live outside Monaco (palette, panels).
export function matchesShortcut(event, binding) {
  if (!event || event.isComposing || event.keyCode === 229 || event.defaultPrevented || typeof binding !== 'string' || !SHORTCUT_PATTERN.test(binding)) return false;
  const parts = binding.split('+'), key = parts.at(-1), modifiers = new Set(parts.slice(0, -1));
  if (Boolean(event.ctrlKey || event.metaKey) !== modifiers.has('Ctrl')) return false;
  if (Boolean(event.shiftKey) !== modifiers.has('Shift')) return false;
  if (Boolean(event.altKey) !== modifiers.has('Alt')) return false;
  const pressed = String(event.key || '');
  return key.length === 1 ? pressed.toUpperCase() === key : pressed === key;
}
export function readIdeSettings(storage = globalThis.localStorage) {
  try {
    const s = JSON.parse(storage.getItem(`classtime.ide.${globalThis.classtimeSettingsScope || 'teacher'}`) || '{}');
    return normalizeIdeSettings(s);
  } catch { return normalizeIdeSettings({}); }
}
export function normalizeIdeSettings(s = {}) {
  if (!s || typeof s !== 'object') s = {};
  let shortcuts; try { shortcuts = validateShortcuts({ ...IDE_DEFAULTS.shortcuts, ...s.shortcuts }); } catch { shortcuts = { ...IDE_DEFAULTS.shortcuts }; }
  const completionOptions = normalizeCompletionOptions(s);
  return { ...IDE_DEFAULTS, shortcuts, theme: ['vs-dark', 'vs', 'hc-black'].includes(s.theme) ? s.theme : IDE_DEFAULTS.theme,
    uiTextSize: ['compact', 'normal', 'large'].includes(s.uiTextSize) ? s.uiTextSize : 'normal',
    fontSize: Number.isInteger(s.fontSize) && s.fontSize >= 10 && s.fontSize <= 32 ? s.fontSize : 14,
    fontFamily: Object.hasOwn(FONT_FAMILIES, s.fontFamily) ? s.fontFamily : 'cascadia',
    accent: ['blue', 'green', 'orange'].includes(s.accent) ? s.accent : 'blue', autoIndent: s.autoIndent !== false,
    completion: completionOptions.enabled, completionOptions, languageStyles: normalizeLanguageStyles(s.languageStyles),
    teacherStart: ['workspace', 'gradebook'].includes(s.teacherStart) ? s.teacherStart : 'workspace',
    studentStart: s.studentStart === 'recent' ? 'recent' : 'home',
    minimap: s.minimap === true, lineNumbers: s.lineNumbers !== false,
    panelSide: s.panelSide === 'right' ? 'right' : 'left', descriptionView: s.descriptionView === 'tabs' ? 'tabs' : 'split',
    reducedMotion: s.reducedMotion === true,
    sidebarWidth: Number.isFinite(s.sidebarWidth) ? Math.max(180, Math.min(620, s.sidebarWidth)) : 285,
    aiPanelWidth: Number.isFinite(s.aiPanelWidth) ? Math.max(280, Math.min(640, s.aiPanelWidth)) : 380,
    statementWidth: Number.isFinite(s.statementWidth) ? Math.max(25, Math.min(70, s.statementWidth)) : null,
    outputHeight: Number.isFinite(s.outputHeight) ? Math.max(90, Math.min(640, s.outputHeight)) : 210,
    testsPaneWidth: Number.isFinite(s.testsPaneWidth) ? Math.max(280, Math.min(720, s.testsPaneWidth)) : 420,
    sidebarCollapsed: s.sidebarCollapsed === true, panelCollapsed: s.panelCollapsed === true,
    activePanelTab: [...PANEL_TABS, 'database'].includes(s.activePanelTab) ? s.activePanelTab : 'console',
    activeView: [...SIDE_VIEWS, 'project', 'workspace', 'packs', ...GRADEBOOK_VIEWS, ...TEACHER_EXTRA_VIEWS].includes(s.activeView) ? s.activeView : 'explorer' };
}
export function writeIdeSettings(settings) {
  const normalized = normalizeIdeSettings(settings), scope = globalThis.classtimeSettingsScope || 'teacher';
  localStorage.setItem(`classtime.ide.${scope}`, JSON.stringify(normalized));
  applyIdeChrome(normalized);
  if (typeof CustomEvent === 'function') globalThis.window?.dispatchEvent?.(new CustomEvent('classtime:settings', { detail: { scope, settings: normalized } }));
}
export function watchIdeSettings(callback) {
  const target = globalThis.window, scope = globalThis.classtimeSettingsScope || 'teacher';
  const listener = event => { if (event.detail?.scope === scope) callback(event.detail.settings); };
  target?.addEventListener?.('classtime:settings', listener);
  return () => target?.removeEventListener?.('classtime:settings', listener);
}
// Themes and motion are document-wide so Monaco and the surrounding IDE chrome stay in step.
export function applyIdeChrome(settings) {
  const root = globalThis.document?.documentElement;
  if (!root?.dataset) return;
  root.dataset.reducedMotion = String(settings.reducedMotion);
  root.dataset.theme = settings.theme === 'vs' ? 'light' : settings.theme === 'hc-black' ? 'contrast' : 'dark';
  root.dataset.accent = settings.accent || 'blue';
  root.dataset.uiTextSize = ['compact', 'normal', 'large'].includes(settings.uiTextSize) ? settings.uiTextSize : 'normal';
  syncWindowChrome();
}

// Windows caption buttons (title bar overlay) follow the theme's title bar colours.
const hex = value => {
  const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(value) || [];
  if (m.length) return '#' + m.slice(1, 4).map(n => Number(n).toString(16).padStart(2, '0')).join('');
  return /^#[0-9a-f]{6}$/i.test(value.trim()) ? value.trim() : null;
};
let lastChrome = '';
export function syncWindowChrome() {
  const api = globalThis.classTime;
  if (!api?.invoke || typeof getComputedStyle !== 'function' || !document.documentElement) return;
  const probe = document.createElement('div');
  const running = !!document.querySelector?.('.ide.is-running');
  probe.style.cssText = running
    ? 'position:absolute;visibility:hidden;background:var(--accent);color:var(--accent-text)'
    : 'position:absolute;visibility:hidden;background:var(--titlebar);color:var(--text)';
  document.documentElement.append(probe);
  const style = getComputedStyle(probe), color = hex(style.backgroundColor), symbolColor = hex(style.color);
  probe.remove();
  if (!color || !symbolColor || lastChrome === color + symbolColor) return;
  lastChrome = color + symbolColor;
  api.invoke('window:chrome', { color, symbolColor }).catch(() => {});
}

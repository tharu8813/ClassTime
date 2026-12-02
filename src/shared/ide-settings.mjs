export const IDE_DEFAULTS = Object.freeze({ theme: 'vs-dark', fontSize: 14, minimap: false, lineNumbers: true,
  fontFamily: 'cascadia', accent: 'blue', autoIndent: true, completion: true, teacherStart: 'workspace', studentStart: 'home',
  panelSide: 'left', descriptionView: 'split', reducedMotion: false, sidebarWidth: 285, outputHeight: 210,
  sidebarCollapsed: false, panelCollapsed: false, activePanelTab: 'console', activeView: 'explorer',
  shortcuts: { save: 'Ctrl+S', run: 'F5', stop: 'Shift+F5', check: 'Ctrl+Enter', format: 'Ctrl+Shift+F', nextFile: 'Ctrl+Tab', palette: 'Ctrl+Shift+P' } });
export const PANEL_TABS = Object.freeze(['console', 'problems', 'tests', 'diagnostics']);
export const SIDE_VIEWS = Object.freeze(['explorer', 'properties', 'tests', 'run']);
export const FONT_FAMILIES = Object.freeze({ cascadia: 'Cascadia Code, Consolas, monospace', consolas: 'Consolas, monospace', d2coding: 'D2Coding, Consolas, monospace' });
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
  if (!event || typeof binding !== 'string' || !SHORTCUT_PATTERN.test(binding)) return false;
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
  return { ...IDE_DEFAULTS, shortcuts, theme: ['vs-dark', 'vs', 'hc-black'].includes(s.theme) ? s.theme : IDE_DEFAULTS.theme,
    fontSize: Number.isInteger(s.fontSize) && s.fontSize >= 10 && s.fontSize <= 32 ? s.fontSize : 14,
    fontFamily: Object.hasOwn(FONT_FAMILIES, s.fontFamily) ? s.fontFamily : 'cascadia',
    accent: ['blue', 'green', 'orange'].includes(s.accent) ? s.accent : 'blue', autoIndent: s.autoIndent !== false, completion: s.completion !== false,
    teacherStart: ['workspace', 'edit', 'gradebook', 'results'].includes(s.teacherStart) ? s.teacherStart : 'workspace',
    studentStart: s.studentStart === 'recent' ? 'recent' : 'home',
    minimap: s.minimap === true, lineNumbers: s.lineNumbers !== false,
    panelSide: s.panelSide === 'right' ? 'right' : 'left', descriptionView: s.descriptionView === 'tabs' ? 'tabs' : 'split',
    reducedMotion: s.reducedMotion === true,
    sidebarWidth: Number.isFinite(s.sidebarWidth) ? Math.max(180, Math.min(620, s.sidebarWidth)) : 285,
    outputHeight: Number.isFinite(s.outputHeight) ? Math.max(90, Math.min(640, s.outputHeight)) : 210,
    sidebarCollapsed: s.sidebarCollapsed === true, panelCollapsed: s.panelCollapsed === true,
    activePanelTab: [...PANEL_TABS, 'database'].includes(s.activePanelTab) ? s.activePanelTab : 'console',
    activeView: [...SIDE_VIEWS, 'project'].includes(s.activeView) ? s.activeView : 'explorer' };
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
  syncWindowChrome();
  root.dataset.accent = settings.accent || 'blue';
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
  probe.style.cssText = 'position:absolute;visibility:hidden;background:var(--titlebar);color:var(--text)';
  document.documentElement.append(probe);
  const style = getComputedStyle(probe), color = hex(style.backgroundColor), symbolColor = hex(style.color);
  probe.remove();
  if (!color || !symbolColor || lastChrome === color + symbolColor) return;
  lastChrome = color + symbolColor;
  api.invoke('window:chrome', { color, symbolColor }).catch(() => {});
}

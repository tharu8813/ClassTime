export const IDE_DEFAULTS = Object.freeze({ theme: 'vs-dark', fontSize: 14, minimap: false, lineNumbers: true,
  panelSide: 'left', descriptionView: 'split', reducedMotion: false, sidebarWidth: 285, outputHeight: 210,
  sidebarCollapsed: false, panelCollapsed: false, activePanelTab: 'console', activeView: 'explorer',
  shortcuts: { save: 'Ctrl+S', run: 'F5', stop: 'Shift+F5', check: 'Ctrl+Enter', format: 'Ctrl+Shift+F', nextFile: 'Ctrl+Tab', palette: 'Ctrl+Shift+P' } });
export const PANEL_TABS = Object.freeze(['console', 'problems', 'tests', 'diagnostics']);
export const SIDE_VIEWS = Object.freeze(['explorer', 'properties', 'tests', 'run']);
export function validateShortcuts(shortcuts) {
  const seen = new Set();
  for (const key of Object.keys(IDE_DEFAULTS.shortcuts)) {
    const value = shortcuts[key];
    if (typeof value !== 'string' || !/^(?:(?:Ctrl|Shift|Alt)\+)*(?:[A-Z]|F(?:[1-9]|1[0-2])|Enter|Tab)$/.test(value)) throw new Error('단축키는 Ctrl+S, Shift+F5 같은 형식으로 입력하세요.');
    const parts = value.split('+'), canonical = [...parts.slice(0, -1).sort(), parts.at(-1)].join('+');
    if (seen.has(canonical)) throw new Error('단축키가 다른 동작과 충돌합니다.'); seen.add(canonical);
    if (key !== 'format' && canonical === 'Ctrl+Shift+F') throw new Error('Ctrl+Shift+F는 코드 정리용으로 예약되어 있습니다.');
  }
  return shortcuts;
}
export function readIdeSettings(storage = globalThis.localStorage) {
  try {
    const s = JSON.parse(storage.getItem(`classtime.ide.${globalThis.classtimeSettingsScope || 'teacher'}`) || '{}');
    let shortcuts; try { shortcuts = validateShortcuts({ ...IDE_DEFAULTS.shortcuts, ...s.shortcuts }); } catch { shortcuts = { ...IDE_DEFAULTS.shortcuts }; }
    return { ...IDE_DEFAULTS, shortcuts, theme: ['vs-dark', 'vs', 'hc-black'].includes(s.theme) ? s.theme : IDE_DEFAULTS.theme,
      fontSize: Number.isInteger(s.fontSize) && s.fontSize >= 10 && s.fontSize <= 32 ? s.fontSize : 14,
      minimap: s.minimap === true, lineNumbers: s.lineNumbers !== false,
      panelSide: s.panelSide === 'right' ? 'right' : 'left', descriptionView: s.descriptionView === 'tabs' ? 'tabs' : 'split',
      reducedMotion: s.reducedMotion === true,
      sidebarWidth: Number.isFinite(s.sidebarWidth) ? Math.max(180, Math.min(620, s.sidebarWidth)) : 285,
      outputHeight: Number.isFinite(s.outputHeight) ? Math.max(90, Math.min(640, s.outputHeight)) : 210,
      sidebarCollapsed: s.sidebarCollapsed === true, panelCollapsed: s.panelCollapsed === true,
      activePanelTab: PANEL_TABS.includes(s.activePanelTab) ? s.activePanelTab : 'console',
      activeView: SIDE_VIEWS.includes(s.activeView) ? s.activeView : 'explorer' };
  } catch { return { ...IDE_DEFAULTS, shortcuts: { ...IDE_DEFAULTS.shortcuts } }; }
}
export function writeIdeSettings(settings) {
  localStorage.setItem(`classtime.ide.${globalThis.classtimeSettingsScope || 'teacher'}`, JSON.stringify(settings));
  applyIdeChrome(settings);
}
// Themes and motion are document-wide so Monaco and the surrounding IDE chrome stay in step.
export function applyIdeChrome(settings) {
  const root = globalThis.document?.documentElement;
  if (!root?.dataset) return;
  root.dataset.reducedMotion = String(settings.reducedMotion);
  root.dataset.theme = settings.theme === 'vs' ? 'light' : settings.theme === 'hc-black' ? 'contrast' : 'dark';
}

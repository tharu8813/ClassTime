// Start-screen tabs shared by Student and Editor: online (account, lectures) and offline (files on this PC).
// Same look as the online lecture manager's tabs (.cloud-manager-tab in styles/teacher-rework.css).
import { el } from './dom.mjs';
import { svgIcon } from './icons.mjs';

export const START_MODES = Object.freeze([
  { id: 'online', label: '온라인', icon: 'cloud' },
  { id: 'offline', label: '이 PC (오프라인)', icon: 'folderOpen' }
]);

// The screen is rebuilt after a change, so a keyboard change moves focus to the new tab once it exists.
let focusAfterRender = false;

/** A tablist under the start-screen title. onChange(id) runs only when another tab is chosen. */
export function renderStartModeTabs({ value, onChange, label = '시작 화면 보기' }) {
  const bar = el('div', 'cloud-manager-tabs start-mode-tabs');
  bar.setAttribute('role', 'tablist');
  bar.setAttribute('aria-label', label);
  const buttons = START_MODES.map(mode => {
    const button = el('button', `cloud-manager-tab start-mode-tab${mode.id === value ? ' active' : ''}`);
    button.type = 'button';
    button.dataset.mode = mode.id;
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', String(mode.id === value));
    button.tabIndex = mode.id === value ? 0 : -1;
    button.append(svgIcon(mode.icon), el('span', '', mode.label));
    button.addEventListener('click', () => { if (mode.id !== value) onChange(mode.id); });
    return button;
  });
  // Arrow keys move between the two tabs (WAI-ARIA tabs pattern).
  bar.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const index = buttons.findIndex(button => button.dataset.mode === value);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
      : (index + (event.key === 'ArrowRight' ? 1 : buttons.length - 1)) % buttons.length;
    if (buttons[next].dataset.mode === value) return;
    focusAfterRender = true;
    onChange(buttons[next].dataset.mode);
  });
  bar.append(...buttons);
  if (focusAfterRender) {
    focusAfterRender = false;
    queueMicrotask(() => buttons.find(button => button.dataset.mode === value)?.focus());
  }
  return bar;
}

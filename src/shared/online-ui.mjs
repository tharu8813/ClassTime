// Shared building blocks for every online-lecture screen (Student and Editor).
// One dialog frame (fixed title, tabs and footer, only the body scrolls), one pill, one "더 보기" menu,
// one list/empty/loading look. Behaviour and data stay in the screens that use them.
import { el, action, clear, createDialog } from './dom.mjs';
import { svgIcon } from './icons.mjs';

// The status helpers return short tone names; the stylesheet knows these four colours.
const TONE_CLASS = Object.freeze({ ok: 'success', success: 'success', err: 'danger', error: 'danger', danger: 'danger', warn: 'warn', warning: 'warn', info: 'blue', blue: 'blue' });

export function pill(text, tone = '', icon = '') {
  const node = el('span', `pill online-pill${TONE_CLASS[tone] ? ` ${TONE_CLASS[tone]}` : ''}`);
  if (tone) node.setAttribute('data-tone', tone);
  if (icon) node.append(svgIcon(icon, 'online-pill-icon'));
  node.append(el('span', '', text));
  return node;
}

export function field(labelText, input, hint = '') {
  const wrap = el('label', 'field');
  wrap.append(el('span', 'field-label', labelText), input);
  if (hint) wrap.append(el('span', 'small-muted online-field-hint', hint));
  return wrap;
}

export function select(options, value, onChange, label) {
  const node = el('select', 'field-input');
  node.setAttribute('aria-label', label);
  for (const [v, text] of options) {
    const option = el('option', '', text);
    option.value = v;
    if (v === value) option.selected = true;
    node.append(option);
  }
  node.value = value;
  node.addEventListener('change', () => onChange(node.value));
  return node;
}

// A short row of mutually exclusive choices (filters, 공개/숨김). value null = nothing known yet.
export function segmented(options, value, onChange, label, { disabled = false } = {}) {
  const group = el('div', 'online-segmented');
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', label);
  for (const [v, text] of options) {
    const button = action(text, () => { if (v !== value) return onChange(v); return undefined; }, 'online-segment');
    button.setAttribute('aria-pressed', String(v === value));
    button.disabled = disabled;
    group.append(button);
  }
  return group;
}

/** Secondary row actions under one keyboard-reachable disclosure. Empty entries are skipped. */
export function moreMenu(label, buttons) {
  const list = buttons.filter(Boolean);
  const more = el('details', 'cloud-row-more');
  const summary = el('summary', 'button subtle compact', '더 보기');
  summary.setAttribute('aria-label', label);
  const menu = el('div', 'cloud-row-more-menu');
  menu.append(...list);
  more.append(summary, menu);
  menu.addEventListener('click', () => { more.open = false; });
  more.addEventListener('focusout', event => { if (!more.contains?.(event.relatedTarget)) more.open = false; });
  more.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !more.open) return;
    event.preventDefault?.(); event.stopPropagation?.();
    more.open = false; summary.focus?.();
  });
  // A menu near the bottom of a scrolling list opens upwards instead of being cut off.
  more.addEventListener('toggle', () => {
    if (!more.open || !menu.getBoundingClientRect) return;
    menu.classList?.remove('is-up');
    const limit = (more.closest?.('.online-dialog-body')?.getBoundingClientRect().bottom) ?? globalThis.innerHeight;
    if (menu.getBoundingClientRect().bottom > limit) menu.classList?.add('is-up');
  });
  return more;
}

export function emptyState(title, detail = '', ...actions) {
  const box = el('div', 'online-empty');
  box.append(el('strong', '', title));
  if (detail) box.append(el('p', 'small-muted', detail));
  const buttons = actions.filter(Boolean);
  if (buttons.length) { const row = el('div', 'row-buttons'); row.append(...buttons); box.append(row); }
  return box;
}

export function loadingState(text = '불러오는 중…') {
  const box = el('div', 'online-empty online-loading');
  box.setAttribute('role', 'status');
  const spinner = el('span', 'online-spinner'); spinner.setAttribute('aria-hidden', 'true');
  box.append(spinner, el('p', 'small-muted', text));
  return box;
}

/** A titled block inside a dialog body. `tools` sit at the right end of the title line. */
export function section(title, { detail = '', tools = [], className = '' } = {}) {
  const node = el('section', `online-section${className ? ` ${className}` : ''}`);
  const head = el('div', 'online-section-head');
  const text = el('div', 'online-section-title');
  text.append(el('h3', '', title));
  if (detail) text.append(el('p', 'small-muted', detail));
  head.append(text);
  const list = tools.filter(Boolean);
  if (list.length) { const row = el('div', 'row-buttons'); row.append(...list); head.append(row); }
  node.append(head);
  return node;
}

export function table(headers, { label = '' } = {}) {
  const wrap = el('div', 'gradebook-table-wrap online-table'), node = el('table', 'gradebook-table'), body = el('tbody');
  if (label) node.setAttribute('aria-label', label);
  const head = el('thead'), row = el('tr');
  for (const item of headers) {
    const cell = el('th', '', typeof item === 'string' ? item : '');
    if (item && typeof item !== 'string') cell.append(item);
    cell.setAttribute('scope', 'col');
    row.append(cell);
  }
  head.append(row); node.append(head, body); wrap.append(node);
  return { wrap, body };
}

/**
 * The frame of every online dialog.
 * setTabs([[id, label]], activeId, onSelect) · setFooter({ start, status, buttons }) · showError(title, message) · clearError()
 */
export function createOnlineDialog({ id, title, subtitle = '', className = '', compact = false, form = false, host = null } = {}) {
  // host: the same frame drawn as a page inside the window (강의 운영) instead of a modal dialog.
  const dialog = host
    ? el('section', `online-page${className ? ` ${className}` : ''}`)
    : createDialog(`app-settings-dialog online-dialog${compact ? ' is-compact' : ''}${className ? ` ${className}` : ''}`, { labelledBy: id });
  if (host) dialog.setAttribute('aria-labelledby', id);
  const shell = el(form ? 'form' : 'div', 'online-dialog-shell');
  const header = el('header', 'online-dialog-head');
  const heading = el('h2', '', title); heading.id = id;
  const lead = el('p', 'small-muted', subtitle); lead.hidden = !subtitle;
  header.append(heading, lead);
  const tabs = el('div', 'cloud-publish-tabs online-dialog-tabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', `${title} 화면`);
  tabs.hidden = true;
  const error = el('div', 'online-alert');
  error.setAttribute('role', 'alert');
  error.hidden = true;
  const body = el('div', 'online-dialog-body');
  const footer = el('footer', 'online-dialog-foot');
  shell.append(header, tabs, error, body, footer);
  dialog.append(shell);

  function setTabs(items, active, onSelect, { disabled = false } = {}) {
    const hadFocus = document.activeElement?.getAttribute?.('role') === 'tab' && tabs.contains?.(document.activeElement);
    clear(tabs);
    tabs.hidden = false;
    const buttons = items.map(([tabId, label]) => {
      const button = action(label, () => { if (tabId !== active) return onSelect(tabId); return undefined; }, 'online-tab');
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', String(tabId === active));
      button.tabIndex = tabId === active ? 0 : -1;
      button.disabled = disabled;
      tabs.append(button);
      return button;
    });
    tabs.onkeydown = event => {
      if (disabled || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const index = items.findIndex(([tabId]) => tabId === active);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
        : (index + (event.key === 'ArrowRight' ? 1 : items.length - 1)) % items.length;
      if (items[next][0] !== active) onSelect(items[next][0]);
    };
    if (hadFocus) buttons.find(button => button.getAttribute('aria-selected') === 'true')?.focus?.();
  }

  function setFooter({ start = [], status = '', buttons = [] } = {}) {
    clear(footer);
    const left = el('div', 'online-dialog-foot-start');
    left.append(...start.filter(Boolean));
    if (status) { const line = el('span', 'small-muted', status); line.setAttribute('role', 'status'); left.append(line); }
    const right = el('div', 'row-buttons');
    const shown = buttons.filter(Boolean);
    // A lone close button is the only thing to press, so it keeps its outline in every dialog.
    if (shown.length === 1) shown[0].classList?.remove?.('subtle');
    right.append(...shown);
    footer.append(left, right);
    // A page has no close button: an empty footer would only be a blank bar.
    footer.hidden = Boolean(host) && !(left.children || left.childNodes || []).length && !shown.length;
  }

  return {
    dialog, shell, header, heading, lead, tabs, alert: error, body, footer, setTabs, setFooter, embedded: Boolean(host),
    /** For a view opened from a tab (one student, one submission): it has its own way back in the footer. */
    hideTabs() { clear(tabs); tabs.hidden = true; },
    showError(errorTitle, message) {
      clear(error);
      const text = el('div', '');
      text.append(el('strong', '', errorTitle), el('p', '', message || ''));
      error.append(svgIcon('warning'), text);
      error.hidden = false;
    },
    clearError() { clear(error); error.hidden = true; },
    open() {
      if (host) { host.append(dialog); return; }
      document.body.append(dialog);
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.open = true;
    }
  };
}

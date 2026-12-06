import { el, showError, iconButton, restorePopupFocus } from './dom.mjs';
import { svgIcon } from './icons.mjs';

// Commands may depend on live workspace state, not only the state when menus were built.
export function isCommandDisabled(command) {
  return typeof command.disabled === 'function' ? !!command.disabled() : command.disabled === true;
}

const scopes = [
  { prefix: '', label: '전체' },
  { prefix: '>', label: '명령' },
  { prefix: '@', label: '파일' },
  { prefix: '~', label: '최근 실행' }
];

function score(command, term) {
  const label = command.label.toLowerCase();
  const haystack = [label, command.group, command.shortcut, ...(command.keywords || [])].filter(Boolean).join(' ').toLowerCase();
  if (label === term) return 0;
  if (label.startsWith(term) || label.split(/[\\/]/).at(-1).startsWith(term)) return 1;
  if (label.includes(term)) return 2;
  if (haystack.includes(term)) return 3;
  let position = 0;
  for (const character of term) {
    position = label.indexOf(character, position);
    if (position < 0) return -1;
    position += 1;
  }
  return 8;
}

const RECENT_KEY = 'classtime.palette.recent';
const RECENT_LIMIT = 8;
// Recently used commands come first while nothing is typed, so repeat work is one Enter away.
function readRecent(storage = globalThis.localStorage) {
  try {
    const list = JSON.parse(storage?.getItem(RECENT_KEY) || '[]');
    return Array.isArray(list) ? list.filter(id => typeof id === 'string').slice(0, RECENT_LIMIT) : [];
  } catch { return []; }
}
function writeRecent(list, storage = globalThis.localStorage) {
  try { storage?.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_LIMIT))); } catch { /* storage is optional */ }
}
const commandId = command => `${command.kind === 'file' ? '@' : ''}${command.group || ''}/${command.label}`;
let nextPaletteId = 0;

export function createCommandPalette() {
  const overlay = el('div', 'ide-palette-overlay');
  overlay.hidden = true;
  const box = el('div', 'ide-palette');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', '명령 팔레트');
  const optionsId = `ide-command-options-${++nextPaletteId}`;
  const search = el('div', 'ide-palette-search');
  const input = el('input', 'ide-palette-input');
  input.type = 'text';
  input.setAttribute('aria-label', '파일 및 명령 검색');
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', optionsId);
  input.setAttribute('aria-expanded', 'false');
  const closeButton = iconButton('close', '명령 팔레트 닫기', close, 'button subtle compact ide-palette-close', { keyboardTooltip: false });
  search.append(svgIcon('search'), input, closeButton);
  const filters = el('div', 'ide-palette-filters');
  filters.setAttribute('role', 'group');
  filters.setAttribute('aria-label', '검색 범위');
  const filterButtons = scopes.map(({ prefix, label }) => {
    const button = el('button', 'ide-palette-filter', label);
    button.type = 'button';
    if (prefix) button.append(el('kbd', '', prefix));
    button.addEventListener('click', () => {
      const { query } = parseQuery();
      input.value = prefix ? `${prefix} ${query}` : query;
      render();
      input.focus?.();
    });
    filters.append(button);
    return button;
  });
  const list = el('div', 'ide-palette-list');
  list.id = optionsId;
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', '사용 가능한 명령');
  const empty = el('div', 'ide-palette-empty');
  empty.hidden = true;
  const footer = el('div', 'ide-palette-footer');
  const count = el('span', 'ide-palette-count');
  count.setAttribute('role', 'status');
  footer.append(count);
  for (const [key, label] of [['↑ ↓', '이동'], ['Enter', '열기 / 실행'], ['Esc', '닫기']]) {
    const hint = el('span', 'ide-palette-hint');
    hint.append(el('kbd', '', key), el('span', '', label));
    footer.append(hint);
  }
  box.append(search, filters, list, empty, footer);
  overlay.append(box);

  let commands = [], matches = [], active = 0, recent = readRecent(), previousFocus = null, commandRevision = 0;

  function parseQuery() {
    const value = String(input.value || '').trim();
    const prefix = /^[>@~]/.test(value) ? value[0] : '';
    return { prefix, query: value.slice(prefix.length).trim() };
  }

  function render(preserveSelection = false) {
    const selectedId = preserveSelection && matches[active] ? commandId(matches[active]) : null;
    const { prefix, query } = parseQuery();
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    const placeholders = { '>': '명령 이름 또는 단축키 검색', '@': '파일 이름 또는 경로 검색', '~': '최근 실행 검색' };
    input.placeholder = placeholders[prefix] || '파일, 명령 또는 단축키 검색';
    filterButtons.forEach((button, index) => button.setAttribute('aria-pressed', String(scopes[index].prefix === prefix)));
    filters.hidden = !commands.length;
    const results = commands
      .filter(command => prefix !== '@' || command.kind === 'file')
      .filter(command => prefix !== '>' || command.kind !== 'file')
      .filter(command => prefix !== '~' || recent.includes(commandId(command)))
      .map(command => {
        const scores = terms.map(term => score(command, term));
        const rank = scores.includes(-1) ? -1 : scores.reduce((sum, value) => sum + value, 0);
        return { command, rank, recent: recent.indexOf(commandId(command)) };
      })
      .filter(entry => entry.rank >= 0)
      .sort((a, b) => {
        if (a.rank !== b.rank) return a.rank - b.rank;
        if (a.recent !== b.recent) return (a.recent < 0 ? Infinity : a.recent) - (b.recent < 0 ? Infinity : b.recent);
        return 0;
      });
    matches = results.slice(0, 50).map(entry => entry.command);
    count.textContent = results.length > matches.length ? `${results.length}개 중 ${matches.length}개 표시` : `결과 ${results.length}개`;
    active = selectedId === null ? -1 : matches.findIndex(command => commandId(command) === selectedId && !isCommandDisabled(command));
    if (active < 0) active = matches.findIndex(command => !isCommandDisabled(command));
    input.setAttribute('aria-expanded', String(!overlay.hidden && matches.length > 0));
    list.replaceChildren();
    empty.hidden = matches.length > 0;
    empty.textContent = query ? '일치하는 결과가 없습니다. 검색어를 바꿔 보세요.'
      : prefix === '@' ? '현재 작업에서 열 수 있는 파일이 없습니다.'
      : prefix === '~' ? '이 작업에서 실행한 항목이 없습니다.' : '실행할 수 있는 명령이 없습니다.';
    matches.forEach((command, index) => {
      const row = el('button', 'ide-palette-item');
      row.type = 'button';
      row.id = `${optionsId}-${index}`;
      row.tabIndex = -1;
      row.title = command.label;
      row.setAttribute('role', 'option');
      row.append(svgIcon(command.icon || (command.kind === 'file' ? 'file' : 'terminal'), 'ide-palette-icon'));
      if (!query && recent.includes(commandId(command))) row.classList?.add('recent');
      row.append(el('span', 'ide-palette-label', command.label));
      if (command.group) row.append(el('span', 'ide-palette-group', command.group));
      if (command.shortcut) row.append(el('kbd', 'ide-palette-shortcut', command.shortcut));
      row.disabled = isCommandDisabled(command);
      row.setAttribute('aria-disabled', String(row.disabled));
      row.addEventListener('click', () => { if (matches[index] === command) run(index); });
      list.append(row);
    });
    highlight();
  }
  function highlight() {
    if (active >= 0 && (!matches[active] || isCommandDisabled(matches[active]))) active = -1;
    if (active >= 0 && !overlay.hidden) input.setAttribute('aria-activedescendant', `${optionsId}-${active}`);
    else if (input.removeAttribute) input.removeAttribute('aria-activedescendant');
    else input.setAttribute('aria-activedescendant', '');
    for (const [index, row] of [...(list.children || [])].entries()) {
      row.disabled = isCommandDisabled(matches[index]);
      row.setAttribute('aria-disabled', String(row.disabled));
      row.classList?.toggle('active', index === active);
      row.setAttribute?.('aria-selected', String(index === active));
      if (index === active) row.scrollIntoView?.({ block: 'nearest' });
    }
  }
  function move(delta) {
    const enabled = matches.map((command, index) => isCommandDisabled(command) ? -1 : index).filter(index => index >= 0);
    const current = enabled.indexOf(active);
    active = !enabled.length ? -1 : current < 0 ? enabled[delta > 0 ? 0 : enabled.length - 1] : enabled[(current + delta + enabled.length) % enabled.length];
    highlight();
  }
  function run(index = active) {
    const command = matches[index];
    if (overlay.hidden || !command) return;
    if (isCommandDisabled(command)) { highlight(); return; }
    const revision = commandRevision;
    close();
    Promise.resolve().then(() => {
      if (revision !== commandRevision || isCommandDisabled(command)) return;
      recent = [commandId(command), ...recent.filter(id => id !== commandId(command))].slice(0, RECENT_LIMIT);
      writeRecent(recent);
      return command.run();
    }).catch(showError);
  }
  function open() {
    if (!overlay.hidden) return;
    previousFocus = document.activeElement;
    recent = readRecent();
    overlay.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    input.value = '';
    render();
    input.focus?.();
    input.select?.();
  }
  function close() {
    if (overlay.hidden) return;
    overlay.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    if (input.removeAttribute) input.removeAttribute('aria-activedescendant');
    else input.setAttribute('aria-activedescendant', '');
    restorePopupFocus(previousFocus, document);
    previousFocus = null;
  }

  input.addEventListener('input', () => render());
  input.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'ArrowDown') { event.preventDefault?.(); move(1); }
    else if (event.key === 'ArrowUp') { event.preventDefault?.(); move(-1); }
    else if (event.key === 'Enter') { event.preventDefault?.(); run(); }
    else if (event.key === 'Escape') { event.preventDefault?.(); event.stopPropagation?.(); close(); }
  });
  overlay.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Tab') {
      event.preventDefault?.();
      event.stopPropagation?.();
      const stops = filters.hidden ? [input, closeButton] : [input, closeButton, ...filterButtons];
      const current = stops.indexOf(document.activeElement);
      const next = current < 0 ? (event.shiftKey ? stops.length - 1 : 0) : (current + (event.shiftKey ? -1 : 1) + stops.length) % stops.length;
      stops[next].focus?.();
    }
    else if (event.key === 'Escape') { event.preventDefault?.(); event.stopPropagation?.(); close(); }
  });
  overlay.addEventListener('mousedown', event => { if (event.target === overlay) close(); });

  return {
    element: overlay, input, list,
    setCommands(next) { commandRevision++; commands = (next || []).filter(command => command && command.label && typeof command.run === 'function'); if (!overlay.hidden) render(true); },
    open, close, recent: () => recent.slice(),
    toggle() { if (overlay.hidden) open(); else close(); },
    get isOpen() { return !overlay.hidden; },
    commands: () => commands.slice()
  };
}

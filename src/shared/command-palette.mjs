import { el, showError } from './dom.mjs';

// Command palette for the shared IDE frame. Commands come from the role's menu
// definitions plus the frame's own layout commands, so there is one list to keep.
function score(command, query) {
  if (!query) return 0;
  const haystack = `${command.group || ''} ${command.label}`.toLowerCase();
  const index = haystack.indexOf(query);
  if (index >= 0) return index;
  // Fall back to in-order character matching so "ㅍ" style partial typing still finds items.
  let position = 0;
  for (const character of query) {
    position = haystack.indexOf(character, position);
    if (position < 0) return -1;
    position += 1;
  }
  return 500;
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
const commandId = command => `${command.group || ''}/${command.label}`;

export function createCommandPalette() {
  const overlay = el('div', 'ide-palette-overlay');
  overlay.hidden = true;
  const box = el('div', 'ide-palette');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', '명령 팔레트');
  const input = el('input', 'ide-palette-input');
  input.type = 'text';
  input.placeholder = '명령 이름을 입력하세요';
  input.setAttribute('aria-label', '명령 검색');
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', 'ide-command-options');
  input.setAttribute('aria-expanded', 'false');
  const list = el('div', 'ide-palette-list');
  list.id = 'ide-command-options';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', '사용 가능한 명령');
  const empty = el('div', 'ide-palette-empty', '일치하는 명령이 없습니다.');
  empty.hidden = true;
  box.append(input, list, empty);
  overlay.append(box);

  let commands = [], matches = [], active = 0, recent = readRecent(), previousFocus = null;

  function render() {
    const query = String(input.value || '').trim().toLowerCase();
    matches = commands
      .map(command => ({ command, rank: score(command, query), recent: recent.indexOf(commandId(command)) }))
      .filter(entry => entry.rank >= 0)
      .sort((a, b) => {
        if (a.rank !== b.rank) return a.rank - b.rank;
        if (a.recent !== b.recent) return (a.recent < 0 ? Infinity : a.recent) - (b.recent < 0 ? Infinity : b.recent);
        return 0;
      })
      .slice(0, 50)
      .map(entry => entry.command);
    active = matches.findIndex(command => !command.disabled);
    list.replaceChildren();
    empty.hidden = matches.length > 0;
    matches.forEach((command, index) => {
      const row = el('button', 'ide-palette-item');
      row.type = 'button';
      row.id = `ide-command-option-${index}`;
      row.tabIndex = -1;
      row.setAttribute('role', 'option');
      if (command.group) row.append(el('span', 'ide-palette-group', command.group));
      if (!query && recent.includes(commandId(command))) row.classList?.add('recent');
      row.append(el('span', 'ide-palette-label', command.label));
      if (command.shortcut) row.append(el('span', 'ide-palette-shortcut', command.shortcut));
      row.disabled = command.disabled === true;
      row.addEventListener('click', () => run(index));
      list.append(row);
    });
    highlight();
  }
  function highlight() {
    input.setAttribute('aria-activedescendant', active < 0 ? '' : `ide-command-option-${active}`);
    for (const [index, row] of [...(list.children || [])].entries()) {
      row.classList?.toggle('active', index === active);
      row.setAttribute?.('aria-selected', String(index === active));
      if (index === active) row.scrollIntoView?.({ block: 'nearest' });
    }
  }
  function move(delta) {
    if (!matches.length) return;
    const enabled = matches.map((command, index) => command.disabled ? -1 : index).filter(index => index >= 0);
    if (!enabled.length) return;
    active = enabled[(enabled.indexOf(active) + delta + enabled.length) % enabled.length];
    highlight();
  }
  function run(index = active) {
    const command = matches[index];
    if (!command || command.disabled) return;
    recent = [commandId(command), ...recent.filter(id => id !== commandId(command))].slice(0, RECENT_LIMIT);
    writeRecent(recent);
    close();
    Promise.resolve().then(command.run).catch(showError);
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
    if (previousFocus?.isConnected) previousFocus.focus?.();
    previousFocus = null;
  }

  input.addEventListener('input', render);
  input.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'ArrowDown') { event.preventDefault?.(); move(1); }
    else if (event.key === 'ArrowUp') { event.preventDefault?.(); move(-1); }
    else if (event.key === 'Enter') { event.preventDefault?.(); run(); }
    else if (event.key === 'Escape') { event.preventDefault?.(); close(); }
  });
  overlay.addEventListener('keydown', event => {
    if (event.key === 'Tab') { event.preventDefault?.(); input.focus?.(); }
    else if (event.key === 'Escape') { event.preventDefault?.(); close(); }
  });
  overlay.addEventListener('mousedown', event => { if (event.target === overlay) close(); });

  return {
    element: overlay, input, list,
    setCommands(next) { commands = (next || []).filter(command => command && command.label && typeof command.run === 'function'); if (!overlay.hidden) render(); },
    open, close, recent: () => recent.slice(),
    toggle() { if (overlay.hidden) open(); else close(); },
    get isOpen() { return !overlay.hidden; },
    commands: () => commands.slice()
  };
}

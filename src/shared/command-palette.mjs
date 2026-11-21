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
  const list = el('div', 'ide-palette-list');
  list.setAttribute('role', 'listbox');
  const empty = el('div', 'ide-palette-empty', '일치하는 명령이 없습니다.');
  empty.hidden = true;
  box.append(input, list, empty);
  overlay.append(box);

  let commands = [], matches = [], active = 0;

  function render() {
    const query = String(input.value || '').trim().toLowerCase();
    matches = commands
      .map(command => ({ command, rank: score(command, query) }))
      .filter(entry => entry.rank >= 0)
      .sort((a, b) => a.rank - b.rank)
      .slice(0, 50)
      .map(entry => entry.command);
    active = 0;
    list.replaceChildren();
    empty.hidden = matches.length > 0;
    matches.forEach((command, index) => {
      const row = el('button', 'ide-palette-item');
      row.type = 'button';
      row.setAttribute('role', 'option');
      if (command.group) row.append(el('span', 'ide-palette-group', command.group));
      row.append(el('span', 'ide-palette-label', command.label));
      if (command.shortcut) row.append(el('span', 'ide-palette-shortcut', command.shortcut));
      row.disabled = command.disabled === true;
      row.addEventListener('click', () => run(index));
      list.append(row);
    });
    highlight();
  }
  function highlight() {
    for (const [index, row] of [...(list.children || [])].entries()) {
      row.classList?.toggle('active', index === active);
      row.setAttribute?.('aria-selected', String(index === active));
    }
  }
  function move(delta) {
    if (!matches.length) return;
    active = (active + delta + matches.length) % matches.length;
    highlight();
  }
  function run(index = active) {
    const command = matches[index];
    if (!command || command.disabled) return;
    close();
    Promise.resolve().then(command.run).catch(showError);
  }
  function open() {
    overlay.hidden = false;
    input.value = '';
    render();
    input.focus?.();
    input.select?.();
  }
  function close() { overlay.hidden = true; }

  input.addEventListener('input', render);
  input.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown') { event.preventDefault?.(); move(1); }
    else if (event.key === 'ArrowUp') { event.preventDefault?.(); move(-1); }
    else if (event.key === 'Enter') { event.preventDefault?.(); run(); }
    else if (event.key === 'Escape') { event.preventDefault?.(); close(); }
  });
  overlay.addEventListener('mousedown', event => { if (event.target === overlay) close(); });

  return {
    element: overlay, input, list,
    setCommands(next) { commands = (next || []).filter(command => command && command.label && typeof command.run === 'function'); if (!overlay.hidden) render(); },
    open, close,
    toggle() { if (overlay.hidden) open(); else close(); },
    get isOpen() { return !overlay.hidden; },
    commands: () => commands.slice()
  };
}

// Shared, scoped native drag/drop. A drop commits once; dragging never mutates data.
export function moveRelative(items, source, target, after = false) {
  const from = items.indexOf(source), to = items.indexOf(target);
  if (from < 0 || to < 0 || from === to) return false;
  const index = to - (from < to ? 1 : 0) + (after ? 1 : 0);
  if (index === from) return false;
  items.splice(from, 1);
  items.splice(index, 0, source);
  return true;
}

export function dropAfter(clientY, top, height) {
  return clientY >= top + height / 2;
}

export function createListReorder() {
  const groups = new Map();
  let source = null, indicator = null;
  function clearIndicator() {
    indicator?.classList.remove('reorder-before', 'reorder-after');
    indicator = null;
  }
  function reset() {
    clearIndicator();
    source?.row.classList.remove('reorder-source');
    source = null;
  }
  return function bind(row, { group, id, onMove, enabled = () => true, label = '항목' }) {
    const entries = groups.get(group) || [];
    groups.set(group, entries);
    const entry = { row, id, group };
    entries.push(entry);
    row.classList.add('reorder-row');
    row.dataset.reorderGroup = group;
    row.dataset.reorderId = id;
    const grip = document.createElement('span');
    grip.className = 'reorder-grip';
    grip.textContent = '⠿';
    grip.title = label + ' 순서 이동 (드래그 또는 Alt+↑/↓)';
    grip.setAttribute('aria-hidden', 'true');
    grip.draggable = true;
    row.prepend(grip);
    row.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown');
    grip.addEventListener('dragstart', event => {
      event.stopPropagation();
      if (!enabled() || !event.dataTransfer) { event.preventDefault(); return; }
      reset();
      source = entry;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('application/x-classtime-reorder', id);
      event.dataTransfer.setData('text/plain', label);
      if (event.dataTransfer.setDragImage) {
        const rect = row.getBoundingClientRect();
        event.dataTransfer.setDragImage(row, Math.min(18, rect.width), Math.min(14, rect.height));
      }
      row.classList.add('reorder-source');
    });
    grip.addEventListener('dragend', reset);
    grip.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); });
    const accepts = () => source && source.group === group && source !== entry && enabled();
    const after = event => { const rect = row.getBoundingClientRect(); return dropAfter(event.clientY, rect.top, rect.height); };
    row.addEventListener('dragover', event => {
      if (!accepts()) { if (source) clearIndicator(); return; }
      event.preventDefault(); event.stopPropagation();
      event.dataTransfer.dropEffect = 'move';
      if (indicator !== row) clearIndicator();
      indicator = row;
      const below = after(event);
      row.classList.toggle('reorder-before', !below);
      row.classList.toggle('reorder-after', below);
      const scroll = row.closest('.workspace-navigation, .ide-sidebar-content, .project-tree');
      if (scroll && scroll.scrollHeight > scroll.clientHeight) {
        const rect = scroll.getBoundingClientRect();
        if (event.clientY < rect.top + 28) scroll.scrollTop -= 12;
        else if (event.clientY > rect.bottom - 28) scroll.scrollTop += 12;
      }
    });
    row.addEventListener('dragleave', event => {
      if (indicator === row && (!event.relatedTarget || !row.contains(event.relatedTarget))) clearIndicator();
    });
    row.addEventListener('drop', event => {
      if (!accepts()) return;
      event.preventDefault(); event.stopPropagation();
      const moved = source.id, below = after(event);
      reset();
      onMove(moved, id, below);
    });
    row.addEventListener('keydown', event => {
      if (event.target !== row || !event.altKey || event.ctrlKey || event.shiftKey || event.metaKey ||
          !['ArrowUp', 'ArrowDown'].includes(event.key) || !enabled()) return;
      event.preventDefault(); event.stopPropagation();
      const down = event.key === 'ArrowDown';
      const neighbor = entries[entries.indexOf(entry) + (down ? 1 : -1)];
      if (!neighbor) return;
      onMove(id, neighbor.id, down);
      // Rendering replaces rows; restore keyboard focus to the moved item.
      const next = [...document.querySelectorAll('[data-reorder-id]')].find(node =>
        node.dataset.reorderId === id && node.dataset.reorderGroup === group);
      next?.focus();
      next?.scrollIntoView?.({ block: 'nearest' });
    });
  };
}

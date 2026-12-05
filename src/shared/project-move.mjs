import { el, showError } from './dom.mjs';
import { parentPath } from './project-path-actions.mjs';

export function canDropProjectItem(source, destination) {
  if (!source?.path || typeof destination !== 'string') return false;
  const from = source.path.toLowerCase(), to = destination.toLowerCase();
  return parentPath(from) !== to && (source.kind !== 'folder' || (from !== to && !to.startsWith(from + '/')));
}

export function attachProjectMove(host, operations, enabled) {
  let dragging, highlight, expandTimer;
  const clearHighlight = () => {
    clearTimeout(expandTimer);
    highlight?.classList.remove('project-drop-target');
    highlight = null;
  };
  const reset = () => {
    clearHighlight();
    dragging?.row.classList.remove('reorder-source');
    dragging = null;
  };
  return {
    source(row, target) {
      const grip = el('span', 'reorder-grip', '⠿');
      grip.title = '다른 폴더 또는 프로젝트 루트로 이동';
      grip.draggable = true; grip.setAttribute('aria-hidden', 'true');
      row.prepend(grip);
      grip.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); });
      grip.addEventListener('dragstart', e => {
        e.stopPropagation();
        if (!enabled() || !e.dataTransfer) { e.preventDefault(); return; }
        reset(); dragging = { row, target };
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('application/x-classtime-project-move', target.path);
        e.dataTransfer.setData('text/plain', target.path);
        row.classList.add('reorder-source');
      });
      grip.addEventListener('dragend', reset);
    },
    destination(row, path, expand) {
      const accepts = () => dragging && enabled() && canDropProjectItem(dragging.target, path);
      row.addEventListener('dragover', e => {
        if (!accepts()) { if (dragging) clearHighlight(); return; }
        e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move';
        if (highlight !== row) {
          clearHighlight(); highlight = row; row.classList.add('project-drop-target');
          if (expand) expandTimer = setTimeout(() => { if (highlight === row) expand(); }, 500);
        }
        for (let pane = host; pane; pane = pane.parentElement) {
          if (pane.scrollHeight <= pane.clientHeight) continue;
          const rect = pane.getBoundingClientRect();
          if (e.clientY < rect.top + 28) pane.scrollTop -= 12;
          else if (e.clientY > rect.bottom - 28) pane.scrollTop += 12;
          break;
        }
      });
      row.addEventListener('dragleave', e => {
        if (highlight === row && (!e.relatedTarget || !row.contains(e.relatedTarget))) clearHighlight();
      });
      row.addEventListener('drop', async e => {
        if (!accepts()) return;
        e.preventDefault(); e.stopPropagation();
        const target = dragging.target; reset();
        try { await operations.move(target, path); } catch (error) { showError(error); }
      });
    }
  };
}

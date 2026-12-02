import { el } from './dom.mjs';
import { readIdeSettings, watchIdeSettings, writeIdeSettings } from './ide-settings.mjs';

export function createResizeHandle({ label, orientation = 'vertical', direction = () => 1, container, limits, size, resize, save }) {
  const handle = el('div', `ide-splitter ide-splitter-${orientation}`);
  handle.setAttribute('role', 'separator');
  handle.setAttribute('aria-orientation', orientation);
  handle.setAttribute('aria-label', label);
  handle.tabIndex = 0;
  const axis = orientation === 'vertical' ? 'clientX' : 'clientY';
  const backward = orientation === 'vertical' ? 'ArrowLeft' : 'ArrowUp';
  const forward = orientation === 'vertical' ? 'ArrowRight' : 'ArrowDown';
  const target = window;
  const body = document.body;
  let drag = null;

  function refresh(value = size()) {
    const [min, max] = limits();
    handle.setAttribute('aria-valuemin', String(min));
    handle.setAttribute('aria-valuemax', String(max));
    handle.setAttribute('aria-valuenow', String(Math.max(min, Math.min(max, Math.round(value)))));
  }
  function update(value) {
    const [min, max] = limits();
    const next = Math.max(min, Math.min(max, Math.round(value)));
    if (next === Math.round(size())) return false;
    resize(next);
    refresh(next);
    return true;
  }
  handle.addEventListener('mousedown', event => {
    if (event.button > 0) return;
    drag = { start: event[axis], size: size(), changed: false };
    body.classList?.add?.('ide-dragging');
    handle.classList?.add?.('is-dragging');
    refresh();
    event.preventDefault();
  });
  const move = event => {
    if (!drag) return;
    const changed = update(drag.size + direction() * (event[axis] - drag.start));
    drag.changed ||= changed;
    event.preventDefault?.();
  };
  function stop(commit) {
    if (!drag) return;
    const { changed } = drag;
    drag = null;
    body.classList?.remove?.('ide-dragging');
    handle.classList?.remove?.('is-dragging');
    if (commit && changed) save();
  }
  const end = () => stop(true);
  target.addEventListener('mousemove', move);
  target.addEventListener('mouseup', end);
  target.addEventListener('blur', end);
  handle.addEventListener('keydown', event => {
    if (event.key !== backward && event.key !== forward) return;
    event.preventDefault();
    if (update(size() + direction() * (event.key === backward ? -16 : 16))) save();
  });
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => refresh()) : null;
  observer?.observe(container);
  return { handle, refresh, release() {
    stop(false);
    observer?.disconnect();
    target.removeEventListener?.('mousemove', move);
    target.removeEventListener?.('mouseup', end);
    target.removeEventListener?.('blur', end);
  } };
}

export function createStatementResize(container, panel, direction) {
  let width = readIdeSettings().statementWidth;
  const applyWidth = () => container.style?.setProperty?.('--statement-width', width == null ? '' : `${width}px`);
  const split = createResizeHandle({
    label: '문제 설명 너비 조절', container, direction: () => typeof direction === 'function' ? direction() : direction,
    limits: () => {
      const max = container.clientWidth ? Math.max(0, Math.min(600, container.clientWidth - 200)) : 600;
      return [Math.min(168, max), max];
    },
    size: () => panel.getBoundingClientRect?.().width ?? width ?? 168,
    resize: next => { width = next; applyWidth(); },
    save: () => writeIdeSettings({ ...readIdeSettings(), statementWidth: width })
  });
  function refresh() { applyWidth(); split.refresh(); }
  const unwatch = watchIdeSettings(next => { width = next.statementWidth; refresh(); });
  return { handle: split.handle, refresh, release() { unwatch(); split.release(); } };
}

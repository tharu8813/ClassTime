import { el, iconButton } from './dom.mjs';

const dragType = 'application/x-classtime-panel';

export function createPanelDocking() {
  const entries = new Map();
  let dragged = null, hovered = null;
  const targets = el('div', 'ide-dock-targets');
  targets.hidden = true;

  function finishDrag() {
    hovered?.classList.remove('ide-drag-over');
    hovered = null;
    dragged = null;
    targets.hidden = true;
  }
  function source(node, key) {
    node.draggable = true;
    node.addEventListener('dragstart', event => {
      if (event.target !== node || !entries.has(key)) return;
      dragged = key;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData(dragType, key);
      targets.hidden = false;
      for (const target of targets.children) target.hidden = !target.acceptsPanel(entries.get(key));
    });
    node.addEventListener('dragend', finishDrag);
  }
  function dropZone(node, accepts, drop) {
    const matching = event => dragged && event.dataTransfer?.types.includes(dragType) && accepts(entries.get(dragged));
    node.addEventListener('dragover', event => {
      if (!matching(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      if (hovered === node) return;
      hovered?.classList.remove('ide-drag-over');
      hovered = node;
      node.classList.add('ide-drag-over');
    });
    node.addEventListener('dragleave', event => {
      if (hovered !== node || node.contains(event.relatedTarget)) return;
      node.classList.remove('ide-drag-over');
      hovered = null;
    });
    node.addEventListener('drop', event => {
      if (!matching(event) || event.dataTransfer.getData(dragType) !== dragged) return;
      event.preventDefault();
      event.stopPropagation();
      const entry = entries.get(dragged);
      finishDrag();
      drop(entry, event);
    });
  }
  function target(label, accepts, drop, position) {
    const node = el('div', `ide-dock-target dock-${position}`, label);
    node.setAttribute('aria-label', label);
    node.acceptsPanel = accepts;
    dropZone(node, accepts, drop);
    targets.append(node);
  }
  function syncChrome() {
    for (const entry of entries.values()) {
      if (!entry.popup || entry.popup.closed) continue;
      Object.assign(entry.popup.document.documentElement.dataset, document.documentElement.dataset);
      Object.assign(entry.popup.document.body.dataset, document.body.dataset);
    }
  }
  function dock(entry, close = true) {
    const { popup } = entry;
    if (!popup) return;
    entry.popup = entry.popupHost = entry.popupTitle = null;
    finishDrag();
    try { entry.attach(); }
    finally { if (close && !popup.closed) popup.close(); }
  }
  function open(entry) {
    if (!entry) return;
    if (entry.popup && !entry.popup.closed) { entry.popup.focus(); return; }
    const popup = window.open('about:blank', `classtime-panel-${entry.key}`, 'popup,width=560,height=680');
    if (!popup) throw new Error('별도 창을 열 수 없습니다.');
    try {
      const doc = popup.document;
      doc.title = `${entry.label} · ClassTime`;
      doc.documentElement.lang = 'ko';
      for (const style of document.querySelectorAll?.('link[rel="stylesheet"], style') || []) {
        const copy = style.cloneNode(true);
        if (style.href) copy.href = style.href;
        doc.head.append(copy);
      }
      const title = el('span', 'ide-floating-title', entry.label);
      source(title, entry.key);
      const header = el('header', 'ide-floating-header');
      header.append(title, iconButton('dock', '기본 창으로 되돌리기', () => dock(entry), 'ide-icon-button'));
      const host = el('main', 'ide-floating-content');
      doc.body.classList.add('ide-floating');
      doc.body.append(header, host);
      entry.popup = popup;
      entry.popupHost = host;
      entry.popupTitle = title;
      popup.addEventListener('pagehide', () => { if (entry.popup === popup) dock(entry, false); }, { once: true });
      syncChrome();
      place(entry);
    } catch (error) {
      if (entry.popup === popup) dock(entry);
      else popup.close();
      throw error;
    }
  }
  function place(entry) {
    if (entry.popup && !entry.popup.closed) {
      entry.popupHost.insertBefore(entry.node, null);
      entry.node.hidden = false;
      entry.onMove?.(true);
    } else entry.attach();
  }
  function bind(options) {
    const entry = entries.get(options.key) || {};
    if (entry.node && entry.node !== options.node && entry.popupHost?.contains(entry.node)) entry.node.remove();
    Object.assign(entry, options);
    entries.set(entry.key, entry);
    if (entry.popupTitle) {
      entry.popupTitle.textContent = entry.label;
      entry.popup.document.title = `${entry.label} · ClassTime`;
    }
    place(entry);
    return entry;
  }
  target('별도 창으로 열기', entry => !entry.popup, open, 'external');
  target('기본 창에 붙이기', entry => !!entry.popup, entry => dock(entry), 'home');
  return {
    targets, target, dropZone, source, bind, open, dock, syncChrome,
    get: key => entries.get(key),
    dockAll() { for (const entry of entries.values()) dock(entry); },
    remove(key) {
      const entry = entries.get(key);
      if (!entry) return;
      if (dragged === key) finishDrag();
      dock(entry);
      entries.delete(key);
    }
  };
}

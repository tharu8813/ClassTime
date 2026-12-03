import { api, el, showError, toast } from './dom.mjs';

export function enableFileDrop(hint, onDrop) {
  if (!api.onFileDrop) return;
  const overlay = el('div', 'file-drop-overlay');
  overlay.append(el('p', '', hint));
  let depth = 0, working = false;
  const reset = () => { depth = 0; overlay.remove(); };
  const isFileDrag = event => event.dataTransfer?.types.includes('Files');
  window.addEventListener('dragenter', event => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    if (++depth === 1 && !working && !document.querySelector('dialog[open]')) document.body.append(overlay);
  }, true);
  window.addEventListener('dragover', event => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = working || document.querySelector('dialog[open]') ? 'none' : 'copy';
  }, true);
  window.addEventListener('dragleave', event => {
    if (depth && --depth === 0) reset();
  }, true);
  window.addEventListener('drop', event => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    reset();
  }, true);
  window.addEventListener('blur', reset);
  api.onFileDrop(async (names, id) => {
    reset();
    if (working || document.querySelector('dialog[open]')) {
      toast('진행 중인 작업을 마친 뒤 파일을 다시 놓아 주세요.');
      return;
    }
    working = true;
    try { await onDrop(names, () => api.invokeDrop(id)); }
    catch (error) { showError(error); }
    finally { working = false; }
  });
}

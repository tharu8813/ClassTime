import { el } from './dom.mjs';

// The one loading look: grey placeholders in the shape of the content that is on its way.
// Use it only where content will appear. Running work (grading, uploads, downloads) keeps its progress text.
// The message stays in the DOM for screen readers; the shapes themselves are hidden from them.

/** width: one of the .is-w* steps in styles/skeleton.css. */
function bar(width, className = '') {
  return el('span', `skeleton-bar${width ? ` is-w${width}` : ''}${className ? ` ${className}` : ''}`);
}

const TITLE_WIDTHS = [50, 30, 60, 40];
const LINE_WIDTHS = [90, 80, 90, 60];
const CODE_WIDTHS = [40, 60, 50, 70, 50, 30, 60, 20];
const pick = (list, index) => list[index % list.length];

function listRows(rows) {
  const node = el('span', 'skeleton-rows');
  for (let i = 0; i < rows; i++) {
    const row = el('span', 'skeleton-row'), main = el('span', 'skeleton-row-main');
    main.append(bar(pick(TITLE_WIDTHS, i), 'is-title'), bar(pick(LINE_WIDTHS, i + 1)));
    row.append(main, bar(0, 'is-control'));
    node.append(row);
  }
  return node;
}

function tableRows(rows, columns) {
  const node = el('span', 'skeleton-rows');
  for (let i = 0; i <= rows; i++) {
    const row = el('span', `skeleton-row${i ? '' : ' is-head'}`);
    for (let c = 0; c < columns; c++) {
      const cell = el('span', 'skeleton-cell');
      cell.append(bar(i ? pick(LINE_WIDTHS, i + c) : 50));
      row.append(cell);
    }
    node.append(row);
  }
  return node;
}

function lines(rows, widths) {
  const node = el('span', 'skeleton-lines');
  for (let i = 0; i < rows; i++) node.append(bar(pick(widths, i)));
  return node;
}

function metrics(count) {
  const node = el('span', 'skeleton-metrics');
  for (let i = 0; i < count; i++) {
    const box = el('span', 'skeleton-metric');
    box.append(bar(60), bar(40, 'is-value'));
    node.append(box);
  }
  return node;
}

const SHAPES = {
  list: ({ rows = 3 }) => [listRows(rows)],
  table: ({ rows = 4, columns = 5 }) => [tableRows(rows, columns)],
  dashboard: ({ rows = 4, columns = 5 }) => [metrics(6), tableRows(rows, columns)],
  code: ({ rows = 8 }) => [lines(rows, CODE_WIDTHS)],
  text: ({ rows = 3 }) => [lines(rows, LINE_WIDTHS)],
  // The lesson screen while a lecture is downloaded: problem list on the left, description and code on the right.
  workspace: () => {
    const side = lines(7, TITLE_WIDTHS), main = el('span', 'skeleton-workspace-main');
    main.append(lines(3, LINE_WIDTHS), lines(9, CODE_WIDTHS));
    const node = el('span', 'skeleton-workspace-frame');
    node.append(side, main);
    return [node];
  }
};

/**
 * A block placeholder. shape: 'list' | 'table' | 'dashboard' | 'code' | 'text' | 'workspace'.
 * caption: show the message too, for waits the user started and that can take long (opening a lecture).
 */
export function skeleton(text = '불러오는 중…', { shape = 'list', caption = false, ...options } = {}) {
  const box = el('div', `skeleton skeleton-${shape}`);
  box.setAttribute('role', 'status');
  const art = el('span', 'skeleton-art');
  art.setAttribute('aria-hidden', 'true');
  art.append(...SHAPES[shape](options));
  box.append(el('span', caption ? 'skeleton-caption' : 'skeleton-label', text), art);
  return box;
}

/** One line inside an existing element (a name, a path, a status line). Setting textContent later replaces it.
 *  size: 'short' | 'medium' | 'long'. */
export function skeletonText(text = '불러오는 중…', size = 'medium') {
  const node = el('span', 'skeleton-text');
  const line = bar(0, `is-${size}`);
  line.setAttribute('aria-hidden', 'true');
  node.append(el('span', 'skeleton-label', text), line);
  return node;
}

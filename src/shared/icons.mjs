const paths = {
  code: 'm8 6-6 6 6 6m8-12 6 6-6 6m-2-15-4 18',
  folder: 'M3 19V5h6l3 3h9v11z',
  folderOpen: 'M3 19V5h6l3 3h8v3m-17 8 3-8h16l-3 8z',
  file: 'M6 3h8l4 4v14H6zm8 0v5h4',
  quizChoice: 'M8 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0zm0 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0zM12 7h8m-8 10h8',
  quizBlank: 'M4 5h16v14H4zm3 10h3m4 0h3m-6-6h2',
  quizShort: 'M4 5h16v14H4zm4 5h8m-8 4h5',
  book: 'M12 5c-3-2-6-2-10-1v15c4-1 7-1 10 1 3-2 6-2 10-1V4c-4-1-7-1-10 1zm0 0v15',
  settings: 'M4 6h3m4 0h9M4 12h9m4 0h3M4 18h5m4 0h7M7 3v6m6 0v6m-4 0v6',
  play: 'M8 5v14l11-7z',
  pause: 'M9 5v14m6-14v14',
  stop: 'M6 6h12v12H6z',
  check: 'm5 12 4 4L19 6',
  download: 'M12 3v12m0 0 4-4m-4 4-4-4M4 19h16',
  checkCircle: 'M22 12a10 10 0 1 0-20 0 10 10 0 1 0 20 0m-14 0 3 3 5-6',
  close: 'm6 6 12 12M18 6 6 18',
  error: 'M22 12a10 10 0 1 0-20 0 10 10 0 1 0 20 0M9 9l6 6m0-6-6 6',
  warning: 'M12 3 2 21h20zM12 9v5m0 3v.1',
  info: 'M22 12a10 10 0 1 0-20 0 10 10 0 1 0 20 0M12 7v.1m0 3v7',
  panel: 'M3 4h18v16H3zm0 10h18',
  dock: 'M3 5h18v14H3zm6 0v14m5-10 3 3-3 3',
  up: 'M12 20V4m-6 6 6-6 6 6',
  down: 'M12 4v16m-6-6 6 6 6-6',
  back: 'M20 12H4m6-6-6 6 6 6',
  left: 'm15 6-6 6 6 6',
  right: 'm9 6 6 6-6 6',
  expand: 'm6 9 6 6 6-6',
  maximize: 'M8 4H4v4m12-4h4v4M4 16v4h4m12-4v4h-4',
  terminal: 'M3 4h18v16H3zm4 5 3 3-3 3m6 0h4',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  lock: 'M5 10h14v11H5zm3 0V7a4 4 0 0 1 8 0v3m-4 5v2',
  key: 'M15 3a5 5 0 0 0-4 8L3 19v2h4v-3h3v-3l3-2a5 5 0 1 0 2-10zm2 4h.1',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-7 9a7 7 0 0 1 14 0',
  save: 'M4 3h13l3 3v15H4zm4 0v6h8V3m0 18v-7H8v7',
  format: 'M4 5h16M4 10h4m3 0h9M4 15h4m3 0h9M4 20h16',
  import: 'M12 3v12m-5-5 5 5 5-5M4 15v6h16v-6',
  export: 'M12 16V4m-5 5 5-5 5 5M4 15v6h16v-6',
  history: 'M3 12a9 9 0 1 1 2 6M3 6v6h6m3-5v5l3 2',
  refresh: 'M20 8a8 8 0 0 0-14-2L3 9m0-5v5h5m-4 7a8 8 0 0 0 14 2l3-3m0 5v-5h-5',
  box: 'm3 7 9-4 9 4v11l-9 4-9-4zm0 0 9 4 9-4m-9 4v11',
  database: 'M4 6c0-2 3.6-4 8-4s8 2 8 4-3.6 4-8 4-8-2-8-4zm0 0v12c0 2 3.6 4 8 4s8-2 8-4V6M4 12c0 2 3.6 4 8 4s8-2 8-4',
  trash: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
  search: 'M17 10a7 7 0 1 0-14 0 7 7 0 1 0 14 0m-2 5 5 5',
  chart: 'M4 3v17h17m-13-5v-4m5 4V6m5 9v-7',
  sparkle: 'M12 3l2 5 5 2-5 2-2 5-2-5-5-2 5-2zm7 11 1 2 2 1-2 1-1 2-1-2-2-1 2-1z',
  undo: 'M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-2',
  redo: 'm15 4 5 5-5 5m5-5H10a6 6 0 0 0 0 12h2',
  bold: 'M7 5h6a3.5 3.5 0 0 1 0 7H7zm0 7h7a3.5 3.5 0 0 1 0 7H7z',
  italic: 'M14 4h6M10 20h6M15 4 9 20',
  strikethrough: 'M4 12h16M17 7c-.8-1.3-2.2-2-5-2-3 0-5 1.2-5 3s1.5 2.5 5 4c3.5 1.5 5 2.2 5 4s-2 3-5 3c-2.4 0-4.3-.8-5.3-2.2',
  heading1: 'M4 5v14M13 5v14M4 12h9M19 11l2-2v6m-2 4h3',
  heading2: 'M4 5v14M13 5v14M4 12h9M19 11c0-1.1.9-2 2-2s2 .9 2 2l-4 5h4',
  bulletList: 'M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01',
  numberList: 'M10 6h10M10 12h10M10 18h10M4 5h2v4m-2 0h3m-3 4h2l-2 3h3m-3 4h2l-2 3h3',
  quote: 'M4 6h16M4 12h9M4 18h9m8-7h-2a2 2 0 0 0-2 2v3h4v-3h-2m-3-2h1',
  codeBlock: 'M3 4h18v16H3zM7 9l3 3-3 3m6 0h4',
  codeInline: 'm8 7-5 5 5 5m8-10 5 5-5 5m-2-13-4 16',
  link: 'M10 13a5 5 0 0 0 7.1 0l3-3A5 5 0 0 0 13 3l-1.7 1.7m2.7 6.3a5 5 0 0 0-7.1 0l-3 3A5 5 0 0 0 11 21l1.7-1.7',
  rule: 'M4 12h16m-2-5 2 5-2 5',
  tutorPointer: 'M3 2l15 10-7 1.3-3.4 6.5L3 2z',
  palette: 'M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1.5-3.3 1.8 1.8 0 0 1 1.4-3h1.2A3.9 3.9 0 0 0 21 10.8 8 8 0 0 0 12 3zM7.5 10h.1m3-3h.1m5 2h.1m-6 7h.1'
};

const namespace = 'http://www.w3.org/2000/svg';
export function svgIcon(name, className = '') {
  const svg = document.createElementNS(namespace, 'svg');
  for (const [key, value] of Object.entries({
    class: `ui-icon ${className}`.trim(), viewBox: '0 0 24 24', width: '16', height: '16',
    fill: 'none', stroke: 'currentColor', 'stroke-width': '1.7',
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false'
  })) svg.setAttribute(key, value);
  const path = document.createElementNS(namespace, 'path');
  path.setAttribute('d', paths[name]);
  svg.append(path);
  return svg;
}

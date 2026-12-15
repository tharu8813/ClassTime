// Languages of a lecture in a list row: an icon and a name, and with several languages the share of each.
import { el } from './dom.mjs';
import { EDITOR_LANGUAGE_LABELS } from './ide-settings.mjs';

const namespace = 'http://www.w3.org/2000/svg';
const HEXAGON = 'M12 1.5 21 6.7v10.6L12 22.5 3 17.3V6.7z';
const SNAKE = 'M12 2C8.5 2 7 3.1 7 5v2.5h5.3v1H5C3 8.5 2 10 2 12.2S3 16 5 16h1.8v-2.6c0-1.7 1.2-2.9 2.9-2.9h4.8c1.4 0 2.5-1.1 2.5-2.5V5c0-1.9-1.6-3-5-3z';
// [svg tag, class, attributes]. Colours are in online-rework.css, shared with the bar segments.
const ICONS = Object.freeze({
  java: [
    ['path', 'is-steam', { d: 'M10 2c2.6 2.3-2.6 3.5 0 6.5M14 3.5c2 1.8-2 2.6 0 5' }],
    ['path', 'is-fill', { d: 'M4.5 10.5h12v5a4.5 4.5 0 0 1-4.5 4.5H9a4.5 4.5 0 0 1-4.5-4.5z' }],
    ['path', 'is-line', { d: 'M16.5 11.8h1.3a2.3 2.3 0 0 1 0 4.6h-1.6M3 22h15' }]
  ],
  python: [
    ['path', 'is-fill', { d: SNAKE }],
    ['path', 'is-second', { d: SNAKE, transform: 'rotate(180 12 12)' }],
    ['circle', 'is-mark', { cx: '9.5', cy: '4.8', r: '0.9' }],
    ['circle', 'is-mark', { cx: '14.5', cy: '19.2', r: '0.9' }]
  ],
  c: [['path', 'is-fill', { d: HEXAGON }], ['path', 'is-letter', { d: 'M15.8 9.2a4.7 4.7 0 1 0 0 5.6' }]],
  cpp: [['path', 'is-fill', { d: HEXAGON }], ['path', 'is-letter', { d: 'M12.6 9.2a4.3 4.3 0 1 0 0 5.6' }],
    ['path', 'is-small', { d: 'M14 12h3M15.5 10.5v3M17.8 12h2.4M19 10.8v2.4' }]],
  csharp: [['path', 'is-fill', { d: HEXAGON }], ['path', 'is-letter', { d: 'M12 9.2a4.3 4.3 0 1 0 0 5.6' }],
    ['path', 'is-small', { d: 'M15.3 9.5l-.6 5M18 9.5l-.6 5M14 11h5M13.7 13.1h5' }]]
});

function languageIcon(language) {
  const svg = document.createElementNS(namespace, 'svg');
  for (const [key, value] of Object.entries({ class: 'language-icon', 'data-language': language, viewBox: '0 0 24 24', width: '16', height: '16', 'aria-hidden': 'true', focusable: 'false' })) svg.setAttribute(key, value);
  for (const [tag, className, attributes] of ICONS[language]) {
    const node = document.createElementNS(namespace, tag);
    node.setAttribute('class', className);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    svg.append(node);
  }
  return svg;
}

/** One decimal, like a repository's language list: 66.7, 50, 0.1. */
export function languageShares(languages) {
  const known = (Array.isArray(languages) ? languages : []).filter(item => ICONS[item?.language] && item.problems > 0);
  const total = known.reduce((sum, item) => sum + item.problems, 0);
  return known.map(item => ({ ...item, label: EDITOR_LANGUAGE_LABELS[item.language], percent: Math.max(0.1, Math.round(item.problems / total * 1000) / 10) }));
}

/** Null when the languages are unknown or the lecture has no code problem. */
export function languageBar(languages) {
  const shares = languageShares(languages);
  if (!shares.length) return null;
  const root = el('div', 'language-summary');
  root.title = shares.map(item => `${item.label} 문제 ${item.problems}개`).join(' · ');
  if (shares.length > 1) {
    const bar = el('div', 'language-bar');
    bar.setAttribute('aria-hidden', 'true');
    for (const item of shares) {
      const part = el('span', 'language-bar-part');
      part.setAttribute('data-language', item.language);
      part.style?.setProperty?.('flex-grow', String(item.problems));
      bar.append(part);
    }
    root.append(bar);
  }
  const legend = el('ul', 'language-legend');
  legend.setAttribute('aria-label', '사용 언어');
  for (const item of shares) {
    const entry = el('li', 'language-legend-item');
    entry.append(languageIcon(item.language), el('span', 'language-name', item.label));
    if (shares.length > 1) entry.append(el('span', 'language-percent', `${item.percent}%`));
    legend.append(entry);
  }
  root.append(legend);
  return root;
}

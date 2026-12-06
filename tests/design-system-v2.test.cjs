'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname, '../src/styles', name), 'utf8');
const css = read('tokens-themes.css');
function declarations(css, selector) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return Object.assign({}, ...[...clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(m => m[1].trim() === selector).map(m => Object.fromEntries([...m[2].matchAll(/--([\w-]+):\s*(#[\da-f]{6}|#fff)(?=\s*;)/gi)].map(x => [x[1], x[2] === '#fff' ? '#ffffff' : x[2]]))));
}
function channels(hex) { return Array.isArray(hex) ? hex : hex.slice(1).match(/../g).map(n => parseInt(n, 16)); }
function mixed(a,b,ratio) { return channels(a).map((v,i) => v*ratio+channels(b)[i]*(1-ratio)); }
function luminance(hex) {
  const rgb = channels(hex).map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4);
  return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
}
function contrast(a, b) { const x = luminance(a), y = luminance(b); return (Math.max(x,y) + .05) / (Math.min(x,y) + .05); }
function paletteChecks(css, check) {
  for (const theme of ['dark','light','contrast']) for (const accent of ['blue','green','orange']) {
    const t = { ...declarations(css, ':root'), ...declarations(css, ":root[data-theme='" + theme + "']"), ...(theme === 'contrast' ? {} : declarations(css, ":root[data-accent='" + accent + "']:not([data-theme='contrast'])")), ...declarations(css, ":root[data-theme='" + theme + "'][data-accent='" + accent + "']") };
    const pair = (a,b,min) => check(contrast(t[a],t[b]),min,theme+'/'+accent+' '+a+'/'+b);
    for (const bg of ['bg','bg-raised','bg-input','bg-deep','bg-hover']) {
      for (const fg of ['text','text-strong','text-dim','ok','warn','err','link']) pair(fg,bg,4.5);
      pair('control-border',bg,3); pair('focus',bg,3);
    }
    for (const fill of ['accent','accent-hover']) { pair('accent-text',fill,4.5); pair('focus-on-fill',fill,3); }
    for (const fill of ['success-fill','success-fill-hover']) { pair('success-fill-text',fill,4.5); pair('focus-on-fill',fill,3); }
    for (const fg of ['text','text-strong','text-dim','ok','warn','err','link']) pair(fg,'bg-active',4.5);
    pair('focus','bg-active',3);
    const selectedHover = mixed(t.accent,t['bg-active'],.05);
    for (const fg of ['text','text-strong','text-dim','link']) check(contrast(t[fg],selectedHover),4.5,theme+'/'+accent+' '+fg+' on selected hover');
    check(contrast(t.focus,selectedHover),3,theme+'/'+accent+' selection marker on hover');
    check(contrast(t.err,mixed(t.err,t.bg,.14)),4.5,theme+'/'+accent+' danger hover');
    for (const bg of ['bg','bg-raised','bg-input','bg-hover','bg-deep']) {
      pair('scrollbar-thumb',bg,3); pair('scrollbar-thumb-hover',bg,3);
    }
    pair('switch-thumb','switch-track',3); pair('switch-thumb','accent',3);
    for (const tone of ['ok','warn','err','link']) {
      for (const weight of theme === 'contrast' ? [0] : [.08,.12]) {
        const surface = mixed(t[tone],t['bg-raised'],weight);
        for (const fg of [tone,'text','text-dim']) check(contrast(t[fg],surface),4.5,theme+'/'+accent+' '+fg+' on '+tone+' '+weight);
        check(contrast(t.focus,surface),3,theme+'/'+accent+' focus on '+tone+' '+weight);
      }
    }
  }
}

test('theme and accent palettes meet shared text, fill, control and focus contrast contracts', () => {
  paletteChecks(css, (ratio,min,label) => assert.ok(ratio >= min, label+' '+ratio.toFixed(2)));
});
test('shared controls and motion honor tokens, scaled height, and reduced motion', () => {
  const components = read('components.css'), motion = read('motion.css'), pages = read('pages-and-layout.css');
  assert.match(css, /--control-height: calc\(32px \+ max\(0px, var\(--ui-font-adjust\)\)\)/);
  assert.match(components, /var\(--control-border\)/);
  assert.match(components, /\.button\.icon-only/);
  assert.match(css, /--selection-hover-tint: 5%/);
  assert.match(components, /var\(--selection-ink\)/);
  assert.match(components, /var\(--selection-hover-tint\)/);
  assert.match(components, /\[aria-invalid='true'\]/);
  assert.match(components, /max-height: calc\(100vh - 2 \* var\(--dialog-gutter\)\)/);
  assert.match(motion, /animation-delay: 0ms !important/);
  assert.match(motion, /scroll-behavior: auto !important/);
  assert.match(pages, /html\[data-reduced-motion='true'\] dialog::backdrop/);
});

import { el } from './dom.mjs';

export function createAiActivity(text) {
  const activity = el('div', 'aia-thinking');
  activity.setAttribute('role', 'status');
  activity.append(el('span', 'aia-shimmer', text), el('span', 'aia-dots'));
  return activity;
}

export function createAiDraft(paint) {
  let text = '', painted, timer;

  function flush(value = text) {
    clearTimeout(timer);
    timer = undefined;
    text = value;
    if (text === painted) return;
    paint(text);
    painted = text;
  }

  return {
    get text() { return text; },
    update(value) {
      text = value;
      timer ??= setTimeout(flush, 32);
    },
    flush,
    reset() {
      clearTimeout(timer);
      timer = undefined;
      text = '';
      painted = undefined;
    }
  };
}

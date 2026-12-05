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

/** Keep the mounted card shell; only replace sections whose data actually changed. */
const stepViews = new WeakMap();
export function paintStableStep(card, event, { icon, statusText, tools, diff }) {
  let view = stepViews.get(card);
  if (!view) {
    const title = el('span', 'aia-step-label'), state = el('span', 'aia-step-state');
    view = { title, state, toolsKey: undefined, diffKey: undefined };
    card.append(icon(), title, state);
    stepViews.set(card, view);
  }
  const { label, status } = event;
  if (card.dataset.status !== status) card.dataset.status = status;
  if (view.title.textContent !== label) { view.title.textContent = label; view.title.title = label; }
  if (view.state.textContent !== statusText) view.state.textContent = statusText;
  const toolsKey = JSON.stringify([event.caption, event.items, event.error, status === 'done' ? event.target ?? null : null, status === 'done' ? event.checkpoint ?? null : null, status === 'done' && event.checkpoint ? !!event.checkpointBatch : null, status === 'done' ? event.checkpointWorkspaceId ?? null : null]);
  if (view.toolsKey !== toolsKey) {
    const wasOpen = view.tools?.querySelector('.aia-step-details')?.open;
    const next = tools(wasOpen);
    view.tools?.remove();
    view.tools = next;
    if (next) card.insertBefore(next, view.diff || null);
    view.toolsKey = toolsKey;
  } else if (status === 'failed') {
    const details = view.tools?.querySelector('.aia-step-details');
    if (details && view.previousStatus !== status) details.open = true;
  }
  view.previousStatus = status;
  const diffKey = JSON.stringify(event.diff || []);
  if (view.diffKey !== diffKey) {
    const wasOpen = view.diff?.open;
    view.diff?.remove();
    view.diff = event.diff?.length ? diff(event.diff) : null;
    if (view.diff) { view.diff.open = !!wasOpen; card.append(view.diff); }
    view.diffKey = diffKey;
  }
}

/** Follow new content only while the reader is at the end (or explicitly jumps there). */
export function createAiScrollFollower(log, onFollow = () => {}) {
  let follow = true, lastTop = 0;
  log.addEventListener('scroll', () => {
    if (log.scrollHeight - log.scrollTop - log.clientHeight < 72) follow = true;
    else if (log.scrollTop < lastTop) follow = false;
    lastTop = log.scrollTop;
    onFollow(follow);
  });
  return (force = false) => {
    if (force) follow = true;
    if (follow) {
      const bottom = Math.max(0, log.scrollHeight - log.clientHeight);
      if (Math.abs(log.scrollTop - bottom) > 1) log.scrollTop = bottom;
      lastTop = log.scrollTop;
    }
    onFollow(follow);
  };
}


// Streaming Markdown may change its last block; keep all identical, already-rendered blocks mounted.
export function paintStableMarkdown(host, text, render) {
  if (typeof host.isEqualNode !== 'function') { render(host, text); return; }
  const scratch = el('div');
  render(scratch, text);
  const previous = Array.from(host.childNodes), next = Array.from(scratch.childNodes);
  let prefix = 0;
  while (prefix < previous.length && prefix < next.length && previous[prefix].isEqualNode(next[prefix])) prefix++;
  for (const node of previous.slice(prefix)) node.remove();
  for (const node of next.slice(prefix)) host.append(node);
}

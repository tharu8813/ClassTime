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

/** A review is scoped to the original proposal IDs; no actions execute here. */
export function createAiReviewSelection(ids) {
  const order = [...new Set(ids)];
  const selected = new Set(order);
  let submitting = false;
  return {
    get count() { return selected.size; },
    get total() { return order.length; },
    get submitting() { return submitting; },
    set(id, checked) {
      if (submitting || !order.includes(id)) return;
      if (checked) selected.add(id); else selected.delete(id);
    },
    setAll(checked) {
      if (submitting) return;
      selected.clear();
      if (checked) for (const id of order) selected.add(id);
    },
    begin(discard = false) {
      if (submitting || (!discard && !selected.size)) return null;
      submitting = true;
      return discard ? [] : order.filter(id => selected.has(id));
    },
    unlock() { submitting = false; }
  };
}

/** Keep the original provider order except for the already selected model. */
export function filterAiModels(models, selected, query = '') {
  const needle = query.trim().toLowerCase();
  const matches = models.filter(([id, label]) => !needle || (id + ' ' + label).toLowerCase().includes(needle));
  return [...matches.filter(([id]) => id === selected), ...matches.filter(([id]) => id !== selected)];
}

/** Only the app's estimate, never the provider's remaining free quota. */
export function aiSessionUsageLabel(status) {
  const usage = status?.costUsage, policy = status?.preferences?.costPolicy;
  if (!usage || !policy || !Number.isSafeInteger(usage.accountedMicros) || usage.accountedMicros < 0) return '';
  const money = micros => '$' + (micros / 1000000).toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
  const cap = Number.isSafeInteger(policy.sessionBudgetMicros) && policy.sessionBudgetMicros > 0
    ? ' / 예산 ' + money(policy.sessionBudgetMicros) : '';
  const unknown = usage.unpricedRequests > 0 ? ' · 비용 미확인 ' + usage.unpricedRequests + '회' : '';
  return '이번 앱 실행 추정액 ' + money(usage.accountedMicros) + cap + unknown;
}

const SKILL_LABELS = Object.freeze({
  'learning-guide': '개념 설명 및 학습 힌트',
  'code-highlight': '코드 위치 강조',
  'code-note': '코드 메모',
  'code-comment': '설명 주석',
  'workspace-management': '수업·워크스페이스 관리',
  'problem-authoring': '문제 작성',
  'test-authoring': '채점 테스트 작성',
  'external-ide': '외부 IDE 설정',
  'author-description': '문제 설명 작성',
  'author-hint': '힌트 작성',
  'author-examples': '예제 작성',
  'author-starter': '시작 코드 작성',
  'author-solution': '기준 코드 작성',
  'author-tests': '테스트 작성',
  'author-test-code': '테스트 코드 작성',
  'author-quiz': '퀴즈 작성',
  'author-review': '문제 검토'
});

export function summarizeAiSkills(entries) {
  const names = new Set();
  let fallback = false;
  for (const entry of entries) {
    if (!Array.isArray(entry?.names)) continue;
    for (const id of entry.names) if (typeof id === 'string' && Object.hasOwn(SKILL_LABELS, id)) names.add(id);
    fallback ||= ['fallback', 'tool-fallback'].includes(entry.reason);
  }
  return { labels: [...names].map(id => SKILL_LABELS[id]), fallback };
}

/** One compact disclosure per answer; Skill loading is not tool execution. */
export function createAiSkillView() {
  const element = el('details', 'aia-skill-summary');
  const title = el('summary');
  const list = el('ul');
  const entries = [];
  element.append(title, list);
  return {
    element,
    add(entry) {
      entries.push(entry);
      const { labels, fallback } = summarizeAiSkills(entries);
      if (!labels.length) return false;
      title.textContent = `참고한 AI 기능 ${labels.length}개${fallback ? ' · 자동 복구 포함' : ''}`;
      list.replaceChildren(...labels.map(label => el('li', '', label)));
      return true;
    }
  };
}

/** In-memory, bounded unsent drafts. Never written to disk or shared across students/workspaces. */
export function createAiProblemDrafts(limit = 20) {
  const drafts = new Map();
  const scope = context => context?.workspaceId ? JSON.stringify([context.workspaceId, context.studentId ?? null]) : null;
  let currentScope = null;
  const key = context => context?.allowed && context?.problemId && scope(context) ? context.problemId : null;
  return {
    switch(previous, next, value) {
      const from = scope(previous), to = scope(next);
      if (!to || from !== to || currentScope !== to) {
        drafts.clear(); currentScope = to;
        return '';
      }
      const oldKey = key(previous), newKey = key(next);
      if (oldKey) {
        drafts.delete(oldKey);
        if (typeof value === 'string' && value.trim()) drafts.set(oldKey, value);
        while (drafts.size > limit) drafts.delete(drafts.keys().next().value);
      }
      if (!next?.allowed && next?.problemId) drafts.delete(next.problemId);
      const restored = newKey ? drafts.get(newKey) || '' : '';
      if (newKey) drafts.delete(newKey);
      return restored;
    },
    clear() { drafts.clear(); currentScope = null; }
  };
}

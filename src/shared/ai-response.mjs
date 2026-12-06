import { el, action } from './dom.mjs';
import { copyMenuAction, textMenuActions } from './context-menu.mjs';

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


// Keep the original rendered signature, not the DOM after a user toggles wrapping or copies code.
const markdownSignatures = new WeakMap();
export function paintStableMarkdown(host, text, render) {
  if (typeof host.isEqualNode !== 'function') { render(host, text); return; }
  const scratch = el('div');
  render(scratch, text);
  const previous = Array.from(host.childNodes), next = Array.from(scratch.childNodes);
  let prefix = 0;
  while (prefix < previous.length && prefix < next.length) {
    const signature = markdownSignatures.get(previous[prefix]);
    const equal = signature !== undefined && typeof next[prefix].outerHTML === 'string'
      ? signature === next[prefix].outerHTML : previous[prefix].isEqualNode(next[prefix]);
    if (!equal) break;
    prefix++;
  }
  for (const node of previous.slice(prefix)) node.remove();
  for (const node of next.slice(prefix)) {
    if (typeof node.outerHTML === 'string') markdownSignatures.set(node, node.outerHTML);
    host.append(node);
  }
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
  'code-diagnosis': 'AI 진단',
  'code-relation': '코드 관계',
  'code-flow': '실행 흐름',
  'code-question': '인라인 질문',
  'code-bookmark': '코드 북마크',
  'code-focus': '코드 집중',
  'code-hint': '단계별 힌트',
  'code-checklist': '학습 체크리스트',
  'code-trace': '변수 변화 시각화',
  'code-structure': '코드 구조도',
  'code-concept': '개념 툴팁',
  'code-error-trace': '오류 원인 추적',
  'code-compare': '코드 수정 전후 비교',
  'code-understanding': '이해도 확인',
  'code-review': '맞춤형 복습',
  'code-practice': '유사 연습 문제',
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
      title.textContent = `참고한 스킬 ${labels.length}개${fallback ? ' · 자동 복구 포함' : ''}`;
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

/** Search already-authorized metadata locally, not message bodies. */
export function filterAiSessions(sessions, query = '') {
  const needle = query.trim().toLocaleLowerCase();
  return sessions.filter(session => !needle || String(session.title || '').toLocaleLowerCase().includes(needle));
}
export function aiSessionWhen(updatedAt, now = Date.now()) {
  const date = new Date(updatedAt), today = new Date(now);
  if (updatedAt == null || !Number.isFinite(date.getTime()) || !Number.isFinite(today.getTime())) return '날짜 미확인';
  const day = value => Date.UTC(value.getFullYear(), value.getMonth(), value.getDate());
  const days = Math.round((day(today) - day(date)) / 86400000);
  return days <= 0 ? '오늘' : days === 1 ? '어제' : `${days}일 전`;
}

/** Shared, cancellable non-modal history popup for the two Clio panels. */
export function createAiHistoryPopup({ element, trigger, load, isCurrent, onPick, onError, legacyLabel = false }) {
  let version = 0, sessions = [], pending = false, rows = [];
  const search = el('input', 'aia-history-search');
  search.type = 'search'; search.placeholder = '대화 제목 검색';
  search.setAttribute('aria-label', '대화 제목 검색');
  const count = el('p', 'aia-sessions-note aia-history-count');
  count.setAttribute('role', 'status');
  const list = el('div', 'aia-history-list');
  const note = el('p', 'aia-sessions-note', '대화는 7일 동안 이 PC에 저장됩니다.');
  trigger.setAttribute('aria-haspopup', 'dialog');
  function close({ focus = false } = {}) {
    version++; pending = false;
    sessions = []; rows = []; search.value = ''; list.replaceChildren();
    element.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (focus && !trigger.disabled) trigger.focus({ preventScroll: true });
  }
  function paint() {
    const visible = filterAiSessions(sessions, search.value || '');
    rows = visible.map(session => {
      const button = el('button', `aia-session${session.active ? ' is-active' : ''}`);
      button.type = 'button';
      if (session.active) button.setAttribute('aria-current', 'true');
      const title = el('span', 'aia-session-title', session.title || '제목 없는 대화');
      title.title = title.textContent;
      const when = legacyLabel && !session.workspaceId ? '이전 형식' : aiSessionWhen(session.updatedAt);
      button.append(title, el('span', 'aia-session-when', session.active ? '현재 대화 · ' + when : when));
      button.addEventListener('click', () => {
        if (pending || element.hidden || !isCurrent()) return;
        close();
        // Start in the same authorized scope, not a deferred event after a context switch.
        try { Promise.resolve(onPick(session.id)).catch(onError); } catch (error) { onError(error); }
      });
      return button;
    });
    list.replaceChildren(...rows);
    count.textContent = `대화 ${visible.length}/${sessions.length}개`;
    if (!rows.length) list.append(el('p', 'aia-sessions-note', sessions.length ? '검색 결과가 없습니다.' : '저장된 대화가 없습니다.'));
  }
  search.addEventListener('input', event => { if (!event.isComposing && !pending) paint(); });
  search.addEventListener('compositionend', () => { if (!pending) paint(); });
  element.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close({ focus: true }); return; }
    if (!['ArrowDown', 'ArrowUp'].includes(event.key) || !rows.length) return;
    event.preventDefault();
    const index = rows.indexOf(document.activeElement);
    const next = index < 0 ? (event.key === 'ArrowDown' ? 0 : rows.length - 1) : index + (event.key === 'ArrowDown' ? 1 : -1);
    if (next < 0 || next >= rows.length) search.focus(); else rows[next].focus();
  });
  async function toggle() {
    if (!element.hidden) { close({ focus: true }); return; }
    if (!isCurrent()) return;
    const request = ++version;
    pending = true; sessions = []; rows = []; search.value = '';
    search.disabled = true; count.textContent = '대화 목록을 불러오는 중…'; list.replaceChildren();
    element.replaceChildren(search, count, list, note);
    element.hidden = false; trigger.setAttribute('aria-expanded', 'true');
    try {
      const result = await load();
      if (request !== version) return;
      if (!isCurrent()) { close(); return; }
      sessions = Array.isArray(result) ? result : [];
      pending = false; search.disabled = false; paint();
      if (document.activeElement === trigger || element.contains(document.activeElement)) search.focus({ preventScroll: true });
    } catch (error) {
      if (request !== version) return;
      if (!isCurrent()) { close(); return; }
      pending = false;
      count.textContent = '대화 목록을 불러오지 못했습니다.';
      const retry = el('button', 'aia-card-button', '다시 시도'); retry.type = 'button';
      retry.addEventListener('click', () => { close(); void toggle(); });
      list.replaceChildren(retry); onError(error);
    }
  }
  return { toggle, close };
}

/** Only explicit HTTP(S) addresses; no file paths, credentials, executable schemes or network requests. */
export function aiCopyableLink(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value) || /[\x00-\x20]/.test(value)) return '';
  try {
    const url = new URL(value);
    return url.hostname && !url.username && !url.password && ['http:', 'https:'].includes(url.protocol) ? value : '';
  } catch { return ''; }
}

/** Decorate only Clio Markdown. The existing shared renderer and link policy stay unchanged. */
export function renderAiMarkdown(host, text, render) {
  render(host, text);
  for (const block of host.querySelectorAll('.markdown-code-block')) {
    const toolbar = block.querySelector('.markdown-code-toolbar');
    const source = block.querySelector('.markdown-code-source');
    if (!toolbar || !source) continue;
    source.tabIndex = 0;
    source.setAttribute('aria-label', '코드 블록 · 방향키로 스크롤');
    const wrap = el('button', 'markdown-code-copy aia-code-wrap', '줄바꿈');
    wrap.type = 'button';
    wrap.title = '긴 코드의 화면상 줄바꿈을 전환합니다. 복사되는 원본은 바뀌지 않습니다.';
    wrap.setAttribute('aria-label', '긴 코드 줄바꿈');
    wrap.setAttribute('aria-pressed', 'false');
    wrap.addEventListener('click', () => {
      const enabled = block.classList.toggle('aia-code-wrapped');
      wrap.setAttribute('aria-pressed', String(enabled));
    });
    toolbar.append(wrap);
  }
  for (const link of host.querySelectorAll('a[href]')) {
    const address = aiCopyableLink(link.getAttribute('href'));
    if (!address) continue;
    const copy = action('주소 복사', copyMenuAction('링크 주소 복사', address).run, 'aia-link-copy');
    copy.title = address;
    copy.setAttribute('aria-label', '링크 주소 복사: ' + address);
    link.after(copy);
  }
  for (const table of host.querySelectorAll('.markdown-table')) {
    table.tabIndex = 0;
    table.setAttribute('role', 'region');
    table.setAttribute('aria-label', '표 · 방향키로 스크롤');
  }
}

export function aiMarkdownMenuActions(target, log) {
  const entries = [];
  const block = target.closest?.('.markdown-code-block');
  const source = block?.querySelector('.markdown-code-source code');
  if (source && log.contains(block)) entries.push(copyMenuAction('코드 원본 복사', source.textContent));
  const link = target.closest?.('a[href]');
  const address = aiCopyableLink(link?.getAttribute('href'));
  if (address && log.contains(link)) entries.push(copyMenuAction('링크 주소 복사', address));
  return [...entries, ...(entries.length ? [null] : []), ...textMenuActions(target.closest?.('.aia-user, .aia-turn') || log, '표시된 대화 복사')];
}

export function createAiAnnouncement() {
  const element = el('span', 'aia-sr-status');
  element.setAttribute('role', 'status');
  element.setAttribute('aria-live', 'polite');
  element.setAttribute('aria-atomic', 'true');
  return { element, say(text = '') { element.textContent = text; } };
}

// Teacher drafts belong to the workspace where they were composed, not to the next AI request.
export function createAiWorkspaceDrafts(limit = 10) {
  const drafts = new Map();
  return {
    switch(previousId, nextId, value) {
      if (previousId === nextId) return value;
      if (!nextId) { drafts.clear(); return ''; }
      if (previousId) {
        drafts.delete(previousId);
        if (typeof value === 'string' && value.trim()) drafts.set(previousId, value);
        while (drafts.size > limit) drafts.delete(drafts.keys().next().value);
      }
      const restored = drafts.get(nextId) || '';
      drafts.delete(nextId);
      return restored;
    },
    clear() { drafts.clear(); }
  };
}

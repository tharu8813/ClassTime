import { bindContextMenu, buttonMenuAction, textMenuActions } from './context-menu.mjs';
import { el, action, iconButton, clear } from './dom.mjs';

// Remember filters across re-renders of the teacher workspace. One teacher window.
const memory = { query: '', filter: 'all', openRevision: null, openGroups: new Set(), armed: null };

const clip = (text, size = 18) => {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim() || '없음';
  return value.length > size ? `${value.slice(0, size)}…` : value;
};

export function isAutosave(reason) {
  return reason === 'autosave' || reason === 'save';
}

export function reasonLabel(reason) {
  if (reason === 'autosave') return '자동 저장';
  if (reason === 'save') return '저장';
  if (reason === 'manual') return '직접 저장';
  if (reason === 'ai-checkpoint') return 'AI 작업 전 저장';
  if (reason === 'ai-change') return 'AI 변경 적용';
  if (reason === 'create') return '새로 만듦';
  if (reason === 'import-legacy') return '수업 이관';
  if (reason === 'attach-library') return '라이브러리 추가';
  if (typeof reason === 'string' && reason.startsWith('restore:')) return `저장본 ${reason.slice('restore:'.length)} 복원`;
  return reason ? String(reason) : '저장';
}

export function outlineStats(outline) {
  const lessons = Array.isArray(outline?.lessons) ? outline.lessons : [];
  return {
    title: typeof outline?.title === 'string' ? outline.title : '',
    lessons: lessons.length,
    problems: lessons.reduce((count, lesson) => count + (Array.isArray(lesson?.problems) ? lesson.problems.length : 0), 0)
  };
}

function structure(outline) {
  return (outline?.lessons || []).map(lesson => `${lesson?.title || ''}\0${(lesson?.problems || []).join('\0')}`).join('\n');
}

export function changeNote(newer, older) {
  if (!older) return '첫 저장본';
  if (!newer?.outline || !older.outline) return '내용 비교 불가';
  const next = outlineStats(newer.outline), prev = outlineStats(older.outline), parts = [];
  if (next.title !== prev.title) parts.push(`이름 「${clip(prev.title)}」→「${clip(next.title)}」`);
  if (next.lessons !== prev.lessons) parts.push(`수업 ${prev.lessons}→${next.lessons}`);
  if (next.problems !== prev.problems) parts.push(`문제 ${prev.problems}→${next.problems}`);
  if (!parts.length && structure(newer.outline) !== structure(older.outline)) parts.push('수업·문제 구성 변경');
  return parts.length ? parts.join(' · ') : '코드·설정 수정';
}

export function previousEntry(entries, revision) {
  const index = entries.findIndex(entry => entry.revision === revision);
  return index >= 0 ? entries[index + 1] : undefined;
}

export function filterEntries(entries, { query = '', filter = 'all' } = {}) {
  const needle = query.trim().toLowerCase();
  return entries.filter(entry => {
    if (filter === 'auto' && !isAutosave(entry.reason)) return false;
    if (filter === 'checkpoint' && isAutosave(entry.reason)) return false;
    if (!needle) return true;
    const haystack = [
      String(entry.revision), reasonLabel(entry.reason), entry.outline?.title,
      ...(entry.outline?.lessons || []).flatMap(lesson => [lesson.title, ...(lesson.problems || [])])
    ].join('\n').toLowerCase();
    return haystack.includes(needle);
  });
}

export function groupHistory(entries, currentRevision) {
  const groups = [];
  let bucket = null;
  const flush = () => {
    if (!bucket) return;
    groups.push(bucket.items.length === 1 ? { kind: 'entry', items: bucket.items } : bucket);
    bucket = null;
  };
  for (const entry of entries) {
    if (entry.revision !== currentRevision && isAutosave(entry.reason)) (bucket ??= { kind: 'autosave', items: [] }).items.push(entry);
    else { flush(); groups.push({ kind: 'entry', items: [entry] }); }
  }
  flush();
  return groups;
}

export function formatWhen(iso, now = Date.now()) {
  const time = new Date(iso), stamp = time.getTime();
  const clock = Number.isNaN(stamp) ? '' : time.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
  const day = Number.isNaN(stamp) ? '' : time.toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' });
  const sameDay = !Number.isNaN(stamp) && time.toDateString() === new Date(now).toDateString();
  const elapsed = now - stamp;
  let rel = '';
  if (Number.isFinite(elapsed)) {
    if (elapsed < 60_000) rel = '방금';
    else if (elapsed < 3_600_000) rel = `${Math.floor(elapsed / 60_000)}분 전`;
    else if (elapsed < 86_400_000) rel = `${Math.floor(elapsed / 3_600_000)}시간 전`;
    else if (elapsed < 7 * 86_400_000) rel = `${Math.floor(elapsed / 86_400_000)}일 전`;
    else rel = day;
  }
  return { rel, clock, day: sameDay ? '오늘' : day, title: Number.isNaN(stamp) ? '' : time.toLocaleString('ko-KR') };
}

function reasonTone(reason) {
  if (reason === 'manual' || reason === 'create' || reason === 'import-legacy' || reason === 'attach-library') return 'blue';
  if (typeof reason === 'string' && reason.startsWith('restore:')) return 'warn';
  return '';
}

function counts(outline) {
  if (!outline) return '내용을 읽을 수 없음';
  const stats = outlineStats(outline);
  return `수업 ${stats.lessons} · 문제 ${stats.problems}`;
}

function presentation(entries, currentRevision) {
  const filtered = filterEntries(entries, memory);
  const flat = memory.query.trim() || memory.filter === 'auto';
  const groups = flat ? filtered.map(entry => ({ kind: 'entry', items: [entry] })) : groupHistory(filtered, currentRevision);
  return { filtered, groups };
}

function renderOutline(outline) {
  const list = el('ul', 'save-history-outline');
  if (!outline?.lessons?.length) { list.append(el('li', '', '수업이 없습니다.')); return list; }
  for (const lesson of outline.lessons) {
    const item = el('li', '', lesson.title || '수업');
    const problems = el('ul');
    if (lesson.problems?.length) for (const title of lesson.problems) problems.append(el('li', '', title || '문제'));
    else problems.append(el('li', '', '문제 없음'));
    item.append(problems);
    list.append(item);
  }
  return list;
}

function renderCard(entry, older, currentRevision, onRestore, now, redraw) {
  const current = entry.revision === currentRevision;
  const open = memory.openRevision === entry.revision;
  const when = formatWhen(entry.createdAt, now);
  const card = el('article', `save-history-card${current ? ' is-current' : ''}${open ? ' is-open' : ''}`);
  const toggle = el('button', 'save-history-toggle');
  toggle.type = 'button';
  toggle.setAttribute('aria-expanded', String(open));
  toggle.setAttribute('data-revision', String(entry.revision));
  const meta = el('span', 'save-history-meta');
  if (current) meta.append(el('span', 'pill success', '현재'));
  const tone = reasonTone(entry.reason);
  meta.append(el('span', `pill${tone ? ` ${tone}` : ''}`, reasonLabel(entry.reason)));
  const time = el('span', 'save-history-time', `${when.rel}${when.clock ? ` · ${when.clock}` : ''}`);
  time.title = when.title;
  meta.append(time);
  const titleRow = el('span', 'save-history-title-row');
  titleRow.append(el('span', 'save-history-title', entry.outline?.title || '제목 없음'), el('span', 'save-history-rev', `#${entry.revision}`));
  toggle.append(meta, titleRow, el('span', 'save-history-counts', counts(entry.outline)), el('span', 'save-history-change', changeNote(entry, older)));
  toggle.addEventListener('click', () => {
    memory.openRevision = open ? null : entry.revision;
    memory.armed = null;
    redraw();
  });
  card.append(toggle);
  bindContextMenu(card, () => [buttonMenuAction(toggle, open ? '저장 이력 접기' : '저장 이력 펼치기'), ...textMenuActions(card, '표시된 저장 정보 복사')]);
  if (!open) return card;
  const body = el('div', 'save-history-body');
  body.append(renderOutline(entry.outline));
  if (!current) {
    const armed = memory.armed === entry.revision;
    body.append(el('p', 'save-history-note small-muted', armed
      ? '이 내용으로 되돌립니다. 지금 작업은 지우지 않고 새 저장본으로 남습니다.'
      : '되돌리기 전에 수업과 문제를 확인하세요.'));
    const actions = el('div', 'save-history-actions');
    if (!armed) actions.append(action('이 저장본으로 복원', () => { memory.armed = entry.revision; redraw(); }, 'button subtle compact'));
    else actions.append(
      action('복원', () => onRestore?.(entry.revision), 'button primary compact'),
      action('취소', () => { memory.armed = null; redraw(); }, 'button subtle compact'));
    body.append(actions);
  }
  card.append(body);
  return card;
}

function renderGroup(group, entries, currentRevision, onRestore, now, redraw) {
  const newest = group.items[0], oldest = group.items.at(-1);
  const key = newest.revision;
  const from = formatWhen(oldest.createdAt, now), to = formatWhen(newest.createdAt, now);
  const details = el('details', 'save-history-group');
  if (memory.openGroups.has(key)) details.open = true;
  const summary = el('summary');
  const label = group.items.every(item => item.reason === 'autosave') ? '자동 저장' : '저장';
  const range = from.day === to.day ? `${to.day} ${from.clock}–${to.clock}` : `${from.day} ${from.clock} – ${to.day} ${to.clock}`;
  summary.append(el('span', 'save-history-title', `${label} ${group.items.length}건`), el('span', 'save-history-time', range));
  const before = previousEntry(entries, oldest.revision);
  summary.append(el('span', 'save-history-change', changeNote(newest, before)));
  details.append(summary);
  details.addEventListener('toggle', () => { if (details.open) memory.openGroups.add(key); else memory.openGroups.delete(key); });
  const nested = el('div', 'save-history-list');
  for (const entry of group.items) nested.append(renderCard(entry, previousEntry(entries, entry.revision), currentRevision, onRestore, now, redraw));
  details.append(nested);
  return details;
}

export function mountSaveHistory(host, options) {
  clear(host);
  host.classList?.add?.('save-history');
  const summary = el('p', 'save-history-summary');
  const head = el('div', 'save-history-head');
  head.append(summary, iconButton('refresh', '저장 이력 새로고침', () => options.onRefresh?.()));
  const search = el('input', 'field-input save-history-search');
  search.type = 'search';
  search.placeholder = '수업, 문제, 저장본 번호';
  search.setAttribute('aria-label', '저장 이력 검색');
  search.value = memory.query;
  const filters = el('div', 'save-history-filters');
  filters.setAttribute('role', 'group');
  filters.setAttribute('aria-label', '저장 이력 필터');
  const filterButtons = new Map();
  for (const [id, label] of [['all', '전체'], ['checkpoint', '직접·복원'], ['auto', '자동 저장']]) {
    const button = el('button', 'button subtle compact', label);
    button.type = 'button';
    button.addEventListener('click', () => { memory.filter = id; memory.openRevision = null; memory.armed = null; draw(); });
    filterButtons.set(id, button);
    filters.append(button);
  }
  const list = el('div', 'save-history-list');
  host.append(head, search, filters, list);
  search.addEventListener('input', () => { memory.query = search.value; memory.openRevision = null; memory.armed = null; draw(); });
  let current = options;
  const draw = () => {
    if (current.workspaceId && memory.workspaceId !== current.workspaceId) {
      memory.workspaceId = current.workspaceId;
      memory.query = ''; memory.filter = 'all'; memory.openRevision = null; memory.armed = null; memory.openGroups = new Set();
      search.value = '';
    }
    const entries = Array.isArray(current.entries) ? current.entries : [];
    const { filtered, groups } = presentation(entries, current.currentRevision);
    summary.textContent = filtered.length === entries.length
      ? `저장본 ${entries.length}개 · 현재 #${current.currentRevision}`
      : `${filtered.length}개 표시 · 전체 ${entries.length}개 · 현재 #${current.currentRevision}`;
    for (const [id, button] of filterButtons) button.setAttribute('aria-pressed', String(id === memory.filter));
    clear(list);
    if (!groups.length) {
      list.append(el('p', 'small-muted save-history-empty', entries.length ? '이 조건에 맞는 저장본이 없습니다.' : '아직 저장본이 없습니다.'));
      return;
    }
    const now = current.now || Date.now();
    const olderFor = entry => {
      const source = memory.filter === 'checkpoint' ? filtered : entries;
      const index = source.findIndex(item => item.revision === entry.revision);
      return index >= 0 ? source[index + 1] : undefined;
    };
    for (const group of groups) {
      list.append(group.kind === 'autosave'
        ? renderGroup(group, entries, current.currentRevision, current.onRestore, now, draw)
        : renderCard(group.items[0], olderFor(group.items[0]), current.currentRevision, current.onRestore, now, draw));
    }
  };
  host._redraw = next => { if (next) current = next; draw(); };
  draw();
}

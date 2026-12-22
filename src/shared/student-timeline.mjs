import { bindContextMenu, menuAction, buttonMenuAction, buttonMenuActions, copyMenuAction, textMenuActions, visibleText } from './context-menu.mjs';
import { el, action, clear, formatWhen, iconButton } from './dom.mjs';
import { monacoLanguageId } from './editor-style.mjs';
import { svgIcon } from './icons.mjs';
import { skeletonText } from './skeleton.mjs';

const labels = { code: '코드 저장', run: '실행', check: '정답 확인', practice: '연습 확인', ai: 'AI 질문' };
const icons = { code: 'save', run: 'play', check: 'check', practice: 'checkCircle', ai: 'sparkle' };
const fileLanguages = new Map(Object.entries({ java: 'java', py: 'python', cs: 'csharp', c: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp' }));
const DISPLAY_LIMIT = 10;
const filters = [
  ['전체', []], ['코드', ['code']], ['실행·채점', ['run', 'check', 'practice']], ['AI', ['ai']]
];
const dateFormat = new Intl.DateTimeFormat('ko-KR', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', hourCycle: 'h23' });

export function renderStudentTimeline(host, load, { monaco, language } = {}) {
  let recent = [], records = [], filter = 0, index = -1, timer = null, revision = 0, disposed = false;
  let baselines = new Map(), inspected, diff, models = [], revealChange = false, hasBaseline = false;
  const slot = el('div', 'timeline-inspector-slot'), inspector = el('section', 'timeline-inspector');
  const dialog = el('dialog', 'timeline-dialog');
  dialog.setAttribute('aria-label', '학습 기록 상세 보기');
  const header = el('header', 'timeline-detail-header');
  const heading = el('div', 'timeline-detail-heading');
  const meta = el('div', 'timeline-detail-meta'), title = el('h3', 'timeline-detail-title');
  const kind = el('span', 'timeline-detail-kind'), time = el('time', 'timeline-detail-time');
  const expand = iconButton('maximize', '기록 크게 보기', () => {
    dialog.append(inspector);
    expand.hidden = true; close.hidden = false;
    dialog.showModal();
  });
  expand.setAttribute('aria-haspopup', 'dialog');
  const close = iconButton('close', '큰 화면 닫기', () => dialog.close());
  close.hidden = true;
  dialog.addEventListener('close', () => {
    if (disposed) return;
    slot.append(inspector);
    close.hidden = true; expand.hidden = false;
    expand.focus();
  });
  meta.append(kind, time);
  heading.append(meta, title);
  header.append(heading, expand, close);
  const stats = el('div', 'timeline-diff-stats');
  const statsText = el('span', 'timeline-diff-label');
  const added = el('span', 'timeline-added'), removed = el('span', 'timeline-removed');
  added.setAttribute('role', 'img');
  removed.setAttribute('role', 'img');
  stats.append(statsText, added, removed);
  const controls = el('div', 'timeline-controls');
  const track = el('input', 'timeline-track');
  track.type = 'range'; track.min = '0'; track.step = '1';
  track.setAttribute('aria-label', '학습 기록 재생 위치');
  const previous = iconButton('left', '이전 기록', () => seek(index - 1));
  const next = iconButton('right', '다음 기록', () => seek(index + 1));
  const play = action('', () => {
    if (timer) { stop(); return; }
    if (records.length < 2) return;
    if (index === records.length - 1) seek(0);
    timer = setInterval(() => {
      seek(index + 1, true);
      if (index === records.length - 1) stop();
    }, 850);
    updatePlay();
  }, 'button subtle compact timeline-play');
  const position = el('span', 'timeline-position');
  const state = el('div', 'timeline-state');
  const summary = el('p', 'timeline-state-message');
  summary.append(skeletonText('학습 기록을 불러오는 중입니다.', 'long'));
  summary.setAttribute('role', 'status');
  const retry = action('다시 불러오기', () => refresh(), 'button subtle compact', 'refresh');
  retry.hidden = true;
  state.append(summary, retry);
  const history = el('section', 'timeline-history');
  const historyHeading = el('header', 'timeline-history-header');
  const count = el('span', 'timeline-count');
  historyHeading.append(el('h3', '', '최근 기록'), count);
  const filterBar = el('div', 'timeline-filters');
  filterBar.setAttribute('role', 'group');
  filterBar.setAttribute('aria-label', '기록 유형');
  const filterButtons = filters.map(([label], choice) => action(label, () => {
    if (choice === filter) return;
    const selected = records[index]?.id;
    filter = choice;
    renderList(selected);
  }, 'button subtle compact'));
  filterBar.append(...filterButtons);
  const list = el('div', 'timeline-list'), preview = el('pre', 'timeline-preview code-preview');
  const emptyFilter = el('p', 'timeline-filter-empty', '이 유형의 기록이 없습니다.');
  const codePreview = el('div', 'timeline-code-diff');
  preview.tabIndex = 0;
  preview.setAttribute('aria-label', '선택한 기록 내용');
  const transport = el('div', 'timeline-transport');
  transport.append(previous, play, next);
  controls.append(transport, track, position);
  inspector.append(header, stats, preview, codePreview, controls);
  inspector.hidden = history.hidden = true;
  slot.append(inspector);
  history.append(historyHeading, filterBar, list, emptyFilter);
  host.append(state, slot, history, dialog);
  function updatePlay() {
    const label = timer ? '일시 정지' : '기록 재생';
    play.replaceChildren(svgIcon(timer ? 'pause' : 'play'));
    play.title = label;
    play.setAttribute('aria-label', label);
  }
  function stop() {
    if (!timer) return;
    clearInterval(timer); timer = null;
    updatePlay();
  }
  function showDiffChanges() {
    if (!revealChange) return;
    const changes = diff.getLineChanges();
    if (!changes) return;
    revealChange = false;
    if (hasBaseline) {
      let insertions = 0, deletions = 0;
      for (const change of changes) {
        if (change.modifiedEndLineNumber) insertions += change.modifiedEndLineNumber - change.modifiedStartLineNumber + 1;
        if (change.originalEndLineNumber) deletions += change.originalEndLineNumber - change.originalStartLineNumber + 1;
      }
      statsText.textContent = changes.length ? '이전 저장과 비교' : '변경된 줄 없음';
      added.textContent = `+${insertions}`;
      removed.textContent = `−${deletions}`;
      added.setAttribute('aria-label', `추가 ${insertions}줄`);
      removed.setAttribute('aria-label', `삭제 ${deletions}줄`);
      added.hidden = removed.hidden = !changes.length;
    }
    if (changes.length) diff.getModifiedEditor().revealLineInCenter(Math.max(1, changes[0].modifiedStartLineNumber));
  }
  function showPreview(entry, before) {
    const text = entry?.text ?? '';
    const showDiff = entry?.kind === 'code' && language && monaco?.editor?.createDiffEditor;
    preview.hidden = !entry || Boolean(showDiff);
    preview.textContent = showDiff || !entry ? '' : text || '기록된 내용이 없습니다.';
    codePreview.hidden = !showDiff;
    stats.hidden = !showDiff;
    added.hidden = removed.hidden = true;
    if (models.length) {
      revealChange = false;
      diff.setModel(null);
      for (const model of models) model.dispose();
      models = [];
    }
    if (!showDiff) return;
    if (!diff) {
      diff = monaco.editor.createDiffEditor(codePreview, {
        readOnly: true, automaticLayout: true, renderSideBySide: false, renderIndicators: true,
        ignoreTrimWhitespace: false, diffWordWrap: 'on', originalAriaLabel: '저장 전 코드', modifiedAriaLabel: '저장 후 코드',
        minimap: { enabled: false }, lineNumbersMinChars: 3, fontSize: 12, scrollBeyondLastLine: false,
        renderMarginRevertIcon: false, renderGutterMenu: false, stickyScroll: { enabled: false }
      });
      diff.onDidUpdateDiff?.(showDiffChanges);
    }
    hasBaseline = before !== undefined;
    statsText.textContent = hasBaseline ? '이전 저장과 비교' : '비교할 이전 저장이 없습니다.';
    const extension = entry.title.split('.').at(-1).toLowerCase();
    const mode = monacoLanguageId(fileLanguages.get(extension) || language);
    models = [monaco.editor.createModel(before ?? text, mode), monaco.editor.createModel(text, mode)];
    revealChange = true;
    diff.setModel({ original: models[0], modified: models[1] });
  }
  function seek(target, playing = false) {
    if (!playing) stop();
    index = records.length ? Math.max(0, Math.min(target, records.length - 1)) : -1;
    const entry = records[index];
    inspector.hidden = !entry;
    if (!entry && dialog.open) dialog.close();
    previous.disabled = index <= 0;
    next.disabled = !entry || index === records.length - 1;
    controls.hidden = play.disabled = track.disabled = records.length < 2;
    track.max = String(Math.max(0, records.length - 1));
    track.value = String(Math.max(0, index));
    title.textContent = title.title = entry?.title || '';
    kind.textContent = entry ? labels[entry.kind] || entry.kind : '';
    time.textContent = entry ? formatWhen(entry.createdAt) : '';
    time.dateTime = entry?.createdAt || '';
    position.textContent = entry ? `${index + 1}/${records.length}` : '';
    const before = baselines.get(entry?.id);
    if (inspected?.id !== entry?.id || inspected?.text !== entry?.text || inspected?.before !== before) {
      showPreview(entry, before);
      inspected = entry && { id: entry.id, text: entry.text, before };
    }
    track.setAttribute('aria-valuetext', `${position.textContent} ${kind.textContent} ${title.textContent}`.trim());
    for (const row of list.children) {
      const current = row.dataset.entry === String(entry?.id);
      row.setAttribute('aria-current', String(current));
    }
  }
  updatePlay();
  track.addEventListener('input', () => seek(Number(track.value)));
  function renderList(selected) {
    const [, kinds] = filters[filter];
    records = filter ? recent.filter(item => kinds.includes(item.kind)) : recent;
    for (const [choice, button] of filterButtons.entries()) button.setAttribute('aria-pressed', String(choice === filter));
    history.hidden = !recent.length;
    state.hidden = retry.hidden && Boolean(recent.length);
    if (retry.hidden) summary.textContent = '코드를 저장하거나 실행하면 여기에 기록이 남습니다.';
    count.textContent = `${records.length}개`;
    const focused = Array.from(list.children).find(row => row === document.activeElement)?.dataset.entry;
    clear(list);
    for (let i = records.length - 1; i >= 0; i--) {
      const item = records[i], label = labels[item.kind] || item.kind;
      const failed = ['check', 'practice'].includes(item.kind) && item.title !== '통과';
      const row = action('', () => seek(i), `button subtle timeline-entry kind-${item.kind}${failed ? ' failed' : ''}`, failed ? 'close' : icons[item.kind]);
      const text = el('span', 'timeline-entry-text'), top = el('span', 'timeline-entry-top');
      const date = new Date(item.createdAt);
      const timestamp = el('time', 'timeline-entry-time', Number.isNaN(date.getTime()) ? '' : dateFormat.format(date));
      timestamp.dateTime = item.createdAt;
      top.append(el('span', 'timeline-entry-kind', label), timestamp);
      text.append(el('strong', 'timeline-entry-title', item.title), top);
      row.append(text);
      row.title = item.title;
      row.setAttribute('aria-label', `${label} ${item.title} ${formatWhen(item.createdAt)}`);
      row.dataset.entry = String(item.id);
      bindContextMenu(row, () => [buttonMenuAction(row, '기록 보기'), copyMenuAction('기록 제목 복사', item.title), ...(typeof item.text === 'string' && item.text ? [copyMenuAction('기록 내용 복사', item.text)] : [])]);
      list.append(row);
      if (row.dataset.entry === focused) row.focus({ preventScroll: true });
    }
    emptyFilter.hidden = !!records.length;
    const restored = records.findIndex(item => item.id === selected);
    seek(restored < 0 ? records.length - 1 : restored);
  }
  async function refresh() {
    const request = ++revision;
    try {
      const updated = await load();
      if (request !== revision) return;
      if (!Array.isArray(updated)) throw new Error('기록 형식 오류');
      const visible = updated.slice(-DISPLAY_LIMIT);
      const wasError = !retry.hidden;
      retry.hidden = true;
      if (!wasError && recent.length && recent.length === visible.length && recent.at(-1).id === visible.at(-1).id && recent.at(-1).text === visible.at(-1).text) return;
      const selected = index === records.length - 1 && !timer ? null : records[index]?.id;
      const previousCode = new Map();
      baselines = new Map();
      for (const item of updated) {
        if (item.kind !== 'code') continue;
        baselines.set(item.id, item.beforeText ?? previousCode.get(item.title));
        previousCode.set(item.title, item.text);
      }
      recent = visible;
      renderList(selected);
    } catch {
      if (request !== revision) return;
      state.hidden = retry.hidden = false;
      summary.textContent = '학습 기록을 불러오지 못했습니다.';
    }
  }
  return {
    refresh,
    dispose() {
      disposed = true; revision++; stop();
      if (dialog.open) dialog.close();
      showPreview(null);
      diff?.dispose();
    }
  };
}

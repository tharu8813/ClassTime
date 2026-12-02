import { el, action, clear, iconButton } from './dom.mjs';

const labels = { code: '코드 저장', run: '실행', check: '정답 확인', practice: '연습 확인', ai: 'AI 질문' };
const icons = { code: 'save', run: 'play', check: 'check', practice: 'checkCircle', ai: 'sparkle' };

export function renderStudentTimeline(host, load) {
  let records = [], index = -1, timer = null, revision = 0;
  const controls = el('div', 'timeline-controls');
  const track = el('input', 'timeline-track');
  track.type = 'range'; track.min = '0'; track.step = '1';
  track.setAttribute('aria-label', '학습 기록 재생 위치');
  const previous = iconButton('left', '이전 기록', () => seek(index - 1));
  const next = iconButton('right', '다음 기록', () => seek(index + 1));
  const play = action('', () => {
    if (timer) { stop(); return; }
    if (index === records.length - 1) seek(0);
    playLabel.textContent = '일시 정지';
    timer = setInterval(() => {
      seek(index + 1, true);
      if (index === records.length - 1) stop();
    }, 850);
  }, 'button subtle compact', 'play');
  const playLabel = el('span', '', '기록 재생');
  play.append(playLabel);
  const summary = el('p', 'small-muted', '학습 기록을 불러오는 중입니다.');
  summary.setAttribute('role', 'status');
  const list = el('div', 'timeline-list'), preview = el('pre', 'timeline-preview code-preview');
  preview.tabIndex = 0;
  preview.setAttribute('aria-label', '선택한 기록 내용');
  controls.append(previous, play, next, track);
  host.append(el('h3', '', '코드와 실행 타임라인'), controls, summary, preview, list);
  function stop() {
    clearInterval(timer); timer = null;
    playLabel.textContent = '기록 재생';
  }
  function seek(target, playing = false) {
    if (!playing) stop();
    index = records.length ? Math.max(0, Math.min(target, records.length - 1)) : -1;
    const entry = records[index];
    preview.hidden = !entry;
    previous.disabled = index <= 0;
    next.disabled = !entry || index === records.length - 1;
    play.disabled = track.disabled = records.length < 2;
    track.max = String(Math.max(0, records.length - 1));
    track.value = String(Math.max(0, index));
    summary.textContent = entry ? `${index + 1} / ${records.length} · ${labels[entry.kind]} · ${entry.title}` : '아직 저장하거나 실행한 기록이 없습니다.';
    track.setAttribute('aria-valuetext', summary.textContent);
    preview.textContent = entry?.text || '';
    for (const row of list.children) {
      const current = row.dataset.entry === String(entry?.id);
      row.setAttribute('aria-current', String(current));
      row.classList?.toggle?.('selected', current);
      if (current && !playing) row.scrollIntoView?.({ block: 'nearest' });
    }
    preview.classList?.toggle?.('has-entry', Boolean(entry));
  }
  seek(-1);
  summary.textContent = '학습 기록을 불러오는 중입니다.';
  track.addEventListener('input', () => seek(Number(track.value)));
  return {
    async refresh() {
      const request = ++revision;
      try {
        const updated = await load();
        if (request !== revision || !Array.isArray(updated)) return;
        // Autosaves within a minute update the newest code entry in place (same id, new text).
        if (records.length === updated.length && records.at(-1)?.id === updated.at(-1)?.id && records.at(-1)?.text === updated.at(-1)?.text && records.length) return;
        const selected = index === records.length - 1 && !timer ? null : records[index]?.id;
        records = updated;
        clear(list);
        for (let i = records.length - 1; i >= 0; i--) {
          const item = records[i];
          // Kind and time on one line, the problem/file title under it; the selected row is highlighted.
          const row = action('', () => seek(i), `button subtle timeline-entry kind-${item.kind}`, icons[item.kind]);
          const text = el('span', 'timeline-entry-text'), top = el('span', 'timeline-entry-top');
          top.append(el('strong', 'timeline-entry-kind', labels[item.kind] || item.kind), el('span', 'timeline-entry-time', new Date(item.createdAt).toLocaleTimeString()));
          text.append(top, el('span', 'timeline-entry-title', item.title));
          row.append(text);
          row.setAttribute('aria-label', `${labels[item.kind]} · ${item.title} · ${new Date(item.createdAt).toLocaleTimeString()}`);
          row.dataset.entry = String(item.id);
          list.append(row);
        }
        const restored = records.findIndex(item => item.id === selected);
        seek(restored < 0 ? records.length - 1 : restored);
      } catch {
        if (request === revision) summary.textContent = '학습 기록을 불러오지 못했습니다.';
      }
    },
    dispose() { revision++; stop(); }
  };
}

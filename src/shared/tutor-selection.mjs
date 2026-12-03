import { el } from './dom.mjs';
import { svgIcon } from './icons.mjs';

const mix = (a, b, t) => a + (b - a) * t;
const ease = t => t * t * (3 - 2 * t);
let movingCursors = 0;

function createTutorCursor() {
  const reducedMotion = !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const cursor = el('div', 'clio-selection-cursor');
  cursor.setAttribute('aria-hidden', 'true');
  cursor.append(svgIcon('tutorPointer'), el('span', '', '클리오 AI'));
  let frame, point, moving = false;
  if (!reducedMotion) document.body.append(cursor);

  function place(next, opacity = 1) {
    if (!next) return;
    point = next;
    cursor.style.transform = `translate3d(${next.x}px, ${next.y}px, 0)`;
    cursor.style.opacity = String(opacity);
  }

  function fly(from, to, progress, opacity = 1) {
    const t = ease(progress);
    const arc = Math.min(36, Math.hypot(to.x - from.x, to.y - from.y) * 0.12);
    place({ x: mix(from.x, to.x, t), y: mix(from.y, to.y, t) - Math.sin(Math.PI * t) * arc }, opacity);
  }

  function stop() {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    if (!moving) return;
    moving = false;
    if (--movingCursors === 0) document.body.classList.remove('clio-cursor-moving');
  }

  function animate(duration, draw, done, { vignette = true } = {}) {
    if (!vignette) stop();
    else if (frame !== undefined) cancelAnimationFrame(frame);
    if (vignette && !moving) {
      moving = true;
      if (++movingCursors === 1) document.body.classList.add('clio-cursor-moving');
    }
    let began, previous;
    function tick(now) {
      began ??= now;
      const progress = Math.min(1, (now - began) / duration);
      draw(progress, previous === undefined ? 16 : now - previous);
      previous = now;
      if (progress < 1) frame = requestAnimationFrame(tick);
      else { frame = undefined; done(); }
    }
    frame = requestAnimationFrame(tick);
  }

  return { cursor, reducedMotion, get point() { return point; }, place, fly, animate, stop,
    remove() { stop(); cursor.remove(); } };
}

export function showTutorSelection(editor, monaco, model, range, getOrigin, initialPoint = null) {
  let start = model.getOffsetAt(range.getStartPosition());
  let end = model.getOffsetAt(range.getEndPosition());
  const selection = editor.createDecorationsCollection();
  const motion = createTutorCursor();
  const { cursor, reducedMotion, place, fly, animate } = motion;
  let phase = 'approach', selectedTo = -1, cleared = false;
  editor.revealRangeInCenterIfOutsideViewport(range, monaco.editor.ScrollType.Immediate);

  function paintSelection(to = end) {
    if (cleared || to <= start || to === selectedTo) return;
    selectedTo = to;
    selection.set([{
      range: monaco.Range.fromPositions(model.getPositionAt(start), model.getPositionAt(to)),
      options: { className: 'clio-code-selection' }
    }]);
  }

  function editorPoint(offset) {
    const box = editor.getDomNode()?.getBoundingClientRect();
    const visible = editor.getScrolledVisiblePosition(model.getPositionAt(offset));
    if (!box || !visible) return null;
    return { x: box.left + visible.left, y: box.top + visible.top + visible.height * 0.55,
      visible: visible.top >= 0 && visible.top < box.height && visible.left >= 0 && visible.left < box.width };
  }

  function followEnd() {
    if (phase !== 'waiting' || reducedMotion) return;
    const endPoint = editorPoint(end);
    place(endPoint, endPoint?.visible ? 1 : 0);
  }

  function finishDrag() {
    paintSelection();
    phase = 'waiting';
    motion.stop();
    cursor.classList.remove('is-dragging');
    followEnd();
  }

  function drag() {
    phase = 'dragging';
    cursor.classList.add('is-dragging');
    animate(Math.min(1250, 500 + (end - start) * 3 + (range.endLineNumber - range.startLineNumber) * 75), (progress, elapsed) => {
      const offset = mix(start, end, ease(progress));
      const edge = Math.floor(offset);
      const from = editorPoint(edge);
      const to = edge < end ? editorPoint(edge + 1) : from;
      if (from && to) {
        const step = offset - edge;
        const next = { x: mix(from.x, to.x, step), y: mix(from.y, to.y, step) };
        const follow = 1 - Math.exp(-elapsed / 20);
        const point = motion.point;
        place(point ? { x: mix(point.x, next.x, follow), y: mix(point.y, next.y, follow) } : next);
      }
      paintSelection(edge);
    }, finishDrag);
  }

  function returnToClio() {
    if (phase === 'returning' || phase === 'done') return;
    if (!cleared) paintSelection();
    phase = 'returning';
    cursor.classList.remove('is-dragging');
    const from = motion.point;
    function finish() { motion.remove(); phase = 'done'; }
    if (reducedMotion || !from || !getOrigin?.()) { finish(); return; }
    animate(460, progress => fly(from, getOrigin?.() || from, progress, Math.min(1, (1 - progress) * 4)), finish, { vignette: false });
  }

  const change = model.onDidChangeContent(event => {
    if (cleared) return;
    const touches = ({ rangeOffset, rangeLength }) => rangeLength
      ? rangeOffset < end && rangeOffset + rangeLength > start
      : rangeOffset >= start && rangeOffset <= end;
    if (event.isFlush || event.changes.some(touches)) {
      cleared = true;
      selection.clear();
      returnToClio();
      return;
    }
    const shift = event.changes.reduce((amount, edit) => edit.rangeOffset < start ? amount + edit.text.length - edit.rangeLength : amount, 0);
    start += shift;
    end += shift;
    if (selectedTo >= 0) selectedTo += shift;
    followEnd();
  });
  const chosen = editor.onDidChangeCursorSelection(event => {
    if (event.selection.isEmpty() || cleared) return;
    const from = model.getOffsetAt(event.selection.getStartPosition());
    const to = model.getOffsetAt(event.selection.getEndPosition());
    if (from < end && to > start) returnToClio();
  });
  const scrolled = editor.onDidScrollChange(followEnd);
  const layout = editor.onDidLayoutChange(followEnd);

  if (reducedMotion) finishDrag();
  else {
    const target = editorPoint(start);
    const origin = initialPoint || getOrigin?.();
    place(origin || target, origin && !initialPoint ? 0 : 1);
    if (origin && target) {
      const duration = Math.min(680, 380 + Math.hypot(target.x - origin.x, target.y - origin.y) * 0.35);
      animate(duration, progress => fly(initialPoint || getOrigin?.() || origin, editorPoint(start) || target,
        progress, initialPoint ? 1 : Math.min(1, progress * 4)), drag);
    } else drag();
  }

  return () => {
    change.dispose(); chosen.dispose(); scrolled.dispose(); layout.dispose();
    motion.remove();
    selection.clear();
  };
}

export function showTutorComment(editor, monaco, range, line, getOrigin, complete) {
  const motion = createTutorCursor();
  if (motion.reducedMotion) {
    let cancelled = false;
    queueMicrotask(() => { if (!cancelled) complete(null); });
    return () => { cancelled = true; };
  }

  const row = el('div', 'clio-typing-row');
  const text = el('span', 'clio-typing-text');
  row.append(text);
  row.setAttribute('aria-hidden', 'true');
  editor.applyFontInfo(row);
  let zone;
  editor.changeViewZones(accessor => {
    zone = accessor.addZone({ afterLineNumber: range.startLineNumber - 1, heightInLines: 1, domNode: row });
  });
  editor.revealRangeInCenterIfOutsideViewport(range, monaco.editor.ScrollType.Immediate);

  function removeZone() {
    if (zone === undefined) return;
    editor.changeViewZones(accessor => accessor.removeZone(zone));
    zone = undefined;
  }

  function pointAtText() {
    const box = text.getBoundingClientRect();
    return { x: box.right, y: box.top + box.height * 0.55 };
  }

  function finish() {
    const point = motion.point;
    removeZone();
    motion.remove();
    complete(point);
  }

  const characters = Array.from(line);
  function type() {
    motion.animate(Math.min(2400, Math.max(600, characters.length * 30)), progress => {
      text.textContent = characters.slice(0, Math.floor(progress * characters.length)).join('');
      motion.place(pointAtText());
    }, finish);
  }

  const origin = getOrigin?.();
  if (origin) {
    motion.place(origin, 0);
    motion.animate(470, progress => motion.fly(getOrigin?.() || origin, pointAtText(), progress, Math.min(1, progress * 4)), type);
  } else type();

  return () => { removeZone(); motion.remove(); };
}

import { el } from './dom.mjs';
import { svgIcon } from './icons.mjs';
import { ANNOTATION_TOOLS } from '../../core/ai/tutor-tools.cjs';

const mix = (a, b, t) => a + (b - a) * t;
const ease = t => t * t * (3 - 2 * t);
let movingCursors = 0;
const editorSelections = new WeakMap();

function trackTutorSelection(editor, monaco, entry) {
  let state = editorSelections.get(editor);
  if (!state) {
    state = { decoration: editor.createDecorationsCollection(), entries: new Set() };
    editorSelections.set(editor, state);
  }
  state.entries.add(entry);
  function paintExtras() {
    const model = editor.getModel?.() ?? entry.model;
    const active = [...state.entries].filter(item => item.model === model && item.span());
    const connected = active.filter(item => item.groupId && item.kind === 'relation');
    if (!connected.length || !document.createElementNS) { state.lines?.remove(); state.lines = null; return; }
    const box = editor.getDomNode()?.getBoundingClientRect();
    if (!box || !box.width || !box.height) { state.lines?.remove(); state.lines = null; return; }
    const groups = new Map();
    for (const item of connected) {
      const list = groups.get(item.groupId) || []; list.push(item); groups.set(item.groupId, list);
    }
    const edges = [];
    const point = item => {
      const p = editor.getScrolledVisiblePosition(model.getPositionAt(item.range().start));
      if (!p || p.top < 0 || p.top + p.height > box.height || p.left < 0 || p.left >= box.width) return null;
      return { x: p.left, y: p.top + p.height / 2 };
    };
    for (const list of groups.values()) {
      list.sort((a, b) => a.order - b.order);
      for (let i = 1; i < list.length; i++) {
        if (list[i].order !== list[i-1].order + 1) continue;
        const a = point(list[i-1]), b = point(list[i]);
        if (a && b) edges.push({ a, b, kind: list[i].kind });
      }
    }
    if (!edges.length) { state.lines?.remove(); state.lines = null; return; }
    const ns = 'http://www.w3.org/2000/svg';
    if (!state.lines) { state.lines = document.createElementNS(ns, 'svg'); state.lines.setAttribute('class', 'clio-relation-lines'); state.lines.setAttribute('aria-hidden', 'true'); document.body.append(state.lines); }
    Object.assign(state.lines.style, { left: box.left + 'px', top: box.top + 'px', width: box.width + 'px', height: box.height + 'px' });
    state.lines.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`);
    state.lines.replaceChildren(...edges.flatMap(({ a, b, kind }) => {
      const path = document.createElementNS(ns, 'path');
      const x = Math.min(box.width - 12, Math.max(a.x,b.x)+32);
      const d = `M ${a.x} ${a.y} C ${x} ${a.y}, ${x} ${b.y}, ${b.x} ${b.y}`;
      path.setAttribute('d',d);
      path.setAttribute('class','clio-edge-'+kind);
      const halo=document.createElementNS(ns,'path'); halo.setAttribute('d',d); halo.setAttribute('class','clio-edge-halo');
      const endpoint=document.createElementNS(ns,'circle'); endpoint.setAttribute('cx',String(b.x)); endpoint.setAttribute('cy',String(b.y)); endpoint.setAttribute('r','3'); endpoint.setAttribute('class','clio-edge-endpoint');
      return [halo,path,endpoint];
    }));
  }
  function paint() {
    const model = editor.getModel?.() ?? entry.model;
    const spans = [...state.entries].filter(item => item.model === model).map(item => item.span()).filter(Boolean)
      .sort((a, b) => a.start - b.start || a.end - b.end);
    const merged = [];
    for (const span of spans) {
      const previous = merged.at(-1);
      if (previous && span.start < previous.end) {
        previous.end = Math.max(previous.end, span.end);
        if (span.style.includes('is-landed')) previous.style = span.style;
      } else merged.push(span);
    }
    if (!merged.length) { state.decoration.clear(); paintExtras(); return; }
    const decorations = merged.map(({ start, end, style }) => ({
      range: monaco.Range.fromPositions(model.getPositionAt(start), model.getPositionAt(end)),
      options: { className: style, stickiness: monaco.editor.TrackedRangeStickiness?.NeverGrowsWhenTypingAtEdges }
    }));
    for (const item of state.entries) {
      if (item.model !== model || item.kind || !item.span() || !item.note) continue;
      const { start, end } = item.range();
      const safe = item.note.replace(/[\\`*_{}\[\]()#+.!<>|~]/g, char => '\\' + char);
      decorations.push({ range: monaco.Range.fromPositions(model.getPositionAt(start), model.getPositionAt(end)),
        options: { hoverMessage: { value: safe, isTrusted: false, supportHtml: false }, stickiness: monaco.editor.TrackedRangeStickiness?.NeverGrowsWhenTypingAtEdges } });
    }
    const focused = [...state.entries].filter(item => item.model === model && item.kind === 'focus' && item.span()).at(-1);
    if (focused && model.getLineCount && model.getLineMaxColumn) {
      const start = model.getPositionAt(focused.range().start).lineNumber;
      const end = model.getPositionAt(focused.range().end).lineNumber;
      for (const [first, last] of [[1, start - 1], [end + 1, model.getLineCount()]]) {
        if (first <= last) decorations.push({ range: new monaco.Range(first, 1, last, model.getLineMaxColumn(last)), options: { inlineClassName: 'clio-focus-dim' } });
      }
    }
    state.decoration.set(decorations);
    paintExtras();
  }
  function duplicates() {
    const range = entry.range();
    return [...state.entries].filter(item => {
      const other = item.range();
      return item.model === entry.model && item.kind === entry.kind && item.groupId === entry.groupId && other.start === range.start && other.end === range.end;
    });
  }
  return { paint, paintExtras, isPrimary: () => duplicates()[0] === entry,
    dismiss() { for (const item of duplicates()) item.dismiss(); }, remove() {
    state.entries.delete(entry);
    paint();
    if (!state.entries.size) editorSelections.delete(editor);
  } };
}

/**
 * Cumulative progress at which each character appears, so typing has a human rhythm:
 * spaces are a little slower, punctuation is followed by a short pause and each key varies slightly.
 * The schedule always ends at 1, so the whole text is typed in the given duration.
 */
export function typingSchedule(characters) {
  const weights = characters.map((character, index) => {
    const code = character.codePointAt(0) || 0;
    let weight = 0.7 + ((code * 37 + index * 11) % 60) / 100;
    if (/\s/.test(character)) weight += 0.5;
    if (/[.,!?;:)\]}]/.test(characters[index - 1] || '')) weight += 2.2;
    return weight;
  });
  const total = weights.reduce((sum, weight) => sum + weight, 0) || 1;
  let sum = 0;
  return weights.map(weight => (sum += weight) / total);
}

// Simulate modern Korean two-set keyboard composition without invoking the OS IME.
// The original source is never normalized or modified; only temporary display frames differ.
const HANGUL_INITIALS=Array.from('ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ');
const HANGUL_MEDIALS=Array.from('ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ');
const HANGUL_FINALS=['',...Array.from('ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ')];
const DOUBLE_MEDIALS=Object.freeze({'ㅘ':'ㅗㅏ','ㅙ':'ㅗㅐ','ㅚ':'ㅗㅣ','ㅝ':'ㅜㅓ','ㅞ':'ㅜㅔ','ㅟ':'ㅜㅣ','ㅢ':'ㅡㅣ'});
const DOUBLE_FINALS=Object.freeze({'ㄳ':'ㄱㅅ','ㄵ':'ㄴㅈ','ㄶ':'ㄴㅎ','ㄺ':'ㄹㄱ','ㄻ':'ㄹㅁ','ㄼ':'ㄹㅂ','ㄽ':'ㄹㅅ','ㄾ':'ㄹㅌ','ㄿ':'ㄹㅍ','ㅀ':'ㄹㅎ','ㅄ':'ㅂㅅ'});
const COMBINED_FINALS=Object.freeze(Object.fromEntries(Object.entries(DOUBLE_FINALS).map(([jamo,keys])=>[keys,jamo])));
function hangulParts(char) {
  const n=(char?.codePointAt(0)??0)-0xac00;
  return n>=0&&n<11172 ? {initial:Math.floor(n/588),medial:Math.floor(n%588/28),final:n%28}:null;
}
function composeHangul(initial,medial,final=0) {
  return String.fromCodePoint(0xac00+(initial*21+medial)*28+final);
}
/**
 * Each keystroke owns a display frame, not a source edit.
 * On the next vowel a provisional 받침 naturally moves to the next syllable:
 * ㅎ → 하 → 한 → 하나. Compound vowels/finals are separate keys too.
 */
export function createTypingSequence(value) {
  const original=String(value??''), keys=[], frames=[];
  let prefix='', previous='';
  const push=(key,display)=>{keys.push(key);frames.push(display);};
  for(const char of original) {
    const parts=hangulParts(char);
    if(!parts) {prefix+=char;push(char,prefix);previous=char;continue;}
    const {initial,medial,final}=parts;
    const onset=HANGUL_INITIALS[initial],vowel=HANGUL_MEDIALS[medial],coda=HANGUL_FINALS[final];
    // A following consonant can temporarily be the previous syllable's
    // 받침. The following vowel restores the original boundary.
    const prior=hangulParts(previous);
    const provisional=prior&&(prior.final?COMBINED_FINALS[HANGUL_FINALS[prior.final]+onset]:onset);
    const provisionalIndex=HANGUL_FINALS.indexOf(provisional||'');
    push(onset,prior&&provisionalIndex>0
      ?prefix.slice(0,-previous.length)+composeHangul(prior.initial,prior.medial,provisionalIndex)
      :prefix+onset);
    const vowelKeys=Array.from(DOUBLE_MEDIALS[vowel]||vowel);
    if(vowelKeys.length===2)push(vowelKeys[0],prefix+composeHangul(initial,HANGUL_MEDIALS.indexOf(vowelKeys[0])));
    push(vowelKeys.at(-1),prefix+composeHangul(initial,medial));
    if(coda){
      const codaKeys=Array.from(DOUBLE_FINALS[coda]||coda);
      if(codaKeys.length===2)push(codaKeys[0],prefix+composeHangul(initial,medial,HANGUL_FINALS.indexOf(codaKeys[0])));
      push(codaKeys.at(-1),prefix+char);
    }
    prefix+=char;previous=char;
  }
  const schedule=typingSchedule(keys);
  return {original,keys,frames,schedule};
}
export function typingFrame(sequence,progress) {
  if(progress>=1)return sequence.original;
  const count=typedCount(sequence.schedule,progress);
  return count?sequence.frames[count-1]:'';
}
// Give individual jamo time to appear while bounding long demonstrations.
export function typingDuration(sequence,kind) {
  const composing=sequence.keys.length>Array.from(sequence.original).length;
  const isNote=kind==='note';
  return composing
    ?Math.min(isNote?6500:4800,Math.max(isNote?500:600,sequence.keys.length*42))
    :Math.min(isNote?3500:2400,Math.max(isNote?500:600,sequence.keys.length*(isNote?20:30)));
}

/** Number of characters visible at the given progress of a typing schedule. */
export function typedCount(schedule, progress) {
  if (progress >= 1) return schedule.length;
  let count = 0;
  while (count < schedule.length && schedule[count] <= progress) count++;
  return count;
}

function createTutorCursor(skip = false) {
  const reducedMotion = skip || !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const cursor = el('div', 'clio-selection-cursor');
  cursor.setAttribute('aria-hidden', 'true');
  const status = el('span', 'clio-cursor-status');
  status.hidden = true;
  cursor.append(svgIcon('tutorPointer'), el('span', 'clio-cursor-name', '클리오 AI'), status);
  let frame, point, moving = false, pressTimer;
  if (!reducedMotion) document.body.append(cursor);

  /** Show what Clio is doing right now next to the cursor. An empty text hides the chip. */
  function say(text = '') {
    if (status.textContent === text && status.hidden === !text) return;
    status.textContent = text;
    status.hidden = !text;
    cursor.classList.toggle('has-status', !!text);
    if (!text) return;
    status.classList.remove('is-new');
    void status.offsetWidth;
    status.classList.add('is-new');
  }

  /** A short mouse click: the pointer dips and a ripple spreads from the tip. */
  function press() {
    if (reducedMotion || !point) return;
    const ripple = el('span', 'clio-click-ripple');
    ripple.setAttribute('aria-hidden', 'true');
    ripple.style.left = `${point.x}px`;
    ripple.style.top = `${point.y}px`;
    document.body.append(ripple);
    setTimeout(() => ripple.remove(), 620);
    cursor.classList.add('is-pressing');
    clearTimeout(pressTimer);
    pressTimer = setTimeout(() => cursor.classList.remove('is-pressing'), 170);
  }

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

  return { cursor, reducedMotion, get point() { return point; }, place, fly, animate, stop, say, press,
    remove() { stop(); clearTimeout(pressTimer); cursor.remove(); } };
}

export function createTutorWorkBatch(getOrigin) {
  const motion = createTutorCursor();
  let timer, resolve, cancelled = false, finishing = false;
  const cancellation = new Set();
  const done = new Promise(complete => { resolve = complete; });
  function cancel() {
    if (cancelled) return;
    cancelled = true;
    clearTimeout(timer);
    motion.remove();
    for (const listener of [...cancellation]) { try { listener(); } catch { /* settle remaining work */ } }
    cancellation.clear();
    resolve();
  }
  function visit(getTarget) {
    if (cancelled || finishing) return Promise.resolve(false);
    if (motion.reducedMotion) return Promise.resolve(!!getTarget());
    const target=getTarget(), from=motion.point || getOrigin?.();
    if (!target) return Promise.resolve(false);
    const arrived=new Promise(resolve=>{
      const finish=()=>{motion.stop();const current=getTarget();if(current){motion.place(current);motion.press();}motion.say('');resolve(!!current);};
      motion.say('코드 위치로 이동 중');
      if(!from){finish();return;}
      motion.place(from);
      motion.animate(Math.min(650,300+Math.hypot(target.x-from.x,target.y-from.y)*.35),
        progress=>motion.fly(from,getTarget()||target,progress),finish);
    });
    return Promise.race([arrived,done.then(()=>false)]);
  }
  return { motion, cancel, visit, get cancelled() { return cancelled; }, onCancel(listener) {
    if (cancelled) { listener(); return () => {}; }
    cancellation.add(listener); return () => cancellation.delete(listener);
  }, finish() {
    if (cancelled || finishing) return done;
    finishing = true;
    const from = motion.point;
    if (!from || motion.reducedMotion) { cancel(); return done; }
    motion.say('작업 완료');
    timer = setTimeout(() => {
      if (!getOrigin?.()) { cancel(); return; }
      motion.say('');
      motion.animate(460, progress => motion.fly(from, getOrigin?.() || from, progress, Math.min(1, (1 - progress) * 4)),
        cancel, { vignette: false });
    }, 1000);
    return done;
  } };
}

export function showTutorSelection(editor, monaco, model, range, getOrigin, initialPoint = null, note = '', onClose = () => {}, onFinish = () => {}, {
  restore = false, batch, kind, groupId, order, noteOffset, noteSize, onRangeChange = () => {}, onNoteMove = () => {}, onNoteResize = () => {}, onNoteClose = () => {}
} = {}) {
  let start = model.getOffsetAt(range.getStartPosition());
  let end = model.getOffsetAt(range.getEndPosition());
  const motion = batch?.motion || createTutorCursor(restore);
  const { cursor, reducedMotion, place, fly, animate } = motion;
  const skill = ANNOTATION_TOOLS.find(tool => tool.id === kind);
  const baseStyle = 'clio-code-selection' + (skill ? ` clio-skill-${skill.id}` : '');
  let phase = 'approach', selectedTo = -1, cleared = false, selectionStyle = baseStyle;
  const selection = trackTutorSelection(editor, monaco, {
    model, kind, groupId, order, get note() { return note; }, range: () => ({ start, end }), dismiss: dispose,
    span: () => selectedTo > start ? { start, end: selectedTo, style: selectionStyle } : null
  });
  let returnTimer, landTimer, popup, unsubscribeCancel;
  let completed = false;
  function complete(success) { if (completed) return; completed = true; unsubscribeCancel?.(); onFinish(success); }
  const close = el('button', 'clio-clear-selection');
  close.append(svgIcon('close'));
  close.type = 'button';
  close.setAttribute('aria-label', '코드 강조 지우기');
  close.hidden = true;
  close.addEventListener('click', selection.dismiss);
  document.body.append(close);
  const active = () => !editor.getModel || editor.getModel() === model;
  if (!restore) editor.revealRangeInCenterIfOutsideViewport(range, monaco.editor.ScrollType.Immediate);

  function paintSelection(to = end, style) {
    if (style && style !== selectionStyle) { selectionStyle = style; selectedTo = -1; }
    if (cleared || !active() || to <= start || to === selectedTo) return;
    selectedTo = to;
    selection.paint();
  }

  /** The highlight flashes once when the drag lets go, then settles into the normal colour. */
  function landSelection() {
    if (reducedMotion || restore) { paintSelection(end, baseStyle); return; }
    paintSelection(end, baseStyle + ' is-landed');
    clearTimeout(landTimer);
    landTimer = setTimeout(() => paintSelection(end, baseStyle), 900);
  }

  function editorPoint(offset) {
    if (!active()) return null;
    const box = editor.getDomNode()?.getBoundingClientRect();
    const visible = editor.getScrolledVisiblePosition(model.getPositionAt(offset));
    if (!box || !visible) return null;
    return { x: box.left + visible.left, y: box.top + visible.top + visible.height * 0.55, top: box.top + visible.top, height: visible.height,
      visible: visible.top >= 0 && visible.top < box.height && visible.left >= 0 && visible.left < box.width };
  }

  function noteAnchor() {
    const anchor = editorPoint(start);
    if (!anchor?.visible) return anchor;
    const first = model.getPositionAt(start), last = model.getPositionAt(end);
    const corners = [];
    for (let lineNumber = first.lineNumber; lineNumber <= last.lineNumber; lineNumber++) {
      const left = lineNumber === first.lineNumber ? anchor : editorPoint(model.getOffsetAt({ lineNumber, column: 1 }));
      const right = lineNumber === last.lineNumber ? editorPoint(end)
        : editorPoint(model.getOffsetAt({ lineNumber, column: model.getLineMaxColumn(lineNumber) }));
      if (left && right) corners.push(...rectangleCorners(left.x, left.top, right.x - left.x, left.height));
    }
    return { ...anchor, corners };
  }
  function openNote(onFinish) {
    return showTutorNote(note, noteAnchor, motion, onFinish, {
      placeNote: (anchor, width, height, panel, previous) => findNoteSpace(editor, model, anchor, width, height, panel, previous),
      noteOffset, noteSize, onNoteMove, onNoteResize, onNoteClose: () => { note = ''; selection.paint(); onNoteClose(); }, skill
    });
  }

  function followEnd() {
    if (phase !== 'waiting' || reducedMotion) return;
    const endPoint = editorPoint(end);
    if (endPoint) place(endPoint, endPoint.visible ? 1 : 0);
    else cursor.style.opacity = '0';
  }

  function finishDrag() {
    const dragged = phase === 'dragging';
    landSelection();
    motion.stop();
    cursor.classList.remove('is-dragging');
    if (dragged) motion.press();
    if (!note) {
      phase = 'waiting';
      motion.say('');
      followEnd();
      waitToReturn();
      return;
    }
    phase = 'noting';
    motion.say(skill ? `${skill.label} 작성 중` : '메모 남기는 중');
    popup = openNote(() => { motion.say(''); waitToReturn(); });
  }

  function waitToReturn() {
    if (cleared) return;
    motion.stop();
    if (batch) { phase = 'done'; complete(true); }
    else if (reducedMotion) returnToClio();
    else returnTimer = setTimeout(returnToClio, 1000);
  }

  function drag() {
    phase = 'dragging';
    motion.press();
    motion.say(skill ? `${skill.label} 위치 표시 중` : '코드 강조하는 중');
    selectionStyle = baseStyle + ' is-live';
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
    if (cleared || phase === 'returning' || phase === 'done') return;
    if (!cleared) paintSelection();
    phase = 'returning';
    motion.say('');
    cursor.classList.remove('is-dragging');
    const from = motion.point;
    function finish() {
      motion.remove();
      phase = 'done';
      complete(true);
    }
    if (reducedMotion || !active() || !from || !getOrigin?.()) { finish(); return; }
    animate(460, progress => fly(from, getOrigin?.() || from, progress, Math.min(1, (1 - progress) * 4)), finish, { vignette: false });
  }

  const change = model.onDidChangeContent(event => {
    if (cleared) return;
    const touches = ({ rangeOffset, rangeLength }) => rangeLength
      ? rangeOffset < end && rangeOffset + rangeLength > start
      : rangeOffset > start && rangeOffset < end;
    if (event.isFlush || event.changes.some(touches)) {
      dispose();
      return;
    }
    const shift = event.changes.reduce((amount, edit) => edit.rangeOffset <= start ? amount + edit.text.length - edit.rangeLength : amount, 0);
    start += shift;
    end += shift;
    if (shift) onRangeChange(model.getPositionAt(start), model.getPositionAt(end));
    if (selectedTo >= 0) selectedTo += shift;
    if (shift && selectedTo >= 0 && active()) selection.paint();
    updateOverlay();
  });
  const hover = editor.onMouseMove?.(({ target }) => {
    const position = target.position;
    const offset = position && active() ? model.getOffsetAt(position) : -1;
    close.hidden = phase === 'approach' || phase === 'dragging' || offset < start || offset >= end || !selection.isPrimary();
    placeClose();
  });
  const leave = editor.onMouseLeave?.(({ event }) => {
    if (event.browserEvent?.relatedTarget !== close) close.hidden = true;
  });
  close.addEventListener('pointerleave', () => { close.hidden = true; });
  function placeClose() {
    const anchor = editorPoint(start);
    if (!anchor?.visible) close.hidden = true;
    else {
      close.style.left = `${anchor.x}px`;
      close.style.top = `${anchor.y}px`;
    }
  }
  function updateOverlay() {
    followEnd();
    placeClose();
    popup?.update();
    selection.paintExtras();
  }
  const scrolled = editor.onDidScrollChange(updateOverlay);
  const layout = editor.onDidLayoutChange(updateOverlay);
  const caretChanged = editor.onDidChangeCursorPosition?.(updateOverlay);
  const switched = editor.onDidChangeModel?.(() => {
    close.hidden = true;
    if (active()) selection.paint();
    else if (phase === 'approach' || phase === 'dragging' || phase === 'noting') { dispose(); return; }
    else selection.paint();
    updateOverlay();
  });

  if (batch) unsubscribeCancel = batch.onCancel?.(() => { if (phase !== 'done') dispose(); });
  if (restore) {
    phase = 'done';
    paintSelection();
    if (note) popup = openNote(() => {});
  } else if (reducedMotion) finishDrag();
  else {
    motion.say('살펴볼 코드 찾는 중');
    const target = editorPoint(start);
    const previous = motion.point || initialPoint;
    const origin = previous || getOrigin?.();
    place(origin || target, origin && !previous ? 0 : 1);
    if (origin && target) {
      const duration = Math.min(680, 380 + Math.hypot(target.x - origin.x, target.y - origin.y) * 0.35);
      animate(duration, progress => fly(previous || getOrigin?.() || origin, editorPoint(start) || target,
        progress, previous ? 1 : Math.min(1, progress * 4)), drag);
    } else drag();
  }

  function dispose() {
    if (cleared) return;
    cleared = true;
    clearTimeout(returnTimer);
    clearTimeout(landTimer);
    change.dispose(); hover?.dispose(); leave?.dispose(); switched?.dispose(); scrolled.dispose(); layout.dispose(); caretChanged?.dispose();
    if (!batch) motion.remove();
    else if (phase !== 'done') motion.stop();
    selection.remove();
    close.remove();
    popup?.remove();
    if (phase !== 'done') complete(false);
    unsubscribeCancel?.();
    onClose();
  }
  return dispose;
}

function rectangleCorners(x, y, width, height) {
  return [{ x, y }, { x: x + width, y }, { x, y: y + height }, { x: x + width, y: y + height }];
}

function findNoteSpace(editor, model, anchor, width, height, panel, previous) {
  const box = editor.getDomNode()?.getBoundingClientRect();
  if (!box || !anchor) return null;
  const layout = editor.getLayoutInfo?.();
  const left = box.left + (layout?.contentLeft || 0);
  const right = Math.min(box.left + box.width, left + (layout?.contentWidth ?? box.width) - (layout?.verticalScrollbarWidth || 0));
  const bottom = box.top + box.height - (layout?.horizontalScrollbarHeight || 0);
  const gap = 6;
  const minX = left + gap, maxX = right - width - gap;
  const minY = box.top + gap, maxY = bottom - height - gap;
  if (maxX < minX || maxY < minY) return null;
  const occupied = [];
  const caret = editor.hasTextFocus?.() ? editor.getPosition?.() : null;
  for (const range of editor.getVisibleRanges?.() || []) {
    for (let row = range.startLineNumber; row <= range.endLineNumber; row++) {
      const lastColumn = model.getLineLastNonWhitespaceColumn(row);
      if (!lastColumn && caret?.lineNumber !== row) continue;
      const first = editor.getScrolledVisiblePosition({ lineNumber: row, column: 1 });
      const last = editor.getScrolledVisiblePosition({ lineNumber: row, column: lastColumn || caret.column });
      if (!first || !last) continue;
      // A wrapped logical line occupies the intervening visual rows as well.
      const end = caret?.lineNumber === row || first.top !== last.top ? right : box.left + last.left;
      occupied.push({ left, right: end, top: box.top + first.top, bottom: box.top + last.top + last.height });
    }
  }
  if (anchor.corners?.length) {
    const xs = anchor.corners.map(point => point.x), ys = anchor.corners.map(point => point.y);
    occupied.push({ left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) });
  }
  for (const note of document.querySelectorAll?.('.clio-code-note:not([hidden])') || []) {
    if (note !== panel) occupied.push(note.getBoundingClientRect());
  }
  const preferred = previous || { x: anchor.x + 24, y: anchor.y + 16 };
  const clampX = x => Math.max(minX, Math.min(x, maxX));
  const clampY = y => Math.max(minY, Math.min(y, maxY));
  const rows = new Set([clampY(preferred.y), minY, maxY]);
  for (const rect of occupied) { rows.add(clampY(rect.top - height - gap)); rows.add(clampY(rect.bottom + gap)); }
  let best = null, score = Infinity;
  for (const y of rows) {
    const crossing = occupied.filter(rect => rect.top - gap < y + height && rect.bottom + gap > y);
    const columns = [clampX(preferred.x), minX, maxX];
    for (const rect of crossing) columns.push(clampX(rect.left - width - gap), clampX(rect.right + gap));
    for (const x of columns) {
      if (crossing.some(rect => rect.left - gap < x + width && rect.right + gap > x)) continue;
      const distance = Math.hypot(x - preferred.x, y - preferred.y);
      if (distance < score) { best = { x, y }; score = distance; }
    }
  }
  return best;
}

function showTutorNote(value, getAnchor, motion, onFinish, { placeNote, noteOffset, noteSize, onNoteMove, onNoteResize, onNoteClose, skill }) {
  const panel = el('div', 'clio-code-note');
  const header = el('div', 'clio-code-note-header');
  const close = el('button');
  close.type = 'button';
  close.setAttribute('aria-label', '메모 닫기');
  close.append(svgIcon('close'));
  const text = el('div', 'clio-code-note-text');
  const content = el('span');
  const caret = el('span', 'clio-code-note-caret');
  text.append(content, caret);
  const line = el('div', 'clio-code-note-line');
  if (skill) {
    panel.classList.add(`clio-skill-${skill.id}`);
    header.append(el('span', 'clio-skill-note-title', skill.label));
  }
  header.append(close);
  panel.append(header, text);
  if (noteSize) {
    panel.style.width = `${noteSize.width}px`;
    panel.style.height = `${noteSize.height}px`;
  }
  document.body.append(line, panel);
  let offset = noteOffset, position, drag, closed = false, creating = true;

  function update() {
    if (closed) return;
    const anchor = getAnchor();
    panel.hidden = !anchor?.visible;
    line.hidden = true;
    if (panel.hidden) return;
    const width = panel.offsetWidth || noteSize?.width || 236, height = panel.offsetHeight || noteSize?.height || 136;
    position = offset ? {
      x: Math.max(4, Math.min(anchor.x + offset.x, window.innerWidth - width - 4)),
      y: Math.max(4, Math.min(anchor.y + offset.y, window.innerHeight - height - 4))
    } : placeNote(anchor, width, height, panel, position);
    if (!position) { panel.hidden = true; return; }
    const { x, y } = position;
    panel.style.left = `${x}px`;
    panel.style.top = `${y}px`;
    if (!offset) return;
    let from, to, length = Infinity;
    for (const start of anchor.corners) for (const end of rectangleCorners(x, y, width, height)) {
      const distance = Math.hypot(end.x - start.x, end.y - start.y);
      if (distance < length) { from = start; to = end; length = distance; }
    }
    if (!from) { line.hidden = true; return; }
    line.hidden = false;
    line.style.left = `${from.x}px`;
    line.style.top = `${from.y}px`;
    line.style.width = `${length}px`;
    line.style.transform = `rotate(${Math.atan2(to.y - from.y, to.x - from.x)}rad)`;
  }
  function remove() {
    if (closed) return;
    closed = true;
    sizeObserver?.disconnect();
    panel.remove(); line.remove();
    if (creating) { creating = false; onFinish(); }
  }
  close.addEventListener('click', () => { onNoteClose(); remove(); });
  header.addEventListener('pointerdown', event => {
    if (event.target.closest?.('button') === close || event.button !== 0) return;
    const anchor = getAnchor(), box = panel.getBoundingClientRect();
    if (!anchor) return;
    drag = { x: event.clientX - box.left + anchor.x, y: event.clientY - box.top + anchor.y };
    header.setPointerCapture(event.pointerId);
  });
  header.addEventListener('pointermove', event => {
    if (!drag) return;
    offset = { x: event.clientX - drag.x, y: event.clientY - drag.y };
    update();
  });
  for (const name of ['pointerup', 'lostpointercapture']) header.addEventListener(name, () => {
    if (drag && offset) onNoteMove(offset);
    drag = null;
  });
  update();
  let lastWidth = panel.offsetWidth, lastHeight = panel.offsetHeight;
  const sizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    if (panel.hidden || !panel.offsetWidth || !panel.offsetHeight) return;
    const width = panel.offsetWidth, height = panel.offsetHeight;
    if (!creating && (panel.style.width || panel.style.height) && (width !== lastWidth || height !== lastHeight)) {
      onNoteResize({ width: parseFloat(panel.style.width) || width, height: parseFloat(panel.style.height) || height });
    }
    lastWidth = width; lastHeight = height;
    update();
  }) : null;
  sizeObserver?.observe(panel);
  function finish() {
    creating = false;
    caret.hidden = true;
    panel.classList.remove('is-typing');
    onFinish();
  }
  if (motion.reducedMotion || panel.hidden) {
    content.textContent = value;
    finish();
  } else {
    const sequence = createTypingSequence(value);
    const corner = () => ({ x: parseFloat(panel.style.left), y: parseFloat(panel.style.top) });
    panel.classList.add('is-drawing');
    panel.style.setProperty?.('--clio-note-size', '0%');
    function type() {
      panel.classList.remove('is-drawing');
      const from = motion.point;
      const getCaret = () => {
        const rect = caret.getBoundingClientRect?.();
        return rect ? { x: rect.left, y: rect.top + rect.height * .75 } : corner();
      };
      motion.animate(240, progress => motion.fly(from, getCaret(), progress), () => {
        motion.press();
        panel.classList.add('is-typing');
        motion.animate(typingDuration(sequence,'note'), progress => {
          const frame = typingFrame(sequence,progress);
          if(content.textContent!==frame)content.textContent=frame;
          text.scrollTop = text.scrollHeight;
          motion.place(getCaret(), panel.hidden ? 0 : 1);
        }, finish);
      });
    }
    function draw() {
      motion.press();
      motion.animate(520, progress => {
        const size = ease(progress);
        const { x, y } = corner();
        panel.style.setProperty?.('--clio-note-size', `${size * 100}%`);
        motion.place({ x: x + panel.offsetWidth * size, y: y + panel.offsetHeight * size }, panel.hidden ? 0 : 1);
      }, type);
    }
    const from = motion.point || corner();
    motion.animate(300, progress => motion.fly(from, corner(), progress), draw);
  }
  return { update, remove };
}

export function showTutorComment(editor, monaco, range, line, getOrigin, complete, batch) {
  const motion = batch?.motion || createTutorCursor();
  const stop = () => { if (batch) motion.stop(); else motion.remove(); };
  if (motion.reducedMotion) {
    let cancelled = false;
    queueMicrotask(() => { if (!cancelled) complete(null); });
    return () => { cancelled = true; };
  }

  const row = el('div', 'clio-typing-row');
  const text = el('span', 'clio-typing-text');
  const caret = el('span', 'clio-typing-caret');
  row.append(text, caret);
  row.setAttribute('aria-hidden', 'true');
  editor.applyFontInfo(row);
  let zone, cancelled = false;
  editor.changeViewZones(accessor => {
    zone = accessor.addZone({ afterLineNumber: range.startLineNumber - 1, heightInLines: 1, domNode: row });
  });
  editor.revealRangeInCenterIfOutsideViewport(range, monaco.editor.ScrollType.Immediate);
  const scanned = editor.createDecorationsCollection?.();

  function removeZone() {
    scanned?.clear();
    if (zone === undefined) return;
    editor.changeViewZones(accessor => accessor.removeZone(zone));
    zone = undefined;
  }

  function pointAtText() {
    const box = text.getBoundingClientRect();
    return { x: box.right, y: box.top + box.height * 0.55 };
  }

  /** Screen point of a column on the line the comment explains, or null when it is not on screen. */
  function linePoint(column) {
    const box = editor.getDomNode?.()?.getBoundingClientRect();
    const visible = box && editor.getScrolledVisiblePosition?.({ lineNumber: range.startLineNumber, column });
    if (!visible || visible.top < 0 || visible.top > box.height) return null;
    return { x: box.left + visible.left, y: box.top + visible.top + visible.height * 0.55 };
  }

  function finish() {
    const point = motion.point;
    motion.say('');
    removeZone();
    stop();
    complete(point);
  }

  const sequence = createTypingSequence(line);
  function type() {
    if (cancelled) return;
    scanned?.clear();
    motion.press();
    motion.say('설명 주석 쓰는 중');
    row.classList.add('is-typing');
    motion.animate(typingDuration(sequence,'comment'), progress => {
      const frame = typingFrame(sequence,progress);
      if(text.textContent!==frame)text.textContent=frame;
      motion.place(pointAtText());
    }, finish);
  }

  // Before writing, Clio reads the line it is about to explain: the pointer sweeps along it under a soft glow.
  const source = editor.getModel?.()?.getLineContent?.(range.startLineNumber);
  const firstColumn = typeof source === 'string' && /\S/.test(source) ? source.search(/\S/) + 1 : 0;
  const scan = firstColumn && scanned && monaco.Range && linePoint(firstColumn)
    ? { from: () => linePoint(firstColumn), to: () => linePoint(source.trimEnd().length + 1) } : null;

  function read() {
    if (cancelled) return;
    const from = scan?.from(), to = scan?.to();
    if (!from || !to) { type(); return; }
    scanned.set([{ range: new monaco.Range(range.startLineNumber, 1, range.startLineNumber, 1),
      options: { isWholeLine: true, className: 'clio-scan-line' } }]);
    motion.say('코드 읽는 중');
    motion.animate(Math.min(900, 320 + Math.abs(to.x - from.x) * 1.4), progress => {
      motion.place({ x: mix(from.x, to.x, ease(progress)), y: from.y + Math.sin(progress * Math.PI * 3) * 1.5 });
    }, () => {
      const end = motion.point;
      motion.animate(380, progress => motion.fly(end, pointAtText(), progress), type);
    });
  }

  const previous = motion.point;
  const origin = previous || getOrigin?.();
  const target = () => (scan && scan.from()) || pointAtText();
  if (origin) {
    motion.place(origin, previous ? 1 : 0);
    motion.say(scan ? '살펴볼 코드 찾는 중' : '주석 쓸 곳으로 이동 중');
    motion.animate(470, progress => motion.fly(previous || getOrigin?.() || origin, target(), progress,
      previous ? 1 : Math.min(1, progress * 4)), read);
  } else read();

  return () => { cancelled = true; motion.say(''); removeZone(); stop(); };
}

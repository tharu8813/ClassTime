import { api, el, iconButton, toast } from './dom.mjs';
import { svgIcon } from './icons.mjs';
import { renderMarkdown } from './markdown.mjs';
import { SECTIONS, parseMentions, sectionState } from '../../core/ai/scope.cjs';
import { BUDGET, COMPRESS_AT, estimateTokens } from '../../core/ai/context.cjs';

// AI 도우미 (teacher, docs/AI_ASSIST.md): a floating chat window inside the app. It can be moved (drag the header),
// resized (any edge or corner), minimized to a pill and closed; the [AI 도우미] button in the title bar brings it
// back. The AI reads and changes the whole open workspace through electron/ai-ipc.cjs (ai:agent-*); the
// permission level decides which changes wait for the teacher: 묻기 (every change), 자동 (deletions), 항상 (none).
const STORE = 'classtime.aiAssistant';
const MODES = [['ask', '묻기', '모든 변경 전에 물어봅니다'], ['auto', '자동', '추가·수정은 바로, 삭제만 물어봅니다'], ['always', '항상', '묻지 않고 모두 바로 적용합니다']];
const SUGGESTIONS = [
  ['이 워크스페이스에 Java와 C# 기초 문제를 채워 줘', 'plus'],
  ['문제 수가 적어. 지금 수업과 비슷한 문제를 더 추가해 줘', 'sparkle'],
  ['지금 문제에 채점 테스트와 테스트 기준 코드를 작성해 줘', 'checkCircle'],
  ['애매하면 객관식이나 서술형으로 먼저 물어보고 진행해 줘', 'info']
];
const MIN = { w: 340, h: 420 };
const SHORT = { claude: 'Claude', chatgpt: 'ChatGPT 요금제', openai: 'OpenAI API', openrouter: 'OpenRouter', cloudflare: 'Workers AI' };
const strip = message => String(message || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const reduced = () => document.documentElement.dataset.reducedMotion === 'true' || !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function readStore() { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; } }
function writeStore(value) { try { localStorage.setItem(STORE, JSON.stringify({ ...readStore(), ...value })); } catch { /* private mode */ } }

/**
 * getContext() → { workspace, activeProblemId } of the open workspace (or null); applyWorkspace(doc) takes over a
 * changed workspace; openSettings() opens 앱 설정 > AI 도우미. Returns { toggle, open, minimize, close, element }.
 */
export function createAiAssistant({ getContext, applyWorkspace, openSettings = () => {} }) {
  const saved = readStore();
  let mode = MODES.some(([id]) => id === saved.mode) ? saved.mode : 'ask';
  let rect = saved.rect || null, view = 'closed', busy = false, status = null, turn = null;
  const hidden = new Set((Array.isArray(saved.hidden) ? saved.hidden : []).filter(id => SECTIONS.some(([key]) => key === id)));
  const enabledSections = () => SECTIONS.map(([id]) => id).filter(id => !hidden.has(id));
  const remove = [];

  // ---- frame ---------------------------------------------------------------------------------------------
  const panel = el('section', 'aia');
  panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', 'AI 도우미'); panel.hidden = true;
  const header = el('header', 'aia-header');
  const orb = () => { const o = el('span', 'aia-orb'); o.setAttribute('aria-hidden', 'true'); o.append(el('span', 'aia-orb-core')); return o; };
  const heading = el('div', 'aia-heading'), subtitle = el('span', 'aia-subtitle', '');
  heading.append(el('strong', '', 'AI 도우미'), subtitle);
  const sessionsPop = el('div', 'aia-sessions');
  sessionsPop.hidden = true; sessionsPop.setAttribute('role', 'dialog'); sessionsPop.setAttribute('aria-label', '저장된 대화');
  const sessionsButton = iconButton('history', '대화 목록', () => { toggleSessions().catch(error => toast(strip(error.message), 'error')); }, 'aia-icon');
  sessionsButton.setAttribute('aria-expanded', 'false');
  const headerButtons = el('div', 'aia-header-buttons');
  headerButtons.append(sessionsButton, iconButton('plus', '새 대화', () => newChat(), 'aia-icon'),
    iconButton('minus', '최소화', () => minimize(), 'aia-icon'), iconButton('close', '닫기', () => close(), 'aia-icon'));
  header.append(orb(), heading, headerButtons);
  const glow = el('div', 'aia-progress'); glow.setAttribute('aria-hidden', 'true');
  const logWrap = el('div', 'aia-log-wrap');
  const log = el('div', 'aia-log'); log.setAttribute('aria-live', 'polite');
  const jump = el('button', 'aia-jump'); jump.type = 'button'; jump.hidden = true;
  jump.append(svgIcon('down'), el('span', '', '처음으로'));
  jump.title = '답변이 나오는 곳으로 돌아갑니다';
  logWrap.append(log, jump);
  const composer = el('footer', 'aia-composer');
  const box = el('div', 'aia-input');
  const input = el('textarea', 'aia-textarea');
  input.rows = 1; input.maxLength = 8000; input.placeholder = '요청을 입력하세요. @로 수업·문제를 지정할 수 있습니다.'; input.title = 'Enter 보내기 · Shift+Enter 줄바꿈 · @ 수업·문제 지정';
  input.setAttribute('aria-label', 'AI 도우미에게 요청');
  const sendButton = el('button', 'aia-send'); sendButton.type = 'button'; sendButton.setAttribute('aria-label', '보내기'); sendButton.append(svgIcon('up'));
  const tools = el('div', 'aia-tools');
  const modeGroup = el('div', 'aia-modes'); modeGroup.setAttribute('role', 'radiogroup'); modeGroup.setAttribute('aria-label', '허용 단계');
  const modeButtons = new Map();
  for (const [id, label, hint] of MODES) {
    const button = el('button', 'aia-mode', label); button.type = 'button'; button.title = hint; button.setAttribute('role', 'radio');
    button.addEventListener('click', () => setMode(id));
    modeButtons.set(id, button); modeGroup.append(button);
  }
  const modeThumb = el('span', 'aia-mode-thumb'); modeGroup.prepend(modeThumb);
  // One model button (like the model switchers of chat apps) opens a menu: AI service, model, effort level.
  const picker = el('div', 'aia-picker');
  const chip = el('button', 'aia-chip'); chip.type = 'button';
  chip.setAttribute('aria-haspopup', 'menu'); chip.setAttribute('aria-expanded', 'false'); chip.title = 'AI·모델·노력 레벨 선택';
  const chipModel = el('span', 'aia-chip-model', '모델'), chipEffort = el('span', 'aia-chip-effort', '');
  chip.append(chipModel, chipEffort, svgIcon('expand'));
  const menu = el('div', 'aia-menu'); menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', 'AI·모델·노력 레벨'); menu.hidden = true;
  picker.append(chip, menu);
  const choice = { provider: '', model: '', effort: 'high', modelLabel: '', effortLabel: '' };
  tools.append(modeGroup, picker);
  const mentionMenu = el('div', 'aia-mentions'); mentionMenu.hidden = true; mentionMenu.setAttribute('role', 'listbox'); mentionMenu.setAttribute('aria-label', '수업·문제 지정');
  box.append(mentionMenu, input, sendButton);
  const scopeBar = el('div', 'aia-scope'); scopeBar.hidden = true;
  const scopePop = el('div', 'aia-scope-pop'); scopePop.hidden = true; scopePop.setAttribute('role', 'dialog'); scopePop.setAttribute('aria-label', 'AI가 보는 항목');
  const contextMeter = el('div', 'aia-context');
  const contextFill = el('span', 'aia-context-fill');
  const contextTrack = el('span', 'aia-context-track'); contextTrack.append(contextFill);
  const contextLabel = el('span', 'aia-context-label', '0%');
  contextMeter.title = '이 대화가 모델에 전달되는 양입니다. 약 70%를 넘으면 이전 대화를 요약으로 압축합니다.';
  contextMeter.append(el('span', 'aia-context-name', '컨텍스트'), contextTrack, contextLabel);
  composer.append(scopeBar, box, tools, contextMeter, el('p', 'aia-footnote', 'AI는 실수할 수 있습니다. 변경 내용은 저장 이력에서 되돌릴 수 있습니다. 대화는 7일 동안 이 PC에 남습니다.'));
  panel.append(glow, header, logWrap, composer, sessionsPop);
  for (const edge of ['n', 'e', 's', 'w', 'ne', 'nw', 'se', 'sw']) { const handle = el('span', `aia-resize aia-resize-${edge}`); handle.dataset.edge = edge; panel.append(handle); }

  const pill = el('button', 'aia-pill'); pill.type = 'button'; pill.hidden = true;
  const pillText = el('span', 'aia-pill-text', 'AI 도우미');
  pill.append(orb(), pillText);
  pill.addEventListener('click', () => open());
  document.body.append(panel, pill);

  // ---- geometry: move, resize, keep inside the window ----------------------------------------------------
  const clampRect = r => {
    const vw = innerWidth, vh = innerHeight;
    const w = Math.min(Math.max(r.w, MIN.w), vw - 16), h = Math.min(Math.max(r.h, MIN.h), vh - 16);
    return { w, h, x: Math.min(Math.max(r.x, 8), vw - w - 8), y: Math.min(Math.max(r.y, 8), vh - h - 8) };
  };
  const place = () => {
    rect = clampRect(rect || { w: 420, h: Math.min(640, innerHeight - 120), x: innerWidth - 444, y: innerHeight - Math.min(640, innerHeight - 120) - 48 });
    Object.assign(panel.style, { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.w}px`, height: `${rect.h}px` });
  };
  function drag(event, apply) {
    if (event.button !== 0) return;
    event.preventDefault();
    const start = { x: event.clientX, y: event.clientY, rect: { ...rect } };
    panel.classList.add('is-dragging');
    const move = e => { apply(e.clientX - start.x, e.clientY - start.y, start.rect); place(); };
    const up = () => { panel.classList.remove('is-dragging'); removeEventListener('pointermove', move); removeEventListener('pointerup', up); writeStore({ rect }); };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  }
  header.addEventListener('pointerdown', event => {
    if (event.target.closest('button')) return;
    drag(event, (dx, dy, r) => { rect = { ...r, x: r.x + dx, y: r.y + dy }; });
  });
  header.addEventListener('dblclick', event => { if (!event.target.closest('button')) minimize(); });
  panel.addEventListener('pointerdown', event => {
    const edge = event.target.dataset?.edge; if (!edge) return;
    drag(event, (dx, dy, r) => {
      const next = { ...r };
      if (edge.includes('e')) next.w = Math.max(MIN.w, r.w + dx);
      if (edge.includes('s')) next.h = Math.max(MIN.h, r.h + dy);
      if (edge.includes('w')) { next.w = Math.max(MIN.w, r.w - dx); next.x = r.x + r.w - next.w; }
      if (edge.includes('n')) { next.h = Math.max(MIN.h, r.h - dy); next.y = r.y + r.h - next.h; }
      rect = next;
    });
  });
  const onResize = () => { if (view === 'open') place(); };
  addEventListener('resize', onResize); remove.push(() => removeEventListener('resize', onResize));

  // ---- open / minimize / close (animated) ----------------------------------------------------------------
  const animateOut = (node, className) => new Promise(resolve => {
    if (node.hidden || reduced()) { node.hidden = true; resolve(); return; }
    node.classList.add(className);
    const done = () => { node.classList.remove(className); node.hidden = true; resolve(); };
    node.addEventListener('animationend', done, { once: true });
    setTimeout(done, 400);
  });
  function show(node, className) { node.hidden = false; if (reduced()) return; node.classList.remove(className); void node.offsetWidth; node.classList.add(className); node.addEventListener('animationend', () => node.classList.remove(className), { once: true }); }
  async function open() {
    if (view === 'open') { input.focus(); return; }
    const from = view; view = 'open'; writeStore({ view });
    if (from === 'minimized') await animateOut(pill, 'is-leaving');
    place(); show(panel, from === 'minimized' ? 'is-restoring' : 'is-entering');
    launch?.classList.add('is-active');
    refreshStatus(); paintEmpty(); paintScope(); setTimeout(() => input.focus(), 60);
  }
  async function minimize() {
    if (view !== 'open') return;
    view = 'minimized'; writeStore({ view });
    launch?.classList.remove('is-active');
    await animateOut(panel, 'is-minimizing');
    const waiting = !!log.querySelector('.aia-step[data-status="pending"]');
    pill.classList.toggle('needs-attention', waiting); pillText.textContent = waiting ? '승인이 필요합니다' : 'AI 도우미';
    show(pill, 'is-entering');
  }
  async function close() {
    const from = view; view = 'closed'; writeStore({ view });
    launch?.classList.remove('is-active');
    await (from === 'open' ? animateOut(panel, 'is-closing') : animateOut(pill, 'is-leaving'));
  }
  const toggle = () => (view === 'open' ? close() : open());

  // ---- account, model, effort (the teacher's own choice, remembered) -------------------------------------
  const modelsOf = provider => {
    const list = [...provider.models], chosen = status.preferences.models[provider.id];
    if (chosen && !list.some(([id]) => id === chosen)) list.unshift([chosen, chosen]);
    return list;
  };
  function paintPicker() {
    if (!status) return;
    const p = status.preferences, current = status.providers.find(item => item.id === p.provider) || status.providers[0];
    const list = modelsOf(current);
    choice.provider = current.id;
    choice.model = p.models[current.id] || list[0]?.[0] || '';
    choice.modelLabel = list.find(([id]) => id === choice.model)?.[1] || (current.kind === 'oauth' ? 'ChatGPT' : SHORT[current.id]);
    choice.effort = p.effort;
    choice.effortLabel = status.efforts.find(([id]) => id === p.effort)?.[1] || p.effort;
    choice.effortShort = shortEffort(choice.effortLabel);
    chipModel.textContent = current.loggedIn ? choice.modelLabel : `${SHORT[current.id] || current.label} · 연결 필요`;
    chipEffort.textContent = current.loggedIn ? choice.effortShort : '';
    chip.classList.toggle('needs-connect', !current.loggedIn);
    subtitle.textContent = current.loggedIn ? `${current.kind === 'oauth' ? 'ChatGPT 요금제 · ' : `${SHORT[current.id]} · `}${choice.modelLabel}` : '계정 연결 필요';
    if (!menu.hidden) paintMenu();
  }
  function menuItem(label, { checked = false, hint = '', badge = '', onPick }) {
    const item = el('button', 'aia-menu-item'); item.type = 'button';
    item.setAttribute('role', 'menuitemradio'); item.setAttribute('aria-checked', String(checked));
    const text = el('span', 'aia-menu-text'); text.append(el('span', 'aia-menu-label', label)); if (hint) text.append(el('span', 'aia-menu-hint', hint));
    const mark = el('span', 'aia-menu-check'); if (checked) mark.append(svgIcon('check'));
    item.append(text); if (badge) item.append(el('span', 'aia-menu-badge', badge)); item.append(mark);
    item.addEventListener('click', onPick);
    return item;
  }
  // '높음 (권장)', '낮음 · 빠른 응답' → '높음', '낮음': the full text is shown under the slider.
  const shortEffort = label => String(label).split(/\s*[·(]/)[0].trim();
  const EFFORT_HINTS = { low: '가장 빠름', medium: '빠르고 무난함', high: '가장 꼼꼼함 (권장)' };
  function paintMenu() {
    const current = status.providers.find(item => item.id === choice.provider);
    const services = el('div', 'aia-menu-section'); services.append(el('p', 'aia-menu-title', 'AI 서비스'));
    for (const item of status.providers) {
      services.append(menuItem(SHORT[item.id] || item.label, { checked: item.id === choice.provider,
        hint: item.kind === 'managed' ? '학교 AI 서버로 사용'
          : item.id === 'openrouter' ? '무료 모델로 사용' : item.kind === 'oauth' ? '내 ChatGPT 구독으로 사용' : 'API 키로 사용',
        badge: item.loggedIn ? '' : '연결 필요',
        onPick: () => { if (!item.loggedIn) { closeMenu(); openSettings(); return; } if (item.id !== choice.provider) remember({ provider: item.id }); } }));
    }
    const models = el('div', 'aia-menu-section'); models.append(el('p', 'aia-menu-title', '모델'));
    const list = current ? modelsOf(current) : [];
    if (!list.length) models.append(el('p', 'aia-menu-empty', current?.kind === 'oauth' ? 'ChatGPT에 연결하면 모델이 표시됩니다.' : '모델 없음'));
    for (const [id, label] of list) models.append(menuItem(label, { checked: id === choice.model,
      onPick: () => { if (id !== choice.model) remember({ models: { [choice.provider]: id } }); closeMenu(); } }));
    const efforts = el('div', 'aia-menu-section'); efforts.append(el('p', 'aia-menu-title', '노력 레벨'));
    const scale = el('div', 'aia-effort'); scale.setAttribute('role', 'radiogroup'); scale.setAttribute('aria-label', '노력 레벨');
    const index = status.efforts.findIndex(([id]) => id === choice.effort);
    scale.style.setProperty('--count', status.efforts.length); scale.style.setProperty('--index', Math.max(0, index));
    scale.append(el('span', 'aia-effort-thumb'));
    for (const [id, label] of status.efforts) {
      const b = el('button', 'aia-effort-option', shortEffort(label)); b.type = 'button'; b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(id === choice.effort)); b.title = label; b.setAttribute('aria-label', label);
      b.addEventListener('click', () => { if (id !== choice.effort) { scale.style.setProperty('--index', status.efforts.findIndex(([e]) => e === id)); remember({ effort: id }); } });
      scale.append(b);
    }
    efforts.append(scale, el('p', 'aia-menu-hint aia-effort-hint', `${choice.effortShort}: ${EFFORT_HINTS[choice.effort] || ''}. 높을수록 정확하지만 느리고 사용량이 늘어납니다.`));
    const settings = el('button', 'aia-menu-link'); settings.type = 'button';
    settings.append(svgIcon('settings'), el('span', '', 'AI 계정 연결 · 기본값 설정'));
    settings.addEventListener('click', () => { closeMenu(); openSettings(); });
    menu.replaceChildren(services, models, ...(current?.kind === 'managed' ? [] : [efforts]), settings);
  }
  function openMenu() {
    if (!status || busy) return;
    paintMenu(); menu.hidden = false; chip.setAttribute('aria-expanded', 'true'); chip.classList.add('is-open');
    if (!reduced()) { menu.classList.remove('is-entering'); void menu.offsetWidth; menu.classList.add('is-entering'); }
    menu.querySelector('[aria-checked="true"]')?.focus();
  }
  function closeMenu({ focus = false } = {}) {
    if (menu.hidden) return;
    menu.hidden = true; chip.setAttribute('aria-expanded', 'false'); chip.classList.remove('is-open');
    if (focus) chip.focus();
  }
  chip.addEventListener('click', () => (menu.hidden ? openMenu() : closeMenu()));
  menu.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.stopPropagation(); closeMenu({ focus: true }); return; }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const items = [...menu.querySelectorAll('button')], at = items.indexOf(document.activeElement);
    items[(at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
  });
  const outside = event => {
    if (!menu.hidden && !picker.contains(event.target)) closeMenu();
    if (!scopePop.hidden && !scopePop.contains(event.target) && !event.target.closest?.('.aia-scope-open')) closeScopePop();
    if (!sessionsPop.hidden && !sessionsPop.contains(event.target) && event.target !== sessionsButton && !sessionsButton.contains(event.target)) closeSessions();
  };
  addEventListener('pointerdown', outside, true); remove.push(() => removeEventListener('pointerdown', outside, true));
  async function refreshStatus() {
    try { status = await api.invoke('ai:status'); paintPicker(); paintEmpty(); } catch (error) { subtitle.textContent = strip(error.message); }
  }
  const remember = async change => { try { status = await api.invoke('ai:preferences', change); paintPicker(); paintEmpty(); } catch (error) { toast(strip(error.message), 'error'); } };
  const connected = () => !!status?.providers.find(item => item.id === choice.provider)?.loggedIn;

  function setMode(next) {
    mode = next; writeStore({ mode });
    const index = MODES.findIndex(([id]) => id === mode);
    modeThumb.style.transform = `translateX(${index * 100}%)`;
    for (const [id, button] of modeButtons) { button.classList.toggle('is-on', id === mode); button.setAttribute('aria-checked', String(id === mode)); }
    panel.dataset.mode = mode;
    if (busy) api.invoke('ai:agent-mode', { mode }).catch(() => {});
  }
  setMode(mode);

  // ---- conversation --------------------------------------------------------------------------------------
  function paintEmpty() {
    if (log.querySelector('.aia-turn, .aia-user')) return;
    const empty = el('div', 'aia-empty');
    const hero = orb(); hero.classList.add('aia-orb-hero');
    empty.append(hero, el('h3', '', '무엇을 도와드릴까요?'),
      el('p', '', '수업과 문제를 만들고, 테스트와 기준 코드를 채웁니다. @로 대상을 지정하고, 애매하면 AI가 먼저 묻습니다.'));
    if (status && !connected()) {
      const connect = el('button', 'aia-connect', 'AI 계정 연결하기'); connect.type = 'button';
      connect.addEventListener('click', () => openSettings());
      empty.append(el('p', 'aia-warning', '이 AI 서비스에 아직 연결하지 않았습니다.'), connect);
    } else {
      const chips = el('div', 'aia-suggestions');
      SUGGESTIONS.forEach(([text, icon], index) => {
        const chip = el('button', 'aia-suggestion'); chip.type = 'button'; chip.style.setProperty('--i', index);
        chip.append(svgIcon(icon), el('span', '', text));
        chip.addEventListener('click', () => { input.value = text; autosize(); paintScope(); closeMentions(); input.focus(); });
        chips.append(chip);
      });
      empty.append(chips);
    }
    log.replaceChildren(empty);
  }
  let follow = true, programmatic = false;
  let contextBase = { used: 0, budget: BUDGET };
  const nearBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 72;
  function scroll(force = false) {
    if (!force && !follow) { jump.hidden = false; return; }
    follow = true;
    programmatic = true;
    log.scrollTop = log.scrollHeight;
    programmatic = false;
    jump.hidden = true;
  }
  log.addEventListener('scroll', () => {
    if (programmatic) return;
    follow = nearBottom();
    jump.hidden = follow;
  });
  log.addEventListener('wheel', event => { if (event.deltaY < 0) { follow = false; if (!nearBottom()) jump.hidden = false; } }, { passive: true });
  jump.addEventListener('click', () => scroll(true));
  function paintContext(info) {
    if (info && Number.isFinite(info.used) && Number.isFinite(info.budget) && info.budget > 0) contextBase = { used: Math.max(0, info.used), budget: info.budget };
    const ratio = Math.max(0, Math.min(1, (contextBase.used + estimateTokens(input.value)) / contextBase.budget));
    contextFill.style.width = `${Math.round(ratio * 1000) / 10}%`;
    contextLabel.textContent = `${Math.round(ratio * 100)}%`;
    contextMeter.classList.toggle('is-high', ratio >= COMPRESS_AT);
  }
  function userMessage(text, { followEnd = true } = {}) {
    log.querySelector('.aia-empty')?.remove();
    const node = el('div', 'aia-user');
    node.append(el('div', 'aia-bubble', text));
    log.append(node);
    if (followEnd) scroll();
  }
  function assistantMessage(text) {
    const node = el('div', 'aia-turn'), body = el('div', 'aia-turn-body'), answer = el('div', 'aia-answer');
    renderMarkdown(answer, text);
    body.append(answer); node.append(orb(), body); log.append(node);
  }
  function closeSessions() { sessionsPop.hidden = true; sessionsButton.setAttribute('aria-expanded', 'false'); }
  function sessionWhen(updatedAt) {
    const days = Math.floor((Date.now() - updatedAt) / 86400000);
    if (days <= 0) return '오늘';
    if (days === 1) return '어제';
    return `${days}일 전`;
  }
  async function toggleSessions() {
    if (!sessionsPop.hidden) { closeSessions(); return; }
    closeMenu(); closeScopePop();
    const list = await api.invoke('ai:agent-sessions');
    sessionsPop.replaceChildren();
    if (!list.length) sessionsPop.append(el('p', 'aia-sessions-note', '저장된 대화가 없습니다.'));
    for (const session of list) {
      const button = el('button', `aia-session${session.active ? ' is-active' : ''}`);
      button.type = 'button';
      button.append(el('span', 'aia-session-title', session.title), el('span', 'aia-session-when', sessionWhen(session.updatedAt)));
      button.addEventListener('click', () => { openSession(session.id).catch(error => toast(strip(error.message), 'error')); });
      sessionsPop.append(button);
    }
    sessionsPop.append(el('p', 'aia-sessions-note', '대화는 7일 동안 이 PC에 저장됩니다.'));
    sessionsPop.hidden = false;
    sessionsButton.setAttribute('aria-expanded', 'true');
  }
  async function openSession(id) {
    if (busy) { toast('AI가 작업 중입니다. 먼저 중지하세요.', 'info'); return; }
    const data = await api.invoke('ai:agent-open', { id });
    closeSessions();
    log.replaceChildren();
    if (!data.messages?.length) paintEmpty();
    else for (const message of data.messages) {
      if (message.role === 'user') userMessage(message.content, { followEnd: false });
      else assistantMessage(message.content);
    }
    paintContext(data.context);
    follow = true;
    scroll(true);
    input.focus();
  }
  api.invoke('ai:agent-usage').then(info => paintContext(info)).catch(() => {});

  /** One AI answer: a thinking line, interim notes, step cards, the final reply and an undo button. */
  function createTurn(before) {
    const node = el('div', 'aia-turn'), avatar = orb(), body = el('div', 'aia-turn-body');
    const thinking = el('div', 'aia-thinking'); thinking.append(el('span', 'aia-shimmer', '생각하는 중'), el('span', 'aia-dots'));
    body.append(thinking); node.append(avatar, body); log.append(node); scroll();
    const cards = new Map(); let applied = 0, expected = before, blocked = false, live = null, revealTimer = null, compressedNoted = false;
    const shownText = node => (node?.firstChild?.nodeType === 3 ? node.firstChild.textContent : '');
    const stopReveal = () => { if (revealTimer) { clearTimeout(revealTimer); revealTimer = null; } };
    function revealToward(node) {
      const write = value => { if (!node.firstChild || node.firstChild.nodeType !== 3) node.textContent = value; else node.firstChild.textContent = value; };
      if (reduced()) { write(node.dataset.full || ''); return; }
      if (revealTimer) return;
      const tick = () => {
        revealTimer = null;
        if (!node.isConnected || live !== node) return;
        const target = node.dataset.full || '';
        let current = shownText(node);
        if (!target.startsWith(current)) current = '';
        if (current.length >= target.length) return;
        write(target.slice(0, current.length + Math.min(4, target.length - current.length)));
        scroll();
        revealTimer = setTimeout(tick, 20);
      };
      tick();
    }
    function waitReveal(node) {
      revealToward(node);
      return new Promise(resolve => {
        const check = () => {
          if (!node.isConnected || reduced() || shownText(node).length >= (node.dataset.full || '').length) { stopReveal(); resolve(); return; }
          setTimeout(check, 40);
        };
        check();
      });
    }
    function settleLive() {
      if (!live) return;
      stopReveal();
      const text = live.dataset.full || shownText(live);
      live.classList.remove('is-streaming');
      delete live.dataset.full;
      renderMarkdown(live, text);
      live.classList.add('aia-note');
      live = null;
    }
    const matchesWorkspace = () => JSON.stringify(getContext()?.workspace) === JSON.stringify(expected);
    const icon = kind => (kind === 'read' ? 'search' : kind === 'delete' ? 'trash' : 'sparkle');
    return {
      apply(document) {
        if (blocked) return;
        if (!matchesWorkspace() || !applyWorkspace(document)) {
          blocked = true;
          toast('작업 중 워크스페이스가 변경되어 나머지 AI 변경을 적용하지 않았습니다.', 'error');
          api.invoke('ai:agent-cancel').catch(() => {});
          return;
        }
        expected = getContext()?.workspace;
        applied++;
        flashApp();
      },
      thinking(step) {
        settleLive();
        thinking.firstChild.textContent = step > 1 ? '이어서 작업하는 중' : '생각하는 중';
        if (body.lastChild !== thinking) body.append(thinking);
        scroll();
      },
      draft(text) {
        if (!live) {
          live = el('div', 'aia-answer is-streaming');
          live.append(document.createTextNode(''));
          body.insertBefore(live, thinking);
        }
        live.dataset.full = text;
        revealToward(live);
      },
      compressedNote() {
        if (compressedNoted) return;
        compressedNoted = true;
        const note = el('div', 'aia-note', '이전 대화가 길어 모델에는 요약만 넘기도록 압축했습니다. 이 채팅의 내용은 그대로입니다.');
        body.insertBefore(note, thinking);
        scroll();
      },
      note(text) { const note = el('div', 'aia-note'); renderMarkdown(note, text); body.insertBefore(note, thinking); scroll(); },
      step(event) {
        let card = cards.get(event.id);
        if (!card) {
          card = el('div', `aia-step kind-${event.kind}`);
          card.append(el('span', 'aia-step-icon'), el('span', 'aia-step-label'), el('span', 'aia-step-state'));
          card.firstChild.append(svgIcon(icon(event.kind)));
          cards.set(event.id, card); body.insertBefore(card, thinking);
        }
        card.dataset.status = event.status;
        card.children[1].textContent = event.label;
        card.children[2].textContent = { pending: '승인 대기', done: event.kind === 'read' ? '읽음' : event.kind === 'delete' ? '삭제됨' : '적용됨', rejected: '거부함', failed: '실패' }[event.status] || '';
        if (Array.isArray(event.items) && event.items.length) {
          let items = card.querySelector('.aia-step-items');
          if (!items) { items = el('ul', 'aia-step-items'); card.append(items); }
          items.replaceChildren(...event.items.map(line => el('li', '', line)));
        }
        card.title = event.error || '';
        card.querySelector('.aia-approve')?.remove();
        if (event.status === 'pending') {
          const ask = el('div', 'aia-approve');
          const answer = (allow, nextMode) => { ask.remove(); if (nextMode) setMode(nextMode); api.invoke('ai:agent-approve', { id: event.id, allow, mode: nextMode }).catch(() => {}); };
          const yes = el('button', 'aia-allow', '허용'), no = el('button', 'aia-deny', '거부'), always = el('button', 'aia-always', event.kind === 'delete' ? '이번만이 아니라 항상 허용' : '이후 자동으로 허용');
          for (const b of [yes, no, always]) b.type = 'button';
          yes.addEventListener('click', () => answer(true));
          no.addEventListener('click', () => answer(false));
          always.addEventListener('click', () => answer(true, event.kind === 'delete' ? 'always' : 'auto'));
          ask.append(yes, no, always); card.append(ask);
          thinking.firstChild.textContent = '승인을 기다리는 중';
          if (view !== 'open') { pill.classList.add('needs-attention'); pillText.textContent = '승인이 필요합니다'; }
          setTimeout(() => yes.focus(), 30);
        }
        if (event.status !== 'pending' && thinking.firstChild.textContent === '승인을 기다리는 중') thinking.firstChild.textContent = '작업하는 중';
        scroll();
      },
      ask(event) {
        thinking.firstChild.textContent = '답을 기다리는 중';
        const form = el('form', 'aia-ask');
        form.append(el('p', 'aia-ask-title', 'AI가 묻습니다'));
        const fields = [];
        for (const question of event.questions || []) {
          const block = el('fieldset', 'aia-ask-q');
          block.append(el('legend', '', question.prompt));
          if (question.kind === 'choice') {
            for (const option of question.options) {
              const label = el('label', 'aia-ask-option');
              const choice = el('input');
              choice.type = question.multiple ? 'checkbox' : 'radio';
              choice.name = `ask-${event.id}-${question.id}`;
              choice.value = option;
              label.append(choice, el('span', '', option));
              block.append(label);
            }
          } else {
            const area = el('textarea', 'aia-ask-text');
            area.rows = 2; area.maxLength = 4000; area.placeholder = '서술형 답변';
            block.append(area);
          }
          fields.push({ question, block });
          form.append(block);
        }
        const submit = el('button', 'aia-allow', '답변 보내기'); submit.type = 'submit';
        form.append(submit);
        form.addEventListener('submit', event2 => {
          event2.preventDefault();
          const answers = [];
          for (const field of fields) {
            if (field.question.kind === 'choice') {
              const picked = [...field.block.querySelectorAll('input:checked')].map(node => node.value);
              field.block.classList.toggle('is-missing', !picked.length);
              if (!picked.length) return;
              answers.push({ id: field.question.id, text: picked.join(', ') });
            } else answers.push({ id: field.question.id, text: field.block.querySelector('textarea').value.trim() });
          }
          submit.disabled = true; submit.textContent = '보냈습니다';
          api.invoke('ai:agent-answer', { id: event.id, answers }).catch(() => { submit.disabled = false; submit.textContent = '답변 보내기'; });
        });
        body.insertBefore(form, thinking);
        if (view !== 'open') { pill.classList.add('needs-attention'); pillText.textContent = '질문이 있습니다'; }
        scroll();
      },
      async finish({ reply, model: used, changes = [], context }) {
        thinking.remove();
        if (context) paintContext(context);
        if (!live) { live = el('div', 'aia-answer'); live.append(document.createTextNode('')); body.append(live); }
        live.dataset.full = reply || '';
        await waitReveal(live);
        live.classList.remove('is-streaming');
        delete live.dataset.full;
        renderMarkdown(live, reply);
        if (changes.length) {
          const recap = el('ul', 'aia-recap');
          for (const line of changes) recap.append(el('li', '', line));
          body.append(recap);
        }
        if (applied) {
          const footer = el('div', 'aia-turn-footer');
          footer.append(el('span', '', `변경 ${applied}개 적용`));
          const undo = el('button', 'aia-undo'); undo.type = 'button'; undo.append(svgIcon('history'), el('span', '', '이번 변경 되돌리기'));
          undo.addEventListener('click', () => {
            if (!matchesWorkspace() || !applyWorkspace(before)) { toast('워크스페이스가 바뀌어 되돌릴 수 없습니다. 저장 이력을 이용하세요.', 'error'); return; }
            undo.disabled = true; undo.lastChild.textContent = '되돌렸습니다';
            toast('AI가 바꾼 내용을 되돌렸습니다.', 'success');
          });
          footer.append(undo); body.append(footer);
        }
        if (used) body.append(el('span', 'aia-meta', used));
        scroll();
      },
      fail(message) { thinking.remove(); body.append(el('div', 'aia-error', message)); scroll(); }
    };
  }

  const unsubscribe = api.onAiAgentEvent?.(event => {
    if (!turn) return;
    if (event.type === 'thinking') turn.thinking(event.step);
    else if (event.type === 'context') { paintContext(event); if (event.compressed) turn.compressedNote(); }
    else if (event.type === 'draft') turn.draft(event.text);
    else if (event.type === 'message') turn.note(event.text);
    else if (event.type === 'step') turn.step(event);
    else if (event.type === 'ask') turn.ask(event);
    else if (event.type === 'workspace') turn.apply(event.workspace);
  });
  if (unsubscribe) remove.push(unsubscribe);
  function flashApp() { if (reduced()) return; document.body.classList.remove('aia-applied'); void document.body.offsetWidth; document.body.classList.add('aia-applied'); }

  function setBusy(value) {
    busy = value;
    panel.classList.toggle('is-busy', value); pill.classList.toggle('is-busy', value);
    document.body.classList.toggle('aia-working', value);
    sendButton.classList.toggle('is-stop', value);
    sendButton.replaceChildren(svgIcon(value ? 'stop' : 'up'));
    sendButton.setAttribute('aria-label', value ? '중지' : '보내기');
    chip.disabled = value; if (value) closeMenu();
    if (!value) { pill.classList.remove('needs-attention'); pillText.textContent = 'AI 도우미'; }
  }
  async function send() {
    if (busy) { api.invoke('ai:agent-cancel').catch(() => {}); return; }
    const text = input.value.trim();
    if (!text) return;
    const context = getContext();
    if (!context) { toast('워크스페이스를 먼저 열어 주세요.', 'info'); return; }
    if (!connected()) { toast('AI 계정을 먼저 연결해 주세요.', 'info'); openSettings(); return; }
    input.value = ''; autosize(); closeMentions(); closeScopePop();
    userMessage(text);
    const current = turn = createTurn(structuredClone(context.workspace));
    setBusy(true);
    try {
      const result = await api.invoke('ai:agent-send', { message: text, workspace: context.workspace, activeProblemId: context.activeProblemId,
        sections: enabledSections(), mentions: parseMentions(context.workspace, text).map(({ kind, id }) => ({ kind, id })),
        mode, provider: choice.provider, model: choice.model, effort: choice.effort });
      await current.finish(result);
      if (result?.context) paintContext(result.context);
    } catch (error) { current.fail(strip(error.message)); }
    finally { if (turn === current) turn = null; setBusy(false); input.focus(); }
  }
  async function newChat() {
    if (busy) { toast('AI가 작업 중입니다. 먼저 중지하세요.', 'info'); return; }
    const result = await api.invoke('ai:agent-reset').catch(() => null);
    closeSessions();
    log.replaceChildren(); paintEmpty();
    paintContext(result?.context || { used: 0, budget: BUDGET });
    input.focus();
  }
  const autosize = () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 180)}px`; box.classList.toggle('has-text', !!input.value.trim()); };
  let mentionItems = [], mentionIndex = 0, mentionAt = -1;
  function closeMentions() { mentionMenu.hidden = true; mentionMenu.replaceChildren(); mentionItems = []; }
  function activeProblem(context) {
    if (!context?.activeProblemId) return null;
    for (const lesson of context.workspace.lessons) {
      const problem = lesson.problems.find(item => item.id === context.activeProblemId);
      if (problem) return { problem, lesson };
    }
    return null;
  }
  function closeScopePop() { scopePop.hidden = true; scopeBar.querySelector('.aia-scope-open')?.setAttribute('aria-expanded', 'false'); }
  scopePop.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeScopePop(); input.focus(); } });
  function scopeSample(context) {
    const open = activeProblem(context);
    if (open) return open.problem;
    const mentions = parseMentions(context.workspace, input.value);
    return context.workspace.lessons.flatMap(lesson => lesson.problems).find(problem => mentions.some(mention => mention.kind === 'problem' && mention.id === problem.id)) || null;
  }
  function paintScopePop(sample) {
    const list = el('div', 'aia-scope-checks');
    const all = el('input'); all.type = 'checkbox';
    const enabled = enabledSections();
    all.checked = enabled.length === SECTIONS.length;
    all.indeterminate = enabled.length > 0 && enabled.length < SECTIONS.length;
    const allLabel = el('label', 'aia-scope-check is-all');
    allLabel.append(all, el('span', '', '모두'));
    all.addEventListener('change', () => {
      if (all.checked) hidden.clear(); else SECTIONS.forEach(([id]) => hidden.add(id));
      writeStore({ hidden: [...hidden] });
      paintScopePop(sample);
      scopeBar.querySelector('.aia-scope-open span')?.replaceChildren(document.createTextNode(`보는 항목 ${enabledSections().length}/${SECTIONS.length}`));
    });
    list.append(allLabel);
    for (const [id, label] of SECTIONS) {
      const box = el('input'); box.type = 'checkbox'; box.checked = !hidden.has(id);
      const row = el('label', 'aia-scope-check');
      row.append(box, el('span', 'aia-scope-check-name', label), el('span', 'aia-scope-state', sectionState(sample, id)));
      box.addEventListener('change', () => {
        if (box.checked) hidden.delete(id); else hidden.add(id);
        writeStore({ hidden: [...hidden] });
        const count = enabledSections().length;
        all.checked = count === SECTIONS.length;
        all.indeterminate = count > 0 && count < SECTIONS.length;
        scopeBar.querySelector('.aia-scope-open span')?.replaceChildren(document.createTextNode(`보는 항목 ${count}/${SECTIONS.length}`));
      });
      list.append(row);
    }
    const title = el('p', 'aia-scope-pop-title', '이번 요청에 포함할 항목');
    const note = el('p', 'aia-scope-hint', sample ? '체크를 끄면 그 내용은 이번 요청에서 AI에게 보이지 않습니다.' : '문제를 열거나 @로 지정하면 각 항목에 있는 내용이 표시됩니다.');
    scopePop.replaceChildren(title, list, note);
  }
  function paintScope() {
    const context = getContext();
    const openPop = !scopePop.hidden;
    scopeBar.replaceChildren();
    if (!context?.workspace) { scopeBar.hidden = true; closeScopePop(); return; }
    scopeBar.hidden = false;
    const open = activeProblem(context);
    const mentions = parseMentions(context.workspace, input.value);
    const head = el('div', 'aia-scope-line');
    head.append(el('span', 'aia-scope-label', 'AI가 보는 범위'));
    head.append(el('span', 'aia-scope-fixed', '워크스페이스 구조'));
    head.append(el('span', 'aia-scope-fixed', open ? `지금 문제 · ${open.problem.title}` : '열린 문제 없음'));
    for (const mention of mentions) head.append(el('span', 'aia-scope-tag', mention.kind === 'lesson' ? `@수업 ${mention.title}` : `@문제 ${mention.title}`));
    const scopeButton = el('button', 'aia-scope-open'); scopeButton.type = 'button';
    scopeButton.setAttribute('aria-haspopup', 'dialog'); scopeButton.setAttribute('aria-expanded', String(openPop));
    scopeButton.title = 'AI에게 보여줄 항목을 체크박스로 고칩니다';
    scopeButton.append(el('span', '', `보는 항목 ${enabledSections().length}/${SECTIONS.length}`));
    scopeButton.addEventListener('click', () => {
      if (scopePop.hidden) { paintScopePop(scopeSample(getContext())); scopePop.hidden = false; scopeButton.setAttribute('aria-expanded', 'true'); scopePop.querySelector('input')?.focus(); }
      else closeScopePop();
    });
    head.append(scopeButton);
    scopeBar.append(head, scopePop);
    if (!open && !mentions.length) scopeBar.append(el('p', 'aia-scope-hint', '@를 입력하면 수업이나 그 안의 문제를 지정할 수 있습니다.'));
    if (openPop) paintScopePop(scopeSample(context));
  }
  function paintMentions() {
    const context = getContext();
    const caret = input.selectionStart ?? 0;
    const upto = input.value.slice(0, caret);
    const at = upto.lastIndexOf('@');
    if (!context?.workspace || at < 0) { closeMentions(); return; }
    const before = at > 0 ? upto[at - 1] : '';
    const query = upto.slice(at + 1);
    if ((before && !/\s/.test(before)) || query.includes('\n') || query.length > 60) { closeMentions(); return; }
    const rows = [];
    context.workspace.lessons.forEach((lesson, lessonIndex) => {
      rows.push({ kind: 'lesson', title: lesson.title, hint: `수업 ${lessonIndex + 1}`, token: `@수업:${lesson.title}` });
      lesson.problems.forEach((problem, problemIndex) => rows.push({ kind: 'problem', title: problem.title, hint: `${lesson.title} · ${lessonIndex + 1}-${problemIndex + 1}`, token: `@문제:${problem.title}` }));
    });
    const kind = query.startsWith('수업:') ? 'lesson' : query.startsWith('문제:') ? 'problem' : '';
    const needle = query.replace(/^(수업:|문제:)/, '').trim().toLowerCase();
    mentionItems = rows.filter(row => (!kind || row.kind === kind) && (!needle || `${row.title} ${row.hint}`.toLowerCase().includes(needle))).slice(0, 8);
    if (!mentionItems.length) { closeMentions(); return; }
    mentionAt = at;
    if (mentionIndex >= mentionItems.length) mentionIndex = 0;
    mentionMenu.hidden = false;
    mentionMenu.replaceChildren();
    mentionItems.forEach((item, index) => {
      const button = el('button', 'aia-mention');
      button.type = 'button';
      button.setAttribute('role', 'option');
      button.setAttribute('aria-selected', String(index === mentionIndex));
      button.append(el('span', 'aia-mention-kind', item.kind === 'lesson' ? '수업' : '문제'), el('span', 'aia-mention-title', item.title), el('span', 'aia-mention-hint', item.hint));
      button.addEventListener('mousedown', event => { event.preventDefault(); chooseMention(index); });
      mentionMenu.append(button);
    });
  }
  function chooseMention(index) {
    const item = mentionItems[index];
    if (!item) return;
    const end = input.selectionStart ?? input.value.length;
    input.value = `${input.value.slice(0, mentionAt)}${item.token} ${input.value.slice(end)}`;
    const caret = mentionAt + item.token.length + 1;
    input.setSelectionRange(caret, caret);
    closeMentions(); autosize(); paintScope(); input.focus();
  }
  input.addEventListener('input', () => { autosize(); paintMentions(); paintScope(); paintContext(); });
  input.addEventListener('click', paintMentions);
  input.addEventListener('keyup', event => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') paintMentions(); });
  input.addEventListener('keydown', event => {
    if (!mentionMenu.hidden && !event.isComposing) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        mentionIndex = (mentionIndex + (event.key === 'ArrowDown' ? 1 : -1) + mentionItems.length) % mentionItems.length;
        paintMentions();
        return;
      }
      if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); chooseMention(mentionIndex); return; }
      if (event.key === 'Escape') { event.preventDefault(); closeMentions(); return; }
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); if (!busy) send(); }
    if (event.key === 'Escape') { if (!sessionsPop.hidden) { closeSessions(); return; } if (!scopePop.hidden) { closeScopePop(); return; } minimize(); }
  });
  sendButton.addEventListener('click', send);

  // The title-bar button; teacher.js puts it in the shell on every layout.
  let launch = null;
  function launcher() {
    launch = el('button', 'ide-ai-launch'); launch.type = 'button'; launch.title = 'AI 도우미 열기/닫기';
    launch.append(orb(), el('span', '', 'AI 도우미'));
    launch.classList.toggle('is-active', view === 'open');
    launch.addEventListener('click', toggle);
    return launch;
  }
  // Other screens (the problem editor) can open the assistant with a request ready to send.
  const onRequest = event => { open(); if (event.detail?.prompt) { input.value = event.detail.prompt; autosize(); paintScope(); input.focus(); } };
  addEventListener('classtime:ai-assistant', onRequest); remove.push(() => removeEventListener('classtime:ai-assistant', onRequest));
  if (saved.view === 'open') open(); else if (saved.view === 'minimized') { view = 'minimized'; show(pill, 'is-entering'); }
  return { open, minimize, close, toggle, launcher, element: panel, refreshScope: paintScope,
    dispose() { for (const stop of remove) stop(); panel.remove(); pill.remove(); } };
}

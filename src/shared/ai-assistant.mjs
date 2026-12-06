import { bindContextMenu, menuAction, buttonMenuAction, buttonMenuActions, copyMenuAction, textMenuActions, visibleText } from './context-menu.mjs';
import { api, el, action, iconButton, toast } from './dom.mjs';
import { svgIcon } from './icons.mjs';
import { createAiModelPicker } from './ai-model-picker.mjs';
import { createAiComposer, createAiComposerControls, createAiContextMeter, isAiComposition, insertAiMention, aiConnectionLabel, createAiFailure, createAiInputHint } from './ai-composer.mjs';
import { mentionDeletion } from './ai-mention-input.mjs';
import { createAiActivity, createAiDraft, paintStableStep, createAiScrollFollower, paintStableMarkdown, createAiReviewSelection, createAiSkillView, createAiHistoryPopup, renderAiMarkdown, aiMarkdownMenuActions, createAiAnnouncement, createAiWorkspaceDrafts } from './ai-response.mjs';
import { renderMarkdown } from './markdown.mjs';
const renderClioMarkdown = (host, text) => renderAiMarkdown(host, text, renderMarkdown);
import { SECTIONS, mentionRanges, parseMentions, sectionState } from '../../core/ai/scope.cjs';
import { BUDGET, COMPRESS_AT, estimateTokens } from '../../core/ai/context.cjs';

// 클리오 AI (teacher, docs/AI_ASSIST.md): a floating chat window inside the app. It can be moved (drag the header),
// resized (any edge or corner), minimized to a pill and closed; the [클리오 AI] button in the title bar brings it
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
const TOP_GUTTER = 44;
const ASSISTANT_NAME = '클리오 AI';
const strip = message => String(message || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const reduced = () => document.documentElement.dataset.reducedMotion === 'true' || !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

export function clampAssistantRect(r, vw, vh) {
  const w = Math.min(Math.max(r.w, MIN.w), vw - 16), h = Math.min(Math.max(r.h, MIN.h), vh - 16);
  return { w, h, x: Math.min(Math.max(r.x, 8), vw - w - 8), y: Math.max(TOP_GUTTER, Math.min(r.y, vh - h - 8)) };
}

function readStore() { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; } }
function writeStore(value) { try { localStorage.setItem(STORE, JSON.stringify({ ...readStore(), ...value })); } catch { /* private mode */ } }

/**
 * getContext() → { workspace, activeProblemId } of the open workspace (or null); applyWorkspace(doc) takes over a
 * changed workspace; openSettings() opens 앱 설정 > 클리오 AI. Returns { toggle, open, minimize, close, element }.
 */
export function createAiAssistant({ getContext, applyWorkspace, revealTarget, saveWorkspace, restoreWorkspace, checkTarget, openSettings = () => {} }) {
  const saved = readStore();
  let mode = MODES.some(([id]) => id === saved.mode) ? saved.mode : 'ask';
  let rect = saved.rect || null, view = 'closed', busy = false, switchingChat = false, stopping = false, status = null, turn = null;
  let docked = saved.docked !== false, dockHost = null, dockRegistration = null, plan = saved.plan === true;
  let workspaceId = null, legacyOpen = false, queued = null, checking = false, restoring = false;
  const workspaceDrafts = createAiWorkspaceDrafts();
  let steeringOpen = false, steeringSending = false;
  let restrictEdits = true;
  const hidden = new Set((Array.isArray(saved.hidden) ? saved.hidden : []).filter(id => SECTIONS.some(([key]) => key === id)));
  const enabledSections = () => SECTIONS.map(([id]) => id).filter(id => !hidden.has(id));
  const remove = [];
  const showSettings = () => openSettings()?.addEventListener('close', refreshStatus, { once: true });

  // ---- frame ---------------------------------------------------------------------------------------------
  const panel = el('section', 'aia');
  panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', `${ASSISTANT_NAME}`); panel.hidden = true;
  const header = el('header', 'aia-header');
  const orb = () => { const o = el('span', 'aia-orb'); o.setAttribute('aria-hidden', 'true'); o.append(el('span', 'aia-orb-core')); return o; };
  const heading = el('div', 'aia-heading'), subtitle = el('span', 'aia-subtitle', '');
  heading.append(el('strong', '', ASSISTANT_NAME), subtitle);
  const sessionsPop = el('div', 'aia-sessions');
  sessionsPop.hidden = true; sessionsPop.setAttribute('role', 'dialog'); sessionsPop.setAttribute('aria-label', '저장된 대화');
  const sessionsButton = iconButton('history', '대화 목록', () => { toggleSessions().catch(error => toast(strip(error.message), 'error')); }, 'aia-icon');
  const newChatButton = iconButton('plus', '새 대화', () => newChat(), 'aia-icon');
  const dockButton = iconButton('dock', `${ASSISTANT_NAME} 고정 전환`, () => {
    docked = !docked; writeStore({ docked }); place();
  }, 'aia-icon');
  sessionsButton.setAttribute('aria-expanded', 'false');
  const headerButtons = el('div', 'aia-header-buttons');
  headerButtons.append(sessionsButton, newChatButton, dockButton,
    iconButton('minus', '최소화', () => minimize(), 'aia-icon'), iconButton('close', '닫기', () => close(), 'aia-icon'));
  header.append(orb(), heading, headerButtons);
  const glow = el('div', 'aia-progress'); glow.setAttribute('aria-hidden', 'true');
  const logWrap = el('div', 'aia-log-wrap');
  const log = el('div', 'aia-log'); log.setAttribute('role', 'region'); log.setAttribute('aria-label', '클리오 AI 대화 내용');
  bindContextMenu(log, event => aiMarkdownMenuActions(event.target, log));
  const announcement = createAiAnnouncement();
  const checks = el('div', 'aia-checks'); checks.hidden = true;
  const inspectionItems = new Map();
  const viewTabs = el('div', 'aia-view-tabs');
  viewTabs.setAttribute('role', 'group'); viewTabs.setAttribute('aria-label', `${ASSISTANT_NAME} 화면`);
  const paneButtons = new Map();
  function selectPane(name) {
    panel.dataset.pane = name;
    logWrap.hidden = name === 'checks'; checks.hidden = name !== 'checks';
    for (const [key, button] of paneButtons) button.setAttribute('aria-pressed', String(key === name));
    if (name === 'checks') paintChecks();
    else if (name === 'chat') scroll(true);
  }
  for (const [id, label] of [['chat', '대화'], ['changes', '변경'], ['checks', '검사']]) {
    const button = action(label, () => selectPane(id), 'aia-view-tab');
    button.setAttribute('aria-pressed', String(id === 'chat'));
    paneButtons.set(id, button); viewTabs.append(button);
  }
  panel.dataset.pane = 'chat';
  const jump = el('button', 'aia-jump'); jump.type = 'button'; jump.hidden = true;
  jump.append(svgIcon('down'), el('span', '', '최신 메시지로'));
  logWrap.append(log, jump, announcement.element);
  const box = el('div', 'aia-input');
  const field = el('div', 'aia-mention-field');
  const backdrop = el('div', 'aia-textarea aia-mention-backdrop');
  backdrop.setAttribute('aria-hidden', 'true');
  const input = el('textarea', 'aia-textarea');
  input.rows = 1; input.maxLength = 8000; input.placeholder = '요청 입력 · @로 수업이나 문제 지정'; input.title = 'Enter 보내기 · Shift+Enter 줄바꿈 · @ 수업·문제 지정';
  input.setAttribute('aria-label', `${ASSISTANT_NAME}에게 요청`);
  field.append(backdrop, input);
  const sendButton = el('button', 'aia-send'); sendButton.type = 'button'; sendButton.setAttribute('aria-label', '보내기'); sendButton.append(svgIcon('up'));
  const queueButton = action('예약', () => queueRequest(), 'aia-card-button aia-queue-action');
  queueButton.hidden = true; queueButton.title = '현재 작업이 끝난 뒤 다음 요청 보내기';
  const steerButton = action('지시 추가', () => steerRequest(), 'aia-card-button aia-queue-action');
  steerButton.hidden = true; steerButton.title = '현재 작업의 다음 단계에 지시를 반영합니다';
  const queueRow = el('div', 'aia-queue-row'); queueRow.hidden = true;
  const planButton = action('계획', () => {
    plan = !plan; planButton.setAttribute('aria-pressed', String(plan)); writeStore({ plan });
  }, 'aia-mode aia-plan');
  planButton.setAttribute('aria-pressed', String(plan));
  planButton.title = '초안을 만든 뒤 선택한 변경을 검토하고 적용합니다.';
  const modeGroup = el('div', 'aia-modes'); modeGroup.setAttribute('role', 'radiogroup'); modeGroup.setAttribute('aria-label', '허용 단계');
  const modeButtons = new Map();
  for (const [id, label, hint] of MODES) {
    const button = el('button', 'aia-mode', label); button.type = 'button'; button.title = hint; button.setAttribute('role', 'radio');
    button.addEventListener('click', () => setMode(id));
    modeButtons.set(id, button); modeGroup.append(button);
  }
  const modeThumb = el('span', 'aia-mode-thumb'); modeGroup.prepend(modeThumb);
  const modelPicker = createAiModelPicker({
    onRemember: change => api.invoke('ai:preferences', change),
    onPendingChange: () => paintControls(),
    onSettings: showSettings,
    onStatus: next => { status = next; paintEmpty(); },
    preferConnected: true,
    onPaint: (choice, provider, currentStatus) => {
      subtitle.textContent = provider.loggedIn
        ? `${choice.modelLabel} · ${aiConnectionLabel(provider, currentStatus, choice.model)}`
        : aiConnectionLabel(provider, currentStatus, choice.model);
    }
  });
  const choice = modelPicker.choice;
  const tools = createAiComposerControls({ leading: [planButton, modeGroup], modelPicker });
  const mentionMenu = el('div', 'aia-mentions'); mentionMenu.hidden = true; mentionMenu.setAttribute('role', 'listbox'); mentionMenu.setAttribute('aria-label', '수업·문제 지정');
  const mentionButton = el('button', 'aia-mention-trigger', '@');
  mentionButton.type = 'button'; mentionButton.title = '수업 또는 문제 지정';
  mentionButton.setAttribute('aria-label', '수업 또는 문제 지정');
  mentionMenu.id = 'aia-editor-mention-menu';
  input.setAttribute('aria-controls', mentionMenu.id);
  mentionButton.setAttribute('aria-controls', mentionMenu.id);
  mentionButton.addEventListener('click', () => {
    if (!getContext()?.workspace) return;
    if (!mentionMenu.hidden) { closeMentions(); input.focus(); return; }
    if (insertAiMention(input)) { paintInput(); paintScope(); paintMentions(); paintContext(); paintQueue(); }
  });
  box.append(mentionMenu, mentionButton, field, steerButton, queueButton, sendButton);
  const scopeBar = el('div', 'aia-scope'); scopeBar.hidden = true;
  const scopePop = el('div', 'aia-scope-pop'); scopePop.hidden = true; scopePop.setAttribute('role', 'dialog'); scopePop.setAttribute('aria-label', 'AI가 보는 항목');
  const context = createAiContextMeter({
    title: '이 대화가 모델에 전달되는 양입니다. 약 70%를 넘으면 이전 대화를 요약으로 압축합니다.',
    ariaLabel: '클리오 AI 참고 분량'
  });
  const { element: contextMeter, fill: contextFill, label: contextLabel } = context;
  const inputHint = createAiInputHint(input, 'aia-teacher-input-hint');
  const composer = createAiComposer({
    beforeInput: [scopeBar, queueRow], input: box, controls: tools, contextMeter, inputHint: inputHint.element
  });
  const askHost = el('div', 'aia-ask-host'); askHost.hidden = true;
  const paintPill = () => {
    const waiting = askHost.firstElementChild?.dataset.waiting;
    pill.classList.toggle('needs-attention', !!waiting);
    pillText.textContent = waiting || (stopping ? 'AI 중지 중' : busy ? 'AI 작업 중' : ASSISTANT_NAME);
  };
  const clearAsk = () => { askHost.replaceChildren(); askHost.hidden = true; paintPill(); paintQueue(); };
  const showAsk = (content, waiting) => {
    content.dataset.waiting = waiting;
    askHost.replaceChildren(content); askHost.hidden = false; paintPill();
    paintQueue();
    if (view === 'open') content.querySelector('input, textarea, button')?.focus({ preventScroll: true });
  };
  panel.append(glow, header, viewTabs, logWrap, checks, askHost, composer, sessionsPop);
  for (const edge of ['n', 'e', 's', 'w', 'ne', 'nw', 'se', 'sw']) { const handle = el('span', `aia-resize aia-resize-${edge}`); handle.dataset.edge = edge; panel.append(handle); }

  const pill = el('button', 'aia-pill'); pill.type = 'button'; pill.hidden = true;
  const pillText = el('span', 'aia-pill-text', ASSISTANT_NAME);
  pill.append(orb(), pillText);
  pill.addEventListener('click', () => open());
  document.body.append(panel, pill);

  // ---- geometry: move, resize, keep inside the window ----------------------------------------------------
  const clampRect = r => clampAssistantRect(r, innerWidth, innerHeight);
  const place = () => {
    const attached = docked && dockHost?.isConnected && innerWidth >= 1120;
    if (dockRegistration) {
      dockRegistration.setDocked(!!attached);
      dockRegistration.setVisible(view === 'open', { activate: false });
    } else {
      const host = attached ? dockHost : document.body;
      if (panel.parentElement !== host) host.append(panel);
    }
    panel.classList.toggle('is-docked', !!attached);
    dockButton.setAttribute('aria-pressed', String(docked));
    dockButton.hidden = !dockHost || innerWidth < 1120;
    if (attached) {
      Object.assign(panel.style, { left: '', top: '', width: '', height: '' });
      return;
    }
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
    if (panel.classList.contains('is-docked') || event.target.closest('button')) return;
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
  const exits = new Map();
  const animateOut = (node, className) => new Promise(resolve => {
    exits.get(node)?.(false);
    if (node.hidden || reduced()) { node.hidden = true; resolve(); return; }
    node.classList.add(className);
    const done = hide => {
      clearTimeout(timer); node.removeEventListener('animationend', ended); exits.delete(node);
      node.classList.remove(className); if (hide) node.hidden = true;
      resolve();
    };
    const ended = event => { if (event.target === node && event.animationName === (className === 'is-minimizing' ? 'aia-minimize' : 'aia-exit')) done(true); };
    const timer = setTimeout(() => done(true), 400);
    exits.set(node, done);
    node.addEventListener('animationend', ended);
  });
  function show(node, className) {
    exits.get(node)?.(false);
    node.hidden = false;
    if (reduced()) return;
    node.classList.remove('is-entering', 'is-restoring'); void node.offsetWidth; node.classList.add(className);
  }
  function focusAssistant() { (askHost.querySelector('input, textarea, button') || input).focus({ preventScroll: true }); }
  let viewVersion = 0;
  async function open() {
    if (view === 'open') { dockRegistration?.setVisible(true); panel.hidden = false; refreshStatus(); paintScope(); focusAssistant(); return; }
    const version = ++viewVersion;
    const from = view; view = 'open'; writeStore({ view });
    if (from === 'minimized') await animateOut(pill, 'is-leaving');
    if (version !== viewVersion) return;
    place(); show(panel, from === 'minimized' ? 'is-restoring' : 'is-entering');
    launch?.classList.add('is-active');
    refreshStatus(); paintEmpty(); paintScope(); focusAssistant();
  }
  async function minimize({ focus = true } = {}) {
    if (view !== 'open') return;
    const version = ++viewVersion;
    view = 'minimized'; writeStore({ view });
    launch?.classList.remove('is-active');
    closeSessions(); modelPicker.close(); closeScopePop(); closeMentions();
    await animateOut(panel, 'is-minimizing');
    if (version !== viewVersion) return;
    dockRegistration?.setVisible(false);
    paintPill();
    show(pill, 'is-entering');
    if (focus) pill.focus();
  }
  async function close() {
    if (busy) return minimize();
    const version = ++viewVersion;
    view = 'closed'; writeStore({ view });
    launch?.classList.remove('is-active');
    closeSessions(); modelPicker.close(); closeScopePop(); closeMentions();
    await Promise.all([animateOut(panel, 'is-closing'), animateOut(pill, 'is-leaving')]);
    dockRegistration?.setVisible(false);
    if (version === viewVersion) launch?.focus();
  }
  const toggle = () => (view === 'open' ? close() : open());

  const outside = event => {
    if (!scopePop.hidden && !scopePop.contains(event.target) && !event.target.closest?.('.aia-scope-open')) closeScopePop();
    if (!sessionsPop.hidden && !sessionsPop.contains(event.target) && event.target !== sessionsButton && !sessionsButton.contains(event.target)) closeSessions();
  };
  addEventListener('pointerdown', outside, true); remove.push(() => removeEventListener('pointerdown', outside, true));
  async function refreshStatus() {
    try { await modelPicker.refresh(); }
    catch (error) { if (view === 'open') subtitle.textContent = strip(error.message); }
  }
  const connected = () => !!status?.providers.find(item => item.id === choice.provider)?.loggedIn;

  function setMode(next, { sync = true } = {}) {
    mode = next; writeStore({ mode });
    const index = MODES.findIndex(([id]) => id === mode);
    modeThumb.style.transform = `translateX(${index * 100}%)`;
    for (const [id, button] of modeButtons) { button.classList.toggle('is-on', id === mode); button.setAttribute('aria-checked', String(id === mode)); }
    panel.dataset.mode = mode;
    if (busy && sync) api.invoke('ai:agent-mode', { mode }).catch(error => toast(strip(error.message), 'error'));
  }
  setMode(mode);

  // ---- conversation --------------------------------------------------------------------------------------
  function paintEmpty() {
    if (log.querySelector('.aia-turn, .aia-user')) return;
    const state = status && !connected() ? 'disconnected' : 'ready';
    if (log.querySelector('.aia-empty')?.dataset.state === state) return;
    const empty = el('div', 'aia-empty'); empty.dataset.state = state;
    const hero = orb(); hero.classList.add('aia-orb-hero');
    empty.append(hero, el('h3', '', '무엇을 도와드릴까요?'),
      el('p', '', '수업과 문제를 만들고, 테스트와 기준 코드를 채웁니다. @로 대상을 지정하고, 애매하면 AI가 먼저 묻습니다.'));
    if (status && !connected()) {
      const connect = el('button', 'aia-connect', 'AI 계정 연결하기'); connect.type = 'button';
      connect.addEventListener('click', showSettings);
      empty.append(el('p', 'aia-warning', '이 AI 서비스에 아직 연결하지 않았습니다.'), connect);
    } else {
      const chips = el('div', 'aia-suggestions');
      SUGGESTIONS.forEach(([text, icon], index) => {
        const chip = el('button', 'aia-suggestion'); chip.type = 'button'; chip.style.setProperty('--i', index);
        chip.append(svgIcon(icon), el('span', '', text));
        chip.addEventListener('click', () => { input.value = text; paintInput(); paintScope(); closeMentions(); input.focus(); });
        chips.append(chip);
      });
      empty.append(chips);
    }
    log.replaceChildren(empty);
  }
  const scroll = createAiScrollFollower(log, follow => { jump.hidden = follow; });
  let contextBase = { used: 0, budget: BUDGET };
  jump.addEventListener('click', () => scroll(true));
  function paintContext(info) {
    inputHint.paint();
    if (info && Number.isFinite(info.used) && Number.isFinite(info.budget) && info.budget > 0) contextBase = { used: Math.max(0, info.used), budget: info.budget };
    const ratio = Math.max(0, Math.min(1, (contextBase.used + estimateTokens(input.value)) / contextBase.budget));
    const percent = ratio * 100;
    const label = percent <= 0 ? '0%' : percent < 10 ? `${Math.max(0.1, Math.round(percent * 10) / 10)}%` : `${Math.round(percent)}%`;
    contextFill.style.width = `${Math.max(percent > 0 ? 1.5 : 0, Math.round(percent * 10) / 10)}%`;
    contextLabel.textContent = label;
    contextMeter.setAttribute('aria-valuenow', String(Math.round(percent)));
    contextMeter.classList.toggle('is-high', ratio >= COMPRESS_AT);
  }
  function userMessage(text, { followEnd = true } = {}) {
    log.querySelector('.aia-empty')?.remove();
    const node = el('div', 'aia-user');
    node.append(el('div', 'aia-bubble', text));
    log.append(node);
    if (followEnd) scroll();
  }
  function assistantMessage(message) {
    const node = el('div', 'aia-turn'), body = el('div', 'aia-turn-body');
    const skills = createAiSkillView();
    for (const entry of message.entries || []) {
      if (entry.type === 'step') {
        const card = el('div', `aia-step kind-${entry.kind}`);
        paintStepCard(card, entry);
        appendStepCard(body, card, entry.kind);
        registerCheck(entry);
      } else if (entry.type === 'qa') body.append(questionSummary(entry.questions, entry.answers));
      else if (entry.type === 'guidance') body.append(guidanceCard(entry));
      else if (entry.type === 'skill' && skills.add(entry) && !skills.element.parentElement) body.append(skills.element);
    }
    const answer = el('div', message.failed ? 'aia-error' : 'aia-answer');
    if (message.failed) body.append(createAiFailure(message.content));
    else { renderClioMarkdown(answer, message.content); body.append(answer); }
    showOutcome(body, message.outcome, message.checkpoint);
    node.append(orb(), body); log.append(node);
  }
  const historyPopup = createAiHistoryPopup({
    element: sessionsPop, trigger: sessionsButton, legacyLabel: true,
    load: () => api.invoke('ai:agent-sessions', { workspaceId }),
    isCurrent: () => view === 'open' && !!workspaceId && getContext()?.workspace.id === workspaceId && !busy && !switchingChat && !checking && !restoring,
    onPick: openSession, onError: error => toast(strip(error.message), 'error')
  });
  function closeSessions(options) { historyPopup.close(options); }
  async function toggleSessions() {
    modelPicker.close(); closeScopePop(); closeMentions();
    await historyPopup.toggle();
  }
  async function openSession(id) {
    if (busy || switchingChat) return;
    switchingChat = true; paintControls();
    try {
      const currentWorkspace = workspaceId;
      const data = await api.invoke('ai:agent-open', { id, workspaceId: currentWorkspace });
      if (workspaceId !== currentWorkspace || getContext()?.workspace.id !== currentWorkspace) return;
      clearConversation();
      legacyOpen = !data.workspaceId;
      selectPane('chat');
      if (!data.messages?.length) paintEmpty();
      else for (const message of data.messages) {
        if (message.role === 'user') userMessage(message.content, { followEnd: false });
        else assistantMessage(message);
      }
      paintContext(data.context);
      scroll(true);
    } finally {
      switchingChat = false; paintControls(); if (view === 'open') input.focus({ preventScroll: true });
    }
  }
  api.invoke('ai:agent-usage').then(info => paintContext(info)).catch(() => {});

  const PROGRESS = {
    create_problem: '문제 생성',
    update_problem: '문제 수정',
    delete_problem: '문제 삭제',
    create_lesson: '수업 생성',
    update_lesson: '수업 수정',
    delete_lesson: '수업 삭제',
    move_problem: '문제 이동',
    update_workspace: '워크스페이스 수정',
    read_workspace: '워크스페이스 읽기',
    read_lesson: '수업 읽기',
    read_problem: '문제 읽기'
  };
  function progressText(op, status) {
    const action = PROGRESS[op] || '작업';
    if (status === 'failed') return `${action} 실패`;
    if (status === 'rejected') return `${action} 거부됨`;
    if (status === 'pending') return `${action} 승인 대기`;
    if (status === 'done') return `${action} 완료`;
    if (status === 'interrupted') return `${action} 중단`;
    if (status === 'proposed') return `${action} 초안`;
    if (status === 'skipped') return '적용 제외';
    return op?.startsWith('read_') ? action.replace(/읽기$/, '읽는 중…') : `${action} 중…`;
  }
  const waitingForModel = 'AI 응답을 기다리는 중…';

  function appendStepCard(body, card, kind, before = null) {
    if (kind !== 'read') { body.insertBefore(card, before); return; }
    let group = before ? before.previousElementSibling : body.lastElementChild;
    if (!group?.classList.contains('aia-read-group')) {
      group = el('details', 'aia-read-group');
      group.append(el('summary'), el('div', 'aia-read-cards'));
      body.insertBefore(group, before);
    }
    group.lastElementChild.append(card);
    group.firstElementChild.textContent = `읽기 ${group.lastElementChild.childElementCount}건`;
  }

  function diffView(diff) {
    const details = el('details', 'aia-diff');
    details.append(el('summary', '', `변경 전후 보기 · ${diff.length}개 항목`));
    for (const field of diff) {
      const item = el('div', 'aia-diff-field');
      item.append(el('strong', '', field.label));
      const pair = el('div', 'aia-diff-pair');
      for (const [side, title] of [['before', '변경 전'], ['after', '변경 후']]) {
        const block = el('div', `aia-diff-${side}`);
        block.append(el('span', '', title), el('pre', '', field[side] ?? '없음'));
        pair.append(block);
      }
      item.append(pair); details.append(item);
    }
    return details;
  }

  function registerCheck(event) {
    const target = event.target;
    if (!checkTarget || event.status !== 'done' || target?.kind !== 'problem') return;
    inspectionItems.set(target.id, { target, label: event.label });
    if (panel.dataset.pane === 'checks') paintChecks();
  }

  const checkViews = new Map();
  let checkEmpty;
  function paintChecks() {
    for (const [id, view] of checkViews) {
      if (!inspectionItems.has(id)) { view.row.remove(); checkViews.delete(id); }
    }
    if (!inspectionItems.size) {
      if (!checkEmpty) {
        checkEmpty = el('p', 'aia-empty-checks', '이 대화에서 생성하거나 수정한 문제의 채점 결과를 확인할 수 있습니다.');
        checks.append(checkEmpty);
      }
      return;
    }
    checkEmpty?.remove(); checkEmpty = null;
    for (const [id, item] of inspectionItems) {
      let view = checkViews.get(id);
      if (!view) {
        const row = el('section', 'aia-check-card');
        const head = el('div', 'aia-check-head'), title = el('strong');
        const run = action('채점 실행', async () => {
          if (busy || checking || restoring) return;
          const current = inspectionItems.get(id);
          if (!current) return;
          checking = true; current.running = true; paintControls();
          try { current.result = await checkTarget(current.target); }
          catch (error) { current.result = { summary: strip(error.message) }; }
          finally { checking = false; current.running = false; paintControls(); }
        }, 'aia-card-button');
        head.append(title, run); row.append(head); checks.append(row);
        view = { row, title, run, result: undefined, extras: [] }; checkViews.set(id, view);
      }
      if (view.title.textContent !== item.label) view.title.textContent = item.label;
      const label = item.running ? '채점 중…' : '채점 실행';
      if (view.run.textContent !== label) view.run.textContent = label;
      view.run.disabled = busy || checking || restoring;
      if (view.result === item.result) continue;
      const wasOpen = view.row.querySelector('.aia-step-details')?.open;
      for (const node of view.extras) node.remove();
      view.extras = []; view.result = item.result;
      if (item.result) {
        view.extras.push(el('div', 'aia-check-result', item.result.summary));
        if (item.result.detail) {
          const detail = el('details', 'aia-step-details'); detail.open = !!wasOpen;
          detail.append(el('summary', '', '채점 결과 보기'), el('pre', '', item.result.detail)); view.extras.push(detail);
        }
        if (item.result.testId && revealTarget) view.extras.push(action('실패한 테스트 열기', async () => {
          if (await revealTarget({ ...item.target, testId: item.result.testId }) && !panel.classList.contains('is-docked')) await minimize({ focus: false });
        }, 'aia-card-button'));
        view.row.append(...view.extras);
      }
    }
  }

  function showOutcome(body, outcome, checkpoint) {
    if (outcome) {
      const counts = [['applied', '적용'], ['failed', '실패'], ['rejected', '거부'], ['skipped', '제외'], ['read', '읽기']]
        .filter(([key]) => outcome[key] > 0).map(([key, label]) => `${label} ${outcome[key]}건`);
      if (outcome.applied > 0) counts.push(outcome.saved === true ? '저장 완료' : outcome.saved === false ? '저장 실패' : '저장 상태 미확인');
      if (counts.length) body.append(el('div', 'aia-outcome', counts.join(' · ')));
    }
    if (checkpoint && restoreWorkspace) {
      const originalWorkspace = workspaceId;
      const button = action('작업 전 저장본 복원', async () => {
        if (busy || checking || restoring || switchingChat) return;
        if (legacyOpen || !originalWorkspace || getContext()?.workspace.id !== originalWorkspace) {
          toast('원래 워크스페이스에서 저장 이력을 확인해 주세요.', 'info'); return;
        }
        restoring = true; paintControls();
        try {
          if (await restoreWorkspace(originalWorkspace, checkpoint)) toast('워크스페이스 저장본을 복원했습니다.', 'success');
        } finally { restoring = false; paintControls(); }
      }, 'aia-card-button aia-restore');
      button.title = '이후 AI 작업과 직접 편집도 되돌아갑니다. 현재 상태는 저장 이력에 보관됩니다.';
      button.disabled = busy || checking || restoring || switchingChat || legacyOpen;
      body.append(button);
    }
  }

  function paintStepCard(card, event) {
    const { kind, op, label, status, caption, items, target, error, diff, checkpoint, checkpointBatch, checkpointWorkspaceId } = event;
    paintStableStep(card, event, {
      icon: () => {
        const icon = el('span', 'aia-step-icon');
        icon.append(svgIcon(kind === 'read' ? 'search' : kind === 'delete' ? 'trash' : 'sparkle'));
        return icon;
      },
      statusText: progressText(op, status),
      tools: wasOpen => {
        const tools = el('div', 'aia-step-tools');
    if (caption) { const description = el('span', 'aia-step-caption', caption); description.title = caption; tools.append(description); }
    if (revealTarget && status === 'done' && target?.id) {
      tools.append(action(target.kind === 'lesson' ? '수업 열기' : '문제 열기', async () => {
        if (await revealTarget(target)) { if (!panel.classList.contains('is-docked')) await minimize({ focus: false }); }
        else toast('이 항목을 찾을 수 없습니다. 원래 워크스페이스와 항목을 확인해 주세요.', 'info');
      }, 'aia-card-button'));
    }
    if (restoreWorkspace && kind !== 'read' && status === 'done' && Number.isSafeInteger(checkpoint) && checkpoint > 0 && checkpointWorkspaceId) {
      const button = action(checkpointBatch ? '계획 적용 전으로 복원' : '이 작업 직전으로 복원', async () => {
        if (busy || checking || restoring || switchingChat) { toast('현재 작업을 마치거나 중지한 뒤 복원해 주세요.', 'info'); return; }
        if (getContext()?.workspace.id !== checkpointWorkspaceId) { toast('원래 워크스페이스를 먼저 열어 주세요.', 'info'); return; }
        restoring = true; paintControls();
        try {
          if (await restoreWorkspace(checkpointWorkspaceId, checkpoint, label)) toast(`저장본 ${checkpoint}로 복원했습니다.`, 'success');
        } finally { restoring = false; paintControls(); }
      }, 'aia-card-button aia-step-restore');
      button.title = `저장본 ${checkpoint} · 이후 변경도 함께 되돌아갑니다`;
      button.disabled = busy || checking || restoring || switchingChat;
      tools.append(button);
    }
    if (items?.length || error) {
      const details = el('details', 'aia-step-details');
      details.open = !!wasOpen || status === 'failed';
      details.append(el('summary', '', error ? '오류 보기' : '세부 정보'));
      if (error) details.append(el('p', 'aia-action-error', `${op || '작업'}: ${strip(String(error)).slice(0, 400)}`));
      if (items?.length) {
        const list = el('ul', 'aia-step-items');
        list.append(...items.map(line => el('li', '', line)));
        details.append(list);
      }
      tools.append(details);
    }
        return tools.childElementCount ? tools : null;
      },
      diff: diffView
    });
  }

  function questionSummary(questions, answers = []) {
    const summary = el('details', 'aia-qa');
    const status = answers.length ? '답변 완료' : '답변 없음';
    summary.append(el('summary', 'aia-qa-title', `질문 ${questions.length}개 · ${status}`));
    const list = el('ul');
    for (const question of questions) {
      const answer = answers.find(item => item.id === question.id);
      const row = el('li');
      row.append(el('span', 'aia-qa-q', question.prompt));
      if (question.options?.length) row.append(el('span', 'aia-qa-q', `선택지 · ${question.options.join(' · ')}`));
      row.append(el('span', 'aia-qa-a', answer?.text || '(무응답)'));
      list.append(row);
    }
    summary.append(list);
    return summary;
  }

  function guidanceCard(entry, node = el('details', 'aia-guidance')) {
    const status = { queued: '다음 단계에 반영 대기', applied: '반영됨', interrupted: '반영되지 않음' }[entry.status];
    const head = el('summary');
    const preview = el('strong', 'aia-guidance-text', entry.text); preview.title = entry.text;
    head.append(preview, el('span', 'aia-guidance-status', status));
    node.dataset.status = entry.status;
    node.replaceChildren(head, el('p', '', entry.text));
    return node;
  }

  /** One AI answer: a thinking line, interim notes, step cards, the final reply and an undo button. */
  function createTurn(before, workspaceGeneration) {
    const node = el('div', 'aia-turn'), avatar = orb(), body = el('div', 'aia-turn-body');
    const thinking = createAiActivity(waitingForModel);
    body.append(thinking); node.append(avatar, body); log.append(node); scroll();
    const skills = createAiSkillView();
    const cards = new Map(), guidanceCards = new Map(); let applied = 0, expected = before, live = null, compressedNoted = false;
    let lastResult = '', openQuestion = null, checkpoint;
    const draft = createAiDraft(text => { paintStableMarkdown(live, text, renderClioMarkdown); scroll(); });
    function discardDraft() {
      draft.reset();
      live?.remove();
      live = null;
    }
    function settleLive() {
      if (!live) return;
      draft.flush();
      live.classList.remove('is-streaming');
      if (draft.text.length > 160 || draft.text.includes('\n')) {
        const details = el('details', 'aia-note');
        details.append(el('summary', '', '중간 안내 보기'));
        live.replaceWith(details);
        details.append(live);
      } else live.classList.add('aia-note');
      live = null;
      draft.reset();
    }
    const matchesWorkspace = () => {
      const context = getContext();
      return context?.generation === workspaceGeneration && JSON.stringify(context?.workspace) === JSON.stringify(expected);
    };
    function showUndo() {
      if (!applied) return;
      const footer = el('div', 'aia-turn-footer');
      const count = el('span', '', `변경 ${applied}개 적용`);
      footer.append(count);
      const undo = el('button', 'aia-undo'); undo.type = 'button'; undo.append(svgIcon('history'), el('span', '', '이번 변경 되돌리기'));
      undo.addEventListener('click', () => {
        if (busy || checking || restoring || switchingChat) { toast('현재 작업을 마치거나 중지한 뒤 되돌려 주세요.', 'info'); return; }
        if (!matchesWorkspace() || !applyWorkspace(before)) { toast('워크스페이스가 바뀌었습니다. 저장 이력에서 되돌릴 수 있습니다.', 'error'); return; }
        count.textContent = `변경 ${applied}개 되돌림`;
        undo.dataset.restored = 'true'; undo.disabled = true; undo.lastChild.textContent = '되돌리기 완료';
      });
      undo.classList.add('aia-turn-undo');
      undo.title = '이번 AI 변경 이후 워크스페이스가 수정되지 않았을 때만 되돌립니다.';
      footer.append(undo); body.append(footer);
    }
    return {
      async apply(change) {
        const document = change.workspace;
        if (stopping || !matchesWorkspace()) return { applied: false };
        const stepCheckpoint = saveWorkspace ? await saveWorkspace(document.id, 'ai-checkpoint') : undefined;
        checkpoint ??= stepCheckpoint;
        if (stopping || !matchesWorkspace() || !applyWorkspace(document)) return { applied: false };
        expected = getContext()?.workspace;
        applied += change.count || 1;
        if (!saveWorkspace) return { applied: true };
        thinking.firstChild.textContent = '워크스페이스 저장 중…';
        try { await saveWorkspace(document.id, 'ai-change'); return { applied: true, checkpoint: stepCheckpoint, saved: true }; }
        catch (error) { toast(strip(error.message), 'error'); return { applied: true, checkpoint: stepCheckpoint, saved: false }; }
      },
      thinking() {
        settleLive();
        openQuestion = null;
        clearAsk();
        thinking.firstChild.textContent = lastResult ? `${lastResult} · AI 응답 대기 중…` : waitingForModel;
        if (body.lastChild !== thinking) body.append(thinking);
        scroll();
      },
      modelWait(text) { thinking.firstChild.textContent = text; scroll(); },
      localModelLoading(loading) {
        thinking.firstChild.textContent = loading ? '로컬 AI 모델을 불러오는 중…' : '답변을 작성하고 있습니다…';
      },
      preparing(activity) {
        if (activity === 'question') thinking.firstChild.textContent = '질문 작성 중…';
        else if (activity.startsWith('create_')) thinking.firstChild.textContent = progressText(activity, 'working');
        else if (PROGRESS[activity]) thinking.firstChild.textContent = `${PROGRESS[activity]} 준비 중…`;
        scroll();
      },
      guidance(event) {
        let card = guidanceCards.get(event.id);
        if (!card) {
          card = guidanceCard(event);
          guidanceCards.set(event.id, card);
          body.insertBefore(card, thinking);
        } else guidanceCard(event, card);
        if (event.status === 'applied') {
          discardDraft();
          lastResult = '추가 지시 확인';
          thinking.firstChild.textContent = '추가 지시를 반영하는 중…';
        }
        scroll();
      },
      draft(text) {
        if (!live) {
          live = el('div', 'aia-answer is-streaming');
          body.insertBefore(live, thinking);
        }
        draft.update(text);
      },
      compressedNote() {
        if (compressedNoted) return;
        compressedNoted = true;
        const note = el('div', 'aia-note', '이전 대화가 길어 모델에는 요약만 넘기도록 압축했습니다. 이 채팅의 내용은 그대로입니다.');
        body.insertBefore(note, thinking);
        scroll();
      },
      note(text) { const note = el('div', 'aia-note'); renderClioMarkdown(note, text); body.insertBefore(note, thinking); scroll(); },
      skill(event) { if (skills.add(event) && !skills.element.parentElement) body.insertBefore(skills.element, thinking); scroll(); },
      step(event) {
        let card = cards.get(event.id);
        if (!card) {
          card = el('div', `aia-step kind-${event.kind}`);
          cards.set(event.id, card); appendStepCard(body, card, event.kind, thinking);
        }
        paintStepCard(card, event);
        registerCheck(event);
        const phrase = progressText(event.op, event.status);
        if (['done', 'failed', 'rejected'].includes(event.status)) lastResult = phrase;
        if (thinking.isConnected) thinking.firstChild.textContent = phrase;
        if (event.status === 'pending') {
          const cardPrompt = el('div', 'aia-ask');
          cardPrompt.dataset.stepId = event.id;
          const actions = el('div', 'aia-approve');
          const errorNote = el('p', 'aia-action-error'); errorNote.setAttribute('role', 'alert'); errorNote.hidden = true;
          const yes = el('button', 'aia-allow', '이번 변경 허용'), no = el('button', 'aia-deny', '거부');
          const always = el('button', 'aia-always', event.kind === 'delete' ? '허용하고 항상 모드로' : '허용하고 자동 모드로');
          let submitting = false;
          const answer = async (allow, nextMode) => {
            if (submitting || stopping || !cardPrompt.isConnected) return;
            submitting = true;
            for (const button of actions.children) button.disabled = true;
            errorNote.hidden = true;
            try {
              if (!(await api.invoke('ai:agent-approve', { id: event.id, allow, mode: nextMode }))) throw new Error('현재 승인 대기를 확인할 수 없습니다.');
              if (nextMode) setMode(nextMode, { sync: false });
              if (cardPrompt.isConnected) clearAsk();
            } catch (error) {
              if (!cardPrompt.isConnected) return;
              submitting = false;
              for (const button of actions.children) button.disabled = false;
              errorNote.textContent = `${strip(error.message)} 다시 시도하거나 작업을 중지해 주세요.`;
              errorNote.hidden = false;
            }
          };
          for (const b of [yes, no, always]) b.type = 'button';
          yes.addEventListener('click', () => answer(true));
          no.addEventListener('click', () => answer(false));
          always.addEventListener('click', () => answer(true, event.kind === 'delete' ? 'always' : 'auto'));
          actions.append(no, yes, always);
          cardPrompt.append(el('p', 'aia-ask-title', phrase), el('div', '', event.label));
          if (event.caption) cardPrompt.append(el('div', 'aia-step-caption', event.caption));
          const details = card.querySelector('.aia-step-details');
          if (details) cardPrompt.append(details.cloneNode(true));
          if (event.diff?.length) { const preview = diffView(event.diff); preview.open = true; cardPrompt.append(preview); }
          if (event.kind === 'delete') cardPrompt.append(el('p', 'aia-review-warning', '삭제할 항목과 변경 전후를 확인하세요. 항상 모드는 이후 삭제에도 승인 없이 적용합니다.'));
          else cardPrompt.append(el('p', 'aia-review-hint', '자동 모드로 바꾸면 이후 추가·수정은 승인 없이 적용됩니다.'));
          cardPrompt.append(actions, errorNote);
          showAsk(cardPrompt, '승인이 필요합니다');
        } else if (askHost.firstElementChild?.dataset.stepId === event.id) {
          clearAsk();
        }
        scroll();
      },
      review(event) {
        thinking.firstChild.textContent = '변경 검토를 기다리는 중…';
        const form = el('form', 'aia-ask');
        form.append(el('p', 'aia-ask-title', `계획 검토 · 변경 ${event.entries.length}건`),
          el('p', 'aia-review-hint', '적용할 항목만 선택하세요. 선택하지 않은 변경은 적용하지 않습니다.'));
        const selection = createAiReviewSelection(event.entries.map(entry => entry.id));
        const toolbar = el('div', 'aia-review-toolbar');
        const selectedCount = el('span', 'aia-review-count');
        selectedCount.setAttribute('role', 'status');
        const all = action('전체 선택', () => changeAll(true), 'aia-card-button');
        const none = action('전체 해제', () => changeAll(false), 'aia-card-button');
        toolbar.append(selectedCount, all, none); form.append(toolbar);
        const choices = [];
        const rows = el('div', 'aia-review-list');
        for (const entry of event.entries) {
          const group = el('div', 'aia-review-row');
          const label = el('label', 'aia-ask-option');
          const choice = el('input'); choice.type = 'checkbox'; choice.checked = true;
          label.append(choice, el('span', '', `${PROGRESS[entry.op] || '변경'} · ${entry.label}`)); group.append(label);
          if (entry.diff?.length) group.append(diffView(entry.diff));
          if (entry.op?.startsWith('delete_')) group.append(el('p', 'aia-review-warning', '삭제 작업'));
          rows.append(group); choices.push({ id: entry.id, choice });
          choice.addEventListener('change', () => { selection.set(entry.id, choice.checked); update(); });
        }
        const controls = el('div', 'aia-approve');
        const errorNote = el('p', 'aia-action-error'); errorNote.setAttribute('role', 'alert'); errorNote.hidden = true;
        const apply = el('button', 'aia-allow', '선택한 변경 적용'); apply.type = 'submit';
        const discard = action('적용 없이 끝내기', () => sendDecision(true), 'aia-deny');
        function changeAll(checked) {
          if (selection.submitting || stopping) return;
          selection.setAll(checked);
          for (const item of choices) item.choice.checked = checked;
          update();
        }
        function update() {
          const locked = selection.submitting;
          selectedCount.textContent = `${selection.count}/${selection.total}건 선택`;
          apply.textContent = selection.submitting ? '처리 중…' : `선택한 ${selection.count}건 적용`;
          apply.disabled = locked || !selection.count;
          discard.disabled = locked;
          all.disabled = locked || selection.count === selection.total;
          none.disabled = locked || !selection.count;
          for (const item of choices) item.choice.disabled = locked;
        }
        async function sendDecision(discardAll = false) {
          if (stopping || !form.isConnected) return;
          const selected = selection.begin(discardAll);
          if (selected === null) return;
          update();
          errorNote.hidden = true;
          try {
            if (!await api.invoke('ai:agent-review', { id: event.id, selected })) throw new Error('검토 대기 상태를 찾을 수 없습니다.');
            if (form.isConnected) clearAsk();
          } catch (error) {
            if (!form.isConnected) return;
            errorNote.textContent = strip(error.message); errorNote.hidden = false;
            selection.unlock(); update();
          }
        }
        controls.append(discard, apply); form.append(rows, controls, errorNote);
        form.addEventListener('submit', event2 => {
          event2.preventDefault();
          if (!apply.disabled) sendDecision();
        });
        update();
        showAsk(form, '계획 검토가 필요합니다');
      },
      ask(event) {
        thinking.firstChild.textContent = '교사 답변을 기다리는 중…';
        lastResult = '교사 답변 확인';
        openQuestion = event.questions;
        clearAsk();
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
        const errorNote = el('p', 'aia-action-error'); errorNote.setAttribute('role', 'alert'); errorNote.hidden = true;
        form.append(submit, errorNote);
        form.addEventListener('submit', async event2 => {
          event2.preventDefault();
          if (submit.disabled) return;
          const answers = [];
          for (const field of fields) {
            if (field.question.kind === 'choice') {
              const picked = [...field.block.querySelectorAll('input:checked')].map(node => node.value);
              field.block.classList.toggle('is-missing', !picked.length);
              if (!picked.length) {
                errorNote.textContent = '답변을 선택해 주세요.'; errorNote.hidden = false;
                field.block.querySelector('input')?.focus();
                return;
              }
              answers.push({ id: field.question.id, text: picked.join(', ') });
            } else answers.push({ id: field.question.id, text: field.block.querySelector('textarea').value.trim() });
          }
          const summary = questionSummary(event.questions, answers);
          submit.disabled = true; submit.textContent = '보내는 중…'; errorNote.hidden = true;
          body.insertBefore(summary, thinking);
          try {
            if (!(await api.invoke('ai:agent-answer', { id: event.id, answers }))) throw new Error('현재 질문 대기를 확인할 수 없습니다.');
            if (openQuestion === event.questions) openQuestion = null;
            if (form.isConnected) clearAsk();
            scroll();
          } catch (error) {
            summary.remove();
            if (!form.isConnected) return;
            submit.disabled = false; submit.textContent = '답변 보내기';
            errorNote.textContent = `${strip(error.message)} 다시 시도하거나 작업을 중지해 주세요.`;
            errorNote.hidden = false;
          }
        });
        showAsk(form, '질문이 있습니다');
      },
      finish({ reply, model: used, context, outcome }) {
        thinking.remove();
        if (context) paintContext(context);
        if (!live) { live = el('div', 'aia-answer'); body.append(live); }
        draft.flush(reply);
        live.classList.remove('is-streaming');
        showOutcome(body, outcome);
        showUndo();
        if (used) body.append(el('span', 'aia-meta', used));
        clearAsk();
        announcement.say(outcome?.failed ? '클리오 AI 응답 완료. 실패한 작업을 확인하세요.' : '클리오 AI 응답이 완료되었습니다.');
        scroll();
      },
      fail(message, text) {
        discardDraft();
        if (openQuestion?.length) body.insertBefore(questionSummary(openQuestion), thinking);
        clearAsk(); thinking.remove();
        for (const card of guidanceCards.values()) {
          if (card.dataset.status === 'queued') guidanceCard({ text: card.lastElementChild.textContent, status: 'interrupted' }, card);
        }
        for (const card of cards.values()) {
          if (!['working', 'pending', 'proposed'].includes(card.dataset.status)) continue;
          card.dataset.status = 'interrupted';
          card.children[2].textContent = card.children[2].textContent.replace(/(?:승인 대기|초안|중…)$/, '중단');
        }
        const notice = createAiFailure(message);
        if (!applied) {
          const restore = el('button', 'aia-undo', '요청 다시 편집'); restore.type = 'button';
          restore.addEventListener('click', () => {
            if (input.value.trim() && input.value !== text) { toast('작성 중인 요청을 먼저 보내거나 지워 주세요.', 'info'); input.focus(); return; }
            input.value = text; paintInput(); paintScope(); paintContext(); input.focus();
          });
          notice.append(restore);
        }
        body.append(notice); showUndo(); scroll();
      }
    };
  }

  const unsubscribe = api.onAiAgentEvent?.(async event => {
    if (!turn) return;
    if (event.type === 'thinking') { steeringOpen = event.steeringOpen !== false; turn.thinking(); }
    else if (event.type === 'local-model-loading') turn.localModelLoading(event.loading);
    else if (event.type === 'model-wait') turn.modelWait(event.text);
    else if (event.type === 'preparing') turn.preparing(event.activity);
    else if (event.type === 'guidance') turn.guidance(event);
    else if (event.type === 'context') { paintContext(event); if (event.compressed) turn.compressedNote(); }
    else if (event.type === 'request-context') { contextMeter.title = `이번 작업 누적 추정 ${event.total.toLocaleString()} 입력 토큰 · ${event.requests}회 (생성 ${event.answerTokens.toLocaleString()}, 검토 ${event.reviewTokens.toLocaleString()}, 최대 요청 ${event.peak.toLocaleString()})`; }
    else if (event.type === 'skill') turn.skill(event);
    else if (event.type === 'draft') turn.draft(event.text);
    else if (event.type === 'message') turn.note(event.text);
    else if (event.type === 'step') turn.step(event);
    else if (event.type === 'ask') turn.ask(event);
    else if (event.type === 'review') turn.review(event);
    else if (event.type === 'workspace') {
      let result = { applied: false };
      try { result = await turn.apply(event); }
      catch (error) { toast(strip(error.message), 'error'); }
      api.invoke('ai:agent-applied', { id: event.id, ...result }).catch(error => toast(strip(error.message), 'error'));
    }
  });
  if (unsubscribe) remove.push(unsubscribe);
  let sendAppearance;
  function paintControls() {
    panel.classList.toggle('is-busy', busy); pill.classList.toggle('is-busy', busy);
    document.body.classList.toggle('aia-working', busy);
    sendButton.classList.toggle('is-stop', busy);
    const label = stopping ? '중지 중…' : busy ? '중지' : '보내기';
    if (sendAppearance !== label) {
      sendAppearance = label;
      sendButton.replaceChildren(svgIcon(busy ? 'stop' : 'up'));
      if (busy) sendButton.append(el('span', '', label));
    }
    sendButton.setAttribute('aria-label', label);
    sendButton.disabled = stopping || switchingChat || checking || restoring || (!busy && modelPicker.saving);
    sessionsButton.disabled = newChatButton.disabled = busy || switchingChat || checking || restoring;
    modelPicker.setDisabled(busy || switchingChat || checking || restoring);
    input.disabled = switchingChat || checking || restoring;
    mentionButton.disabled = input.disabled;
    planButton.disabled = busy || switchingChat || checking || restoring;
    for (const button of panel.querySelectorAll('.aia-step-restore, .aia-restore, .aia-turn-undo')) {
      if (button.dataset.restored === 'true') continue;
      button.disabled = busy || checking || restoring || switchingChat || (button.classList.contains('aia-restore') && legacyOpen);
    }
    if (busy || switchingChat || checking || restoring) { modelPicker.close(); closeSessions(); closeMentions(); }
    paintPill();
    paintQueue();
    if (panel.dataset.pane === 'checks') paintChecks();
  }
  function paintQueue() {
    queueButton.hidden = !busy;
    queueButton.disabled = stopping || steeringSending || !input.value.trim() || !!queued;
    steerButton.hidden = !busy;
    steerButton.disabled = !steeringOpen || !askHost.hidden || stopping || steeringSending || !input.value.trim();
    queueRow.hidden = !queued;
    if (!queued) { queueRow.replaceChildren(); return; }
    const sameWorkspace = queued.workspaceId === workspaceId && getContext()?.workspace.id === workspaceId;
    const label = el('span', '', sameWorkspace ? `예약 · ${queued.text}` : '다른 워크스페이스에 예약된 요청');
    if (sameWorkspace) label.title = queued.text;
    const buttons = [];
    if (!busy && sameWorkspace) {
      const send = action('보내기', () => sendQueued(), 'aia-card-button');
      send.disabled = switchingChat || checking || restoring || modelPicker.saving;
      buttons.push(send);
    }
    buttons.push(action('취소', () => {
      if (!queued) return;
      const currentWorkspace = getContext()?.workspace.id;
      if (queued.workspaceId === workspaceId && currentWorkspace === workspaceId && !input.value.trim()) {
        input.value = queued.text; paintInput(); paintScope(); paintContext();
      }
      queued = null; paintQueue();
    }, 'aia-card-button'));
    queueRow.replaceChildren(label, ...buttons);
  }
  function requestOptions(context, text) {
    return { text, workspaceId: context.workspace.id, activeProblemId: context.activeProblemId,
      sections: enabledSections(), mentions: parseMentions(context.workspace, text).map(({ kind, id }) => ({ kind, id })),
      restrictEdits, plan, mode, provider: choice.provider, model: choice.model, effort: choice.effort };
  }
  function queueRequest() {
    const text = input.value.trim(), context = getContext();
    if (!busy || queued || steeringSending || !text || !context || context.workspace.id !== workspaceId) return;
    queued = requestOptions(context, text);
    input.value = ''; restrictEdits = true; paintInput(); closeMentions(); paintScope(); paintContext(); paintQueue();
  }
  async function steerRequest() {
    const text = input.value.trim();
    if (!busy || steerButton.disabled || !text || getContext()?.workspace.id !== workspaceId) return;
    const current = turn;
    steeringSending = true; paintQueue();
    try {
      await api.invoke('ai:agent-steer', { workspaceId, text });
      if (turn === current && input.value.trim() === text) {
        input.value = ''; restrictEdits = true; paintInput(); closeMentions(); paintScope(); paintContext();
      }
      if (view === 'open' && askHost.hidden) input.focus({ preventScroll: true });
    } catch (error) { toast(strip(error.message), 'info'); }
    finally { steeringSending = false; paintQueue(); }
  }
  function sendQueued() {
    if (!queued || busy || switchingChat || checking || restoring || modelPicker.saving || queued.workspaceId !== workspaceId || getContext()?.workspace.id !== workspaceId) return;
    const next = queued;
    queued = null; paintQueue();
    return send(next);
  }
  function clearConversation() {
    announcement.say();
    closeSessions(); clearAsk();
    log.replaceChildren(); inspectionItems.clear(); paintChecks();
    legacyOpen = false; restrictEdits = true; paintContext({ used: 0, budget: BUDGET });
  }
  function syncWorkspace(context) {
    const next = context?.workspace.id || null;
    if (next === workspaceId || busy) return false;
    input.value = workspaceDrafts.switch(workspaceId, next, input.value);
    workspaceId = next;
    paintInput(); closeMentions(); closeScopePop();
    clearConversation(); selectPane('chat'); paintEmpty(); paintQueue();
    return true;
  }
  async function send(next = null) {
    if (switchingChat || stopping || checking || restoring || (!busy && modelPicker.saving)) return;
    if (busy) {
      stopping = true; paintControls();
      try { await api.invoke('ai:agent-cancel'); }
      catch (error) { stopping = false; paintControls(); toast(strip(error.message), 'error'); }
      return;
    }
    const context = getContext();
    if (!context) { toast('워크스페이스를 먼저 열어 주세요.', 'info'); return; }
    if (next && next.workspaceId !== context.workspace.id) { queued = next; paintQueue(); return; }
    if (syncWorkspace(context) && !next) {
      paintScope();
      toast('워크스페이스가 바뀌었습니다. 작성 중인 요청을 확인해 주세요.', 'info');
      return;
    }
    const text = next?.text || input.value.trim();
    if (!text) return;
    if (!connected()) {
      if (next) { queued = next; paintQueue(); }
      toast('AI 계정을 먼저 연결해 주세요.', 'info'); showSettings(); return;
    }
    if (legacyOpen) clearConversation();
    const options = next || requestOptions(context, text);
    if (!next) { input.value = ''; restrictEdits = true; }
    paintInput(); closeMentions(); closeScopePop(); paintScope(); paintContext(); selectPane('chat');
    announcement.say();
    userMessage(text);
    scroll(true);
    const current = turn = createTurn(structuredClone(context.workspace), context.generation);
    busy = true; steeringOpen = true; paintControls();
    let completed = false;
    try {
      const result = await api.invoke('ai:agent-send', { ...options, message: text, workspace: context.workspace });
      current.finish(result);
      completed = !stopping && !result.outcome?.failed && result.outcome?.saved !== false;
    } catch (error) { current.fail(strip(error.message), text); }
    finally {
      turn = null; busy = false; steeringOpen = false; stopping = false; paintControls();
      syncWorkspace(getContext());
      if (view === 'open' && (document.activeElement === document.body || panel.contains(document.activeElement))) input.focus({ preventScroll: true });
      if (completed && queued) sendQueued();
    }
  }
  async function newChat() {
    if (busy || switchingChat || checking || restoring || modelPicker.saving) return;
    switchingChat = true; paintControls();
    const currentWorkspace = workspaceId;
    try {
      const result = await api.invoke('ai:agent-reset');
      if (workspaceId !== currentWorkspace || (getContext()?.workspace.id || null) !== currentWorkspace) return;
      clearConversation(); selectPane('chat'); paintEmpty();
      paintContext(result.context);
    } catch (error) { toast(strip(error.message), 'error'); }
    finally { switchingChat = false; paintControls(); if (view === 'open') input.focus({ preventScroll: true }); }
  }
  const paintInput = () => { box.classList.toggle('has-text', !!input.value.trim()); };
  let mentionItems = [], mentionIndex = 0, mentionAt = -1;
  let tags = [];
  const syncBackdrop = () => {
    backdrop.style.paddingRight = `${input.offsetWidth - input.clientWidth}px`;
    backdrop.scrollTop = input.scrollTop;
  };
  const inputSize = new ResizeObserver(syncBackdrop);
  inputSize.observe(input);
  remove.push(() => inputSize.disconnect());
  input.addEventListener('scroll', syncBackdrop);
  function paintTags(workspace) {
    tags = mentionRanges(workspace, input.value);
    const parts = [];
    let offset = 0;
    for (const { start, end } of tags) {
      parts.push(input.value.slice(offset, start), el('mark', 'aia-input-tag', input.value.slice(start, end)));
      offset = end;
    }
    const tail = input.value.slice(offset);
    if (tags.length) parts.push(tail.endsWith('\n') ? `${tail}\u200b` : tail);
    backdrop.replaceChildren(...parts);
    syncBackdrop();
  }
  function closeMentions() { mentionMenu.hidden = true; mentionMenu.replaceChildren(); mentionItems = []; input.setAttribute('aria-expanded', 'false'); input.removeAttribute?.('aria-activedescendant'); mentionButton.setAttribute('aria-expanded', 'false'); }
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
    syncWorkspace(context);
    paintTags(context?.workspace);
    const openPop = !scopePop.hidden;
    scopeBar.replaceChildren();
    if (!context?.workspace) { scopeBar.hidden = true; closeScopePop(); return; }
    scopeBar.hidden = false;
    const mentions = parseMentions(context.workspace, input.value);
    const active = activeProblem(context);
    const open = active && (!mentions.length || mentions.some(mention =>
      mention.kind === 'problem' ? mention.id === active.problem.id : mention.id === active.lesson.id)) ? active : null;
    const head = el('div', 'aia-scope-line');
    head.append(el('span', 'aia-scope-label', 'AI가 보는 범위'));
    head.append(el('span', 'aia-scope-fixed', '워크스페이스 구조'));
    if (open) head.append(el('span', 'aia-scope-fixed', `지금 문제 · ${open.problem.title}`));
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
    if (mentions.length) {
      const scopeLabel = el('label', 'aia-scope-choice');
      const limit = el('input'); limit.type = 'checkbox'; limit.checked = restrictEdits;
      limit.addEventListener('change', () => { restrictEdits = limit.checked; });
      scopeLabel.append(limit, el('span', '', '@로 지정한 대상만 변경')); scopeBar.append(scopeLabel);
    } else restrictEdits = true;
    if (openPop) paintScopePop(scopeSample(context));
  }
  function paintMentions() {
    const context = getContext();
    const caret = input.selectionStart ?? 0;
    const upto = input.value.slice(0, caret);
    const at = upto.lastIndexOf('@');
    const completed = tags.some(tag => tag.start <= at && at < tag.end &&
      (caret < tag.end || /^\s/.test(input.value.slice(tag.end, caret))));
    if (!context?.workspace || at < 0 || completed) { closeMentions(); return; }
    const before = at > 0 ? upto[at - 1] : '';
    const query = upto.slice(at + 1);
    if ((before && !/\s/.test(before)) || query.includes('\n') || query.length > 60) { closeMentions(); return; }
    const rows = [];
    context.workspace.lessons.forEach((lesson, lessonIndex) => {
      rows.push({ kind: 'lesson', id: lesson.id, title: lesson.title, hint: `수업 ${lessonIndex + 1}` });
      lesson.problems.forEach((problem, problemIndex) => rows.push({ kind: 'problem', id: problem.id, title: problem.title, hint: `${lesson.title} · ${lessonIndex + 1}-${problemIndex + 1}` }));
    });
    const kind = query.startsWith('수업:') ? 'lesson' : query.startsWith('문제:') ? 'problem' : '';
    const needle = query.replace(/^(수업:|문제:)/, '').trim().toLowerCase();
    mentionItems = rows.filter(row => (!kind || row.kind === kind) && (!needle || `${row.title} ${row.hint}`.toLowerCase().includes(needle))).slice(0, 8);
    for (const row of mentionItems) {
      const duplicate = rows.some(other => other.id !== row.id && other.kind === row.kind && other.title === row.title);
      row.token = `@${row.kind === 'lesson' ? '수업' : '문제'}:${duplicate ? `#${row.id}` : row.title}`;
    }
    if (!mentionItems.length) { closeMentions(); return; }
    mentionAt = at;
    if (mentionIndex >= mentionItems.length) mentionIndex = 0;
    mentionMenu.hidden = false;
    input.setAttribute('aria-expanded', 'true'); input.setAttribute('aria-activedescendant', `${mentionMenu.id}-option-${mentionIndex}`); mentionButton.setAttribute('aria-expanded', 'true');
    mentionMenu.replaceChildren();
    mentionItems.forEach((item, index) => {
      const button = el('button', 'aia-mention');
      button.type = 'button'; button.id = `${mentionMenu.id}-option-${index}`; button.tabIndex = -1;
      button.setAttribute('role', 'option');
      button.setAttribute('aria-selected', String(index === mentionIndex));
      button.append(el('span', 'aia-mention-kind', item.kind === 'lesson' ? '수업' : '문제'), el('span', 'aia-mention-title', item.title), el('span', 'aia-mention-hint', item.hint));
      button.addEventListener('mousedown', event => event.preventDefault());
      button.addEventListener('click', () => chooseMention(index));
      mentionMenu.append(button);
    });
  }
  function chooseMention(index) {
    const item = mentionItems[index];
    if (!item) return;
    const end = input.selectionStart ?? input.value.length;
    const next = `${input.value.slice(0, mentionAt)}${item.token} ${input.value.slice(end)}`;
    if (next.length > input.maxLength) { closeMentions(); return; }
    input.value = next;
    const caret = mentionAt + item.token.length + 1;
    input.setSelectionRange(caret, caret);
    closeMentions(); paintInput(); paintScope(); paintContext(); paintQueue(); input.focus();
  }
  input.addEventListener('input', event => { paintInput(); paintScope(); if (!isAiComposition(event)) paintMentions(); paintContext(); paintQueue(); });
  input.addEventListener('compositionend', paintMentions);
  input.addEventListener('cut', () => {
    if (input.selectionStart === input.selectionEnd) return;
    const selection = mentionDeletion(input.value, tags, input.selectionStart, input.selectionEnd, 'Delete');
    if (selection) input.setSelectionRange(...selection);
  });
  input.addEventListener('click', paintMentions);
  input.addEventListener('keyup', event => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') paintMentions(); });
  input.addEventListener('keydown', event => {
    if (isAiComposition(event)) return;
    if (event.key === 'Backspace' || event.key === 'Delete') {
      const selection = mentionDeletion(input.value, tags, input.selectionStart, input.selectionEnd, event.key);
      if (selection) input.setSelectionRange(...selection);
    }
    if (!mentionMenu.hidden) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        mentionIndex = (mentionIndex + (event.key === 'ArrowDown' ? 1 : -1) + mentionItems.length) % mentionItems.length;
        paintMentions();
        return;
      }
      if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); chooseMention(mentionIndex); return; }
      if (event.key === 'Escape') { event.preventDefault(); closeMentions(); return; }
    }
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); if (busy) queueRequest(); else send(); }
    if (event.key === 'Escape') { if (!sessionsPop.hidden) { closeSessions(); return; } if (!scopePop.hidden) { closeScopePop(); return; } minimize(); }
  });
  sendButton.addEventListener('click', () => send());

  // The title-bar button; teacher.js puts it in the shell on every layout.
  let launch = null;
  function launcher() {
    launch = el('button', 'ide-ai-launch'); launch.type = 'button'; launch.title = `${ASSISTANT_NAME} 열기/닫기`;
    launch.append(orb(), el('span', '', ASSISTANT_NAME));
    launch.classList.toggle('is-active', view === 'open');
    launch.addEventListener('click', toggle);
    return launch;
  }
  // Other screens (the problem editor) can open the assistant with a request ready to send.
  const onRequest = event => {
    open();
    if (!event.detail?.prompt) return;
    const context = getContext();
    if (!context?.workspace || (busy && context.workspace.id !== workspaceId)) {
      toast('현재 워크스페이스의 AI 작업이 끝난 뒤 요청을 추가해 주세요.', 'info'); return;
    }
    syncWorkspace(context);
    if (input.value.trim()) input.setRangeText(`\n${event.detail.prompt}`, input.value.length, input.value.length, 'end');
    else input.value = event.detail.prompt;
    paintInput(); paintScope(); paintContext(); paintQueue(); input.focus();
  };
  addEventListener('classtime:ai-assistant', onRequest); remove.push(() => removeEventListener('classtime:ai-assistant', onRequest));
  // A new Editor session starts closed even if Clio was open or minimized last time.
  // Keep the saved docking, size, model and other preferences for a manual open.
  return { open, minimize, close, toggle, launcher, element: panel, refreshScope: paintScope,
    mount(ide) {
      dockHost = ide.body;
      dockRegistration = ide.registerAiPanel(panel, { onActivate: open });
      place();
    },
    dispose() { workspaceDrafts.clear(); modelPicker.dispose(); for (const stop of remove) stop(); dockRegistration?.detach(); panel.remove(); pill.remove(); } };
}

import { bindContextMenu, menuAction, buttonMenuAction, buttonMenuActions, copyMenuAction, textMenuActions, visibleText } from './context-menu.mjs';
import { api, el, iconButton, showError } from './dom.mjs';
import { svgIcon } from './icons.mjs';
import { createSkillHoverPreview } from './clio-skill-preview.mjs';
import { createAiModelPicker } from './ai-model-picker.mjs';
import { createAiComposer, createAiComposerControls, createAiContextMeter, isAiComposition, insertAiMention, aiConnectionLabel, createAiFailure, createAiInputHint } from './ai-composer.mjs';
import { createAiActivity, createAiDraft, createAiScrollFollower, paintStableMarkdown, createAiSkillView, createAiProblemDrafts, createAiHistoryPopup, renderAiMarkdown, aiMarkdownMenuActions, createAiAnnouncement } from './ai-response.mjs';
import { toolMentionQuery, TOOL_MENTIONS, ANNOTATION_TOOLS, STUDY_KINDS } from '../../core/ai/tutor-tools.cjs';
import { renderMarkdown } from './markdown.mjs';
const renderClioMarkdown = (host, text) => renderAiMarkdown(host, text, renderMarkdown);
import { openAppSettings } from './app-settings.mjs';
import { BUDGET, COMPRESS_AT, estimateTokens } from '../../core/ai/context.cjs';
import { skeleton, skeletonText } from './skeleton.mjs';

const NAME = '클리오 AI';
const POSITION_KEY = 'classtime.aiTutor.position';
const today = () => new Date().toDateString();
const strip = message => String(message || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const readPosition = () => {
  try {
    const value = JSON.parse(localStorage.getItem(POSITION_KEY));
    return Number.isFinite(value?.x) && Number.isFinite(value?.y) ? { x: value.x, y: value.y } : null;
  } catch {
    return null;
  }
};

// Store only small progress flags, keyed by a host-generated card UUID, not student source or answers.
const STUDY_PROGRESS_KEY = 'classtime.clio.study.progress.v1';
function progressMap() {
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(STUDY_PROGRESS_KEY) || '{}');
    return Object.fromEntries(Object.entries(raw || {}).filter(([id,value]) => /^[a-f0-9-]{36}$/i.test(id) && Number.isFinite(value?.at) && value.at >= Date.now()-7*86400000 && value.at <= Date.now()+60000).sort((a,b)=>b[1].at-a[1].at).slice(0,199));
  } catch { return {}; }
}
function readStudyProgress(id) {
  const value = progressMap()[id];
  return {shown:Number.isInteger(value?.shown) && value.shown>=0 && value.shown<=8 ? value.shown : 0,
    checked:Array.isArray(value?.checked) ? value.checked.filter(n=>Number.isInteger(n)&&n>=0&&n<8) : []};
}
function saveStudyProgress(id, value) {
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) return;
  try { globalThis.localStorage?.setItem(STUDY_PROGRESS_KEY,JSON.stringify({...progressMap(),[id]:{...value,at:Date.now()}})); } catch {}
}

// Plain text only: all items were independently reviewed by the trusted tutor.
export function createTutorStudyCard(kind, items, visit, {previewComplete=false} = {}) {
  const card = el('section', 'clio-study-card');
  const head = el('div', 'clio-study-head');
  const count = el('span', 'clio-study-progress');
  const list = el('div');
  const status = el('div', 'clio-study-status');
  status.setAttribute('role', 'status');
  const hint = kind === 'hint';
  const title = ANNOTATION_TOOLS.find(tool => tool.id === kind)?.label || '학습 체크리스트';
  head.append(el('strong', '', title), count);
  card.append(head, list, status);
  const groupId = items[0]?.groupId;
  const saved = readStudyProgress(groupId);
  let shown = hint ? (previewComplete?items.length:Math.min(items.length, saved.shown || 0)) : 0, working = false;
  const checked = new Set(previewComplete&&!hint?items.map((_,i)=>i):(saved.checked || []).filter(index => index < items.length));
  const update = () => { count.textContent = `${hint ? shown : checked.size}/${items.length}`; saveStudyProgress(groupId, {shown,checked:[...checked]}); };
  function row(focus, index) {
    const node = el('div', 'clio-study-row');
    if (!hint) {
      const check = el('input'); check.type = 'checkbox'; check.setAttribute('aria-label', focus.note);
      check.checked = checked.has(index);
      check.addEventListener('change', () => { if (check.checked) checked.add(index); else checked.delete(index); update(); });
      node.append(check);
    }
    const locate = el('button', '', '코드 보기'); locate.type = 'button';
    locate.addEventListener('click', async () => {
      if (working) return;
      working = true; locate.disabled = true;
      try { status.textContent = await visit(focus) ? '' : '현재 코드 위치를 표시할 수 없어요.'; }
      catch { status.textContent = '코드 위치를 표시하지 못했어요.'; }
      finally { working = false; locate.disabled = false; }
    });
    node.append(el('span', '', hint ? `${index + 1}. ${focus.note}` : focus.note), locate);
    list.append(node);
  }
  if (hint) {
    for (let i=0;i<shown;i++) row(items[i],i);
    const next = el('button', '', shown === 0 ? '첫 번째 힌트 보기' : shown === items.length ? '모든 힌트를 확인했습니다' : '다음 힌트 보기'); next.type = 'button'; next.disabled = shown === items.length;
    next.addEventListener('click', async () => {
      if (working || shown >= items.length) return;
      const focus = items[shown]; row(focus, shown++); update();
      next.textContent = shown < items.length ? '다음 힌트 보기' : '모든 힌트를 확인했습니다';
      working = true; next.disabled = true;
      try { status.textContent = await visit(focus) ? '' : '현재 코드 위치를 표시할 수 없어요.'; }
      catch { status.textContent = '코드 위치를 표시하지 못했어요.'; }
      finally { working = false; next.disabled = shown >= items.length; }
    });
    card.append(next);
  } else items.forEach(row);
  update(); return card;
}

export function createTutorVisualCard(kind, items, visit, {previewComplete=false} = {}) {
  const card = el('section', 'clio-study-card clio-visual-card');
  const trace = kind === 'trace';
  const body = el('div'), status = el('div','clio-study-status');
  status.setAttribute('role','status');
  card.append(el('strong','',trace ? '변수 변화 · 제한된 정수 계산' : '코드 수정 전후 비교'),
    el('p','clio-study-status',trace ? '선택한 구간을 순서대로 계산한 예시입니다. 실제 실행·디버거 값이 아닙니다.' : '직전 질문 당시의 코드와 현재 코드의 실제 변경 구간입니다.'),body,status);
  let index = previewComplete?Math.max(0,items.length-1):0, busy = false;
  async function locate(item) {
    if (busy) return;
    busy = true;
    try { status.textContent = await visit(item) ? '' : '현재 코드 위치를 표시할 수 없어요.'; }
    catch { status.textContent = '코드 위치를 표시하지 못했어요.'; }
    finally { busy = false; }
  }
  const button = (text, fn) => { const b = el('button','',text); b.type='button'; b.addEventListener('click',fn); return b; };
  if (trace && items.length) {
    const previous = button('이전 단계', () => { if (!busy && index > 0) { index--; paint(); void locate(items[index]); } });
    const next = button('다음 단계', () => { if (!busy && index+1 < items.length) { index++; paint(); void locate(items[index]); } });
    const show = button('코드 보기', () => locate(items[index]));
    const controls = el('div','clio-visual-controls'); controls.append(previous,next,show);
    function paint() {
      const item=items[index];
      const node=el('div','clio-visual-node');
      node.append(el('strong','',`${index+1}/${items.length} · ${item.file}:${item.startLine}`));
      node.append(el('pre','clio-trace-source',item.source||''));
      const old=items[index-1]?.values||{};
      for (const [name,value] of Object.entries(item.values || {})) {
        const exists=Object.hasOwn(old,name);
        const changed=exists&&old[name]!==value;
        const row=el('div','clio-visual-value'+(changed?' is-changed':''));
        row.append(el('code','',name),el('strong','',changed?`${old[name]} → ${value}`:String(value)));
        if(!exists) row.append(el('span','clio-study-status','새 변수'));
        node.append(row);
      }
      body.replaceChildren(node);
      previous.disabled=index===0; next.disabled=index===items.length-1;
    }
    paint(); card.append(controls);
  } else items.forEach((item,index) => {
    const node=el('div','clio-visual-node');
    const type=item.changeType||'replace', label={insert:'추가',delete:'삭제',replace:'수정'}[type];
    node.append(el('strong','',`${index+1}/${items.length} · ${item.file} · ${label}`));
    node.append(el('span','clio-study-status',`이전 · ${item.oldLine||item.startLine}줄`),el('pre','clio-diff-before',item.before || '(추가 전 코드 없음)'),el('span','clio-study-status',`현재 · ${item.newLine||item.startLine}줄`),el('pre','clio-diff-after',type==='delete'?'(삭제됨)':item.after??item.source));
    node.append(el('span','',item.note),button(type==='delete'?'인접 코드 보기':'코드 보기',()=>locate(item)));
    body.append(node);
  });
  return card;
}

const TUTOR_SKILL_ICONS = Object.freeze({ comment:'code', highlight:'palette', note:'book', relation:'link', focus:'maximize', hint:'sparkle', checklist:'checkCircle', trace:'chart', 'error-trace':'warning', compare:'history' });

export function createTutorRelationGroup(entries) {
  const card=el('section','clio-study-card clio-relation-group');
  const sorted=[...entries].sort((a,b)=>a.focus.order-b.focus.order);
  const files=new Set(sorted.map(item=>item.focus.file));
  card.append(el('strong','','코드 관계·흐름'),el('p','clio-study-status',`${sorted.length}개 위치 · ${files.size}개 파일 · 코드 위치를 선택해 이동하세요.`));
  for(const [i,{focus,show}] of sorted.entries()) {
    if(i) card.append(el('span','clio-relation-transition',sorted[i-1].focus.file===focus.file?'↓':'↓ 다른 파일'));
    const row=el('div','clio-visual-node');
    row.append(el('strong','',`${i+1}. ${focus.file}:${focus.startLine}`),el('span','',String(focus.note||'').replace(/^\d+\.\s*/,'')),show);
    card.append(row);
  }
  return card;
}

export function createTutorHintManager({getItems,onAction,onClose}) {
  const element=el('div','clio-manager-body');
  const head=el('div','clio-manager-head');
  const count=el('strong','','Clio Lens 표시 관리');
  const rows=el('div','clio-manager-body');
  const status=el('p','clio-study-status');
  status.setAttribute('role','status');
  let pending=false, confirmClear=false, confirmGroup=null;
  const button=(label,click,cls='')=>{const b=el('button',cls,label);b.type='button';b.addEventListener('click',click);return b;};
  const refreshButton=button('새로고침',()=>{confirmClear=false;confirmGroup=null;refresh();});
  const close=button('닫기',onClose);
  const clear=button('전체 삭제',()=>{if(pending)return;if(!confirmClear){confirmClear=true;confirmGroup=null;refresh();return;}void run('clear');},'clio-manager-danger');
  head.append(count,refreshButton,clear,close);
  element.append(head,el('p','clio-study-status','현재 문제의 AI 강조·메모·연결선만 관리합니다. 소스 주석과 대화는 삭제하지 않습니다.'),rows,status);
  async function run(action,id) {
    if(pending)return;
    pending=true;confirmClear=false;confirmGroup=null;refresh();
    try { status.textContent=await onAction(action,id) ? '' : '작업을 완료하지 못했어요. 코드 위치와 작업 상태를 확인해 주세요.'; }
    catch { status.textContent='코드 표시를 관리하지 못했어요.'; }
    finally {pending=false;refresh();}
  }
  function refresh() {
    const items=getItems();
    count.textContent=`코드 표시 ${items.length}개`;
    clear.textContent=confirmClear?'전체 삭제 확인':'전체 삭제';
    clear.disabled=pending||!items.length;refreshButton.disabled=pending;
    rows.replaceChildren();
    if(!items.length) rows.append(el('p','clio-study-status','아직 관리할 코드 표시가 없어요.'));
    for(const item of items) {
      const row=el('div','clio-manager-row'+(item.hidden?' is-hidden':''));
      const label=TOOL_MENTIONS.find(tool=>tool.id===item.kind)?.label || (item.kind==='note'?'하이라이트 + 메모':'하이라이트');
      row.append(el('strong','',`${item.file} · ${item.startLine}${item.endLine!==item.startLine?'~'+item.endLine:''}줄`),
        el('p','',label+(item.hidden?' · 숨김':'')+(item.note?' · '+item.note:'')));
      const actions=el('div','clio-manager-actions');
      const visit=button('코드 보기',()=>run('visit',item.id));
      const toggle=button(item.hidden?'표시':'숨기기',()=>run(item.hidden?'show':'hide',item.id));
      const remove=button('삭제',()=>run('delete',item.id),'clio-manager-danger');
      actions.append(visit,toggle,remove);
      if (item.canCompact || item.compact) actions.append(button(item.compact?'접힌 코드 펼치기':'주변 코드 접기',()=>run(item.compact?'expand':'compact',item.id)));
      if(item.groupId&&items.filter(other=>other.groupId===item.groupId).length>1) actions.append(button(confirmGroup===item.groupId?'그룹 삭제 확인':'그룹 삭제',()=>{
        if(pending)return;
        if(confirmGroup!==item.groupId){confirmGroup=item.groupId;confirmClear=false;refresh();return;}
        void run('delete-group',item.id);
      },'clio-manager-danger'));
      for(const action of actions.children) action.disabled=pending;
      row.append(actions);rows.append(row);
    }
  }
  refresh();return {element,refresh};
}

export function createAiTutor({ preview = false, beforeOpen = async () => {}, beforeAsk = async () => {},
  getActiveFile = () => undefined, getDiagnostics = () => [], getTutorHints = () => [], onManageTutorHints = () => false, onClearFocus = () => {}, onFocusCode = () => false, onApplyComment = async () => null, beginCodeActions = () => null } = {}) {
  let context = null, visible = false, busy = false, preparing = false, switchingChat = false, pendingText = '', status = null, generation = 0;
  let activeRequestId = null, activeTurn = null, requestSequence = 0, stopping = false;
  const problemDrafts = createAiProblemDrafts();
  let codeAction;
  let codeSelection = null;
  let unsubscribeTutorEvents = null;
  let docked = true, dockHost = null, dockRegistration = null, floatingPosition = readPosition(), contextUsage = { used: 0, budget: BUDGET };
  try { docked = localStorage.getItem('classtime.aiTutor.docked') !== 'false'; } catch { /* use the default placement */ }
  const panel = el('section', 'aia aia-tutor is-docked');
  panel.hidden = true;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', `${NAME} 학습`);

  const orb = () => {
    const node = el('span', 'aia-orb');
    node.setAttribute('aria-hidden', 'true');
    node.append(el('span', 'aia-orb-core'));
    return node;
  };
  const heading = el('div', 'aia-heading');
  const title = el('strong', '', NAME);
  const lesson = el('span', 'aia-subtitle');
  heading.append(title, lesson);
  const sessionsPop = el('div', 'aia-sessions');
  sessionsPop.hidden = true;
  sessionsPop.setAttribute('role', 'dialog');
  sessionsPop.setAttribute('aria-label', '저장된 대화');
  const sessionsButton = iconButton('history', '대화 목록', () => {
    toggleSessions().catch(cause => showError(cause));
  }, 'aia-icon');
  sessionsButton.setAttribute('aria-expanded', 'false');
  const newChatButton = iconButton('plus', '새 대화', () => newChat(), 'aia-icon');
  const placement = iconButton('dock', 'Clio 팝업으로 띄우기', () => setDocked(!docked), 'aia-icon');
  const closeButton = iconButton('close', 'Clio 닫기', () => close(), 'aia-icon');
  const header = el('header', 'aia-header aia-tutor-header');
  const headerButtons = el('div', 'aia-header-buttons');
  headerButtons.append(sessionsButton, newChatButton, placement, closeButton);
  const headerOrb = orb();
  header.append(headerOrb, heading, headerButtons);

  const modelPicker = createAiModelPicker({
    onRemember: change => api.invoke('ai:tutor-remember', change),
    onPendingChange: () => updateSend(),
    onSettings: () => openAppSettings({ role: 'student', focus: 'ai' })
      ?.addEventListener('close', () => refreshPickerStatus(), { once: true }),
    onStatus: next => { status = next; updateSend(); },
    preferConnected: true
  });
  let acceptedConsent = null;
  const consent = el('div', 'aia-tutor-consent');
  consent.hidden = true;
  consent.setAttribute('role', 'alertdialog');
  consent.setAttribute('aria-modal', 'true');
  const consentCard = el('div', 'aia-tutor-consent-card');
  const consentTitle = el('h2', 'aia-tutor-consent-title', 'Clio 사용 전 안내');
  consentTitle.id = 'aia-tutor-consent-title';
  consent.setAttribute('aria-labelledby', consentTitle.id);
  const consentMessage = el('p', 'aia-tutor-consent-message',
    'Clio는 스스로 풀 수 있는 개념과 다음 단계를 안내합니다. 질문을 보내면 현재 문제의 코드나 입력·선택한 답안도 AI에 전달됩니다. 검토를 통과한 설명 주석은 편집 가능한 코드에 자동으로 추가됩니다. 질문과 답변은 학습 기록에 남습니다.');
  consentMessage.id = 'aia-tutor-consent-message';
  consent.setAttribute('aria-describedby', consentMessage.id);
  const skipToday = el('input');
  skipToday.type = 'checkbox';
  const skipTodayLabel = el('label', 'aia-tutor-consent-option');
  skipTodayLabel.append(skipToday, el('span', '', '오늘은 다시 표시하지 않기'));
  const consentActions = el('div', 'aia-tutor-consent-actions');
  const declineConsent = el('button', 'aia-tutor-consent-button is-secondary', '동의하지 않고 닫기');
  declineConsent.type = 'button';
  declineConsent.addEventListener('click', () => close());
  const acceptConsent = el('button', 'aia-tutor-consent-button is-primary', '동의하고 사용하기');
  acceptConsent.type = 'button';
  acceptConsent.addEventListener('click', () => acceptAndOpen().catch(showError));
  consentActions.append(declineConsent, acceptConsent);
  consentCard.append(consentTitle, consentMessage, skipTodayLabel, consentActions);
  consent.append(consentCard);
  const connect = el('p', 'aia-tutor-connect', '이 AI는 아직 연결하지 않았습니다. 다른 AI를 고르거나, 학생 앱의 앱 설정에서 계정을 연결하세요.');
  connect.hidden = true;
  const problemContext = el('div', 'aia-tutor-context');
  const problemSummary = el('div', 'aia-tutor-context-summary');
  const problemTitle = el('strong', 'aia-tutor-context-title');
  problemTitle.append(skeletonText('문제를 불러오는 중…'));
  problemSummary.append(el('span', 'aia-tutor-context-label', 'AI가 보고 있는 문제'), problemTitle);
  problemContext.append(problemSummary);
  const teacherGuidance = el('details', 'aia-tutor-guidance');
  const guidanceSummary = el('summary', '', '교사 AI 지도 지침');
  const guidanceText = el('div', 'aia-tutor-guidance-text');
  teacherGuidance.append(guidanceSummary, guidanceText);
  function clearGuidance() {
    teacherGuidance.open = false;
    guidanceText.textContent = '';
    teacherGuidance.remove();
  }
  const selectionSummary = el('div', 'aia-tutor-selection');
  selectionSummary.hidden = true;
  const selectionLocation = el('span', 'aia-tutor-context-title');
  const selectionPreview = el('code', 'aia-tutor-selection-preview');
  const selectionText = el('div', 'aia-tutor-selection-text');
  selectionText.append(el('span', 'aia-tutor-context-label', 'AI가 보고 있는 선택 코드'), selectionLocation, selectionPreview);
  const removeSelection = iconButton('close', '선택한 코드 제외', () => {
    if (!codeSelection) return;
    codeSelection = { ...codeSelection, excluded: true };
    selectionSummary.remove();
  }, 'aia-icon');
  selectionSummary.append(selectionText, removeSelection);

  function setCodeSelection(selection, editedFile) {
    if (!selection && codeSelection?.excluded) {
      if (editedFile === codeSelection.file) codeSelection.changed = true;
      return;
    }
    if (editedFile && editedFile !== codeSelection?.file) return;
    codeSelection = context?.allowed ? selection : null;
    if (!codeSelection) { selectionSummary.remove(); return; }
    selectionSummary.hidden = false;
    const { file, firstLine, lastLine, preview } = codeSelection;
    selectionLocation.textContent = `${file} · ${firstLine === lastLine ? firstLine : `${firstLine}~${lastLine}`}줄`;
    selectionPreview.textContent = preview;
    selectionPreview.title = preview;
    selectionLocation.title = selectionLocation.textContent;
    if (selectionSummary.parentElement !== problemContext) problemContext.append(selectionSummary);
  }
  const log = el('main', 'aia-log aia-tutor-log');
  bindContextMenu(log, event => aiMarkdownMenuActions(event.target, log));
  const announcement = createAiAnnouncement();
  const logWrap = el('div', 'aia-log-wrap');
  const jump = el('button', 'aia-jump');
  jump.type = 'button'; jump.hidden = true;
  jump.append(svgIcon('down'), el('span', '', '최신 메시지로'));
  const scroll = createAiScrollFollower(log, follow => { jump.hidden = follow; });
  jump.addEventListener('click', () => scroll(true));
  logWrap.append(log, jump, announcement.element);
  log.setAttribute('aria-label', 'Clio 대화 내용');
  const inputRow = el('div', 'aia-input');
  const question = el('textarea', 'aia-textarea');
  question.rows = 1;
  question.maxLength = 2000;
  question.placeholder = 'Clio에게 질문... (@ 도구)';
  question.title = '막힌 부분을 구체적으로 물어보세요. @ 도구 선택 · Enter로 보내기 · Shift+Enter 줄바꿈';
  question.setAttribute('aria-label', 'Clio에게 질문');
  const send = el('button', 'aia-send aia-tutor-send');
  send.type = 'button';
  send.setAttribute('aria-label', '보내기');
  send.append(svgIcon('up'));
  const manager = el('section', 'clio-hint-manager');
  manager.hidden = true;
  manager.setAttribute('aria-label','Clio Lens 코드 표시 관리');
  const managerButton = iconButton('bulletList','Clio Lens 코드 표시 관리', () => {
    if (managerButton.disabled || managerButton.hidden) return;
    if (!manager.hidden) { closeManager(); return; }
    closeTools(); manager.hidden = false; managerButton.setAttribute('aria-expanded','true'); managerView.refresh();
  }, 'aia-mention-trigger clio-manager-trigger');
  managerButton.setAttribute('aria-expanded','false');
  let managing = false;
  const managerView = createTutorHintManager({ getItems: getTutorHints, onClose: () => closeManager(), onAction: async (action,id) => {
    if (managing || busy || preparing || switchingChat || !context?.allowed || !context.codeTools) return false;
    const version = generation;
    managing = true;
    try {
      await codeAction;
      if (version !== generation || manager.hidden || busy || preparing || switchingChat) return false;
      if (action !== 'visit') return await onManageTutorHints(action,id);
      const batch = beginCodeActions(cursorOrigin);
      try { return (await onManageTutorHints(action,id,cursorOrigin,batch)) !== false; }
      finally { await batch?.finish(); }
    } finally { managing = false; }
  }});
  manager.append(managerView.element);
  function closeManager() {
    manager.hidden = true; managerButton.setAttribute('aria-expanded','false');
  }
  const toolMenu = el('div', 'aia-mentions aia-tutor-tools');
  toolMenu.hidden = true;
  toolMenu.setAttribute('role', 'listbox');
  toolMenu.setAttribute('aria-label', '사용 가능한 Clio Lens 스킬');
  toolMenu.id = 'aia-tutor-tool-menu';
  const skillPreview = createSkillHoverPreview({menu:toolMenu,factories:{study:createTutorStudyCard,visual:createTutorVisualCard,relation:createTutorRelationGroup}});
  toolMenu.addEventListener('scroll',skillPreview.scroll,{passive:true});
  question.setAttribute('aria-controls', toolMenu.id);
  question.setAttribute('aria-autocomplete', 'list');
  let toolMatch = null, toolIndex = 0;
  const toolButton = el('button', 'aia-mention-trigger', '@');
  toolButton.type = 'button'; toolButton.title = 'Clio Lens 스킬 선택 (@)';
  toolButton.setAttribute('aria-label', 'Clio Lens 스킬 선택');
  toolButton.setAttribute('aria-controls', toolMenu.id);
  toolButton.addEventListener('click', () => {
    if (toolButton.disabled || toolButton.hidden) return;
    if (!toolMenu.hidden) { closeTools(); question.focus(); return; }
    closeManager();
    if (insertAiMention(question)) { paintTools(true); paintContext(); }
  });

  function closeTools() {
    skillPreview.hide();
    toolMatch = null;
    toolIndex = 0;
    toolMenu.hidden = true;
    toolMenu.replaceChildren();
    question.setAttribute('aria-expanded', 'false');
    question.removeAttribute?.('aria-activedescendant');
    toolButton.setAttribute('aria-expanded', 'false');
  }

  function paintTools(reset = false) {
    const caret = question.selectionStart ?? question.value.length;
    const match = context?.allowed && context.codeTools && !busy && !preparing && !switchingChat
      ? toolMentionQuery(question.value, caret) : null;
    if (!match) { closeTools(); return; }
    if (reset || toolIndex >= match.items.length) toolIndex = 0;
    closeManager();
    skillPreview.hide();
    toolMatch = match;
    const brand = el('div', 'aia-lens-brand');
    brand.setAttribute('role', 'presentation');
    brand.append(el('strong', '', 'Clio Lens'), el('span', '', '코드 위에서 이해하는 시각적 학습'));
    toolMenu.replaceChildren(brand);
    toolMenu.hidden = false;
    question.setAttribute('aria-expanded', 'true');
    question.setAttribute('aria-activedescendant', `${toolMenu.id}-option-${toolIndex}`);
    toolButton.setAttribute('aria-expanded', 'true');
    match.items.forEach((tool, index) => {
      const row = el('button', 'aia-mention');
      row.type = 'button'; row.id = `${toolMenu.id}-option-${index}`;
      row.tabIndex = -1;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(index === toolIndex));
      const kind = el('span', 'aia-mention-kind');
      kind.append(svgIcon(TUTOR_SKILL_ICONS[tool.id] || 'code'), el('span','',tool.category || '코드 표시'));
      row.append(kind, el('span', 'aia-mention-title', tool.token),
        el('span', 'aia-mention-hint', tool.hint));
      row.addEventListener('pointerenter', event => { if(event.pointerType!=='touch')skillPreview.show(tool,row); });
      row.addEventListener('pointerleave',()=>skillPreview.leave(row));
      row.addEventListener('mousedown', event => event.preventDefault());
      row.addEventListener('click', () => chooseTool(index));
      toolMenu.append(row);
    });
    toolMenu.children[toolIndex + 1]?.scrollIntoView?.({ block: 'nearest' });
  }

  function chooseTool(index) {
    const item = toolMatch?.items[index];
    if (!item || busy || preparing || !context?.codeTools) return;
    const start = toolMatch.start;
    const end = question.selectionEnd ?? question.value.length;
    const next = question.value.slice(0, start) + item.token + ' ' + question.value.slice(end);
    if (next.length > question.maxLength) { closeTools(); return; }
    question.value = next;
    question.focus();
    const caret = start + item.token.length + 1;
    question.setSelectionRange?.(caret, caret);
    closeTools();
    paintContext();
  }

  question.addEventListener('blur', closeTools);
  question.addEventListener('click', () => paintTools(true));
  question.addEventListener('keyup', event => {
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) paintTools(true);
  });
  question.addEventListener('compositionend', () => paintTools(true));
  send.addEventListener('click', () => busy || preparing ? cancelAsk() : ask());
  question.addEventListener('keydown', event => {
    if (isAiComposition(event)) return;
    if (!toolMenu.hidden && toolMatch) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        toolIndex = (toolIndex + (event.key === 'ArrowDown' ? 1 : -1) + toolMatch.items.length) % toolMatch.items.length;
        paintTools();
        const row=toolMenu.children[toolIndex+1]; if(toolMatch?.items[toolIndex]&&row)skillPreview.show(toolMatch.items[toolIndex],row);
        return;
      }
      if ((event.key === 'Enter' && !event.shiftKey) || (event.key === 'Tab' && !event.shiftKey)) {
        event.preventDefault();
        chooseTool(toolIndex);
        return;
      }
      if (event.key === 'Escape') { event.preventDefault(); closeTools(); return; }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (!busy && !preparing && !switchingChat && !send.disabled) ask();
    }
  });
  inputRow.append(toolMenu, toolButton, managerButton, question, send);
  const error = el('div', 'aia-error');
  error.setAttribute('role', 'alert');
  const controls = createAiComposerControls({ modelPicker });
  const contextGauge = createAiContextMeter({
    title: `현재 문제와 Clio 안내 문구, 대화 내용의 예상 분량입니다. 새 대화도 현재 문제를 포함하므로 0%가 아닐 수 있습니다. ${BUDGET.toLocaleString()} 토큰 기준.`,
    ariaLabel: 'Clio 참고 분량'
  });
  const { element: contextMeter, fill: contextFill, label: contextLabel } = contextGauge;
  const inputHint = createAiInputHint(question, 'aia-student-input-hint');
  const composer = createAiComposer({
    input: inputRow, status: error, controls, contextMeter, inputHint: inputHint.element
  });
  panel.append(header, problemContext, connect, logWrap, manager, composer, sessionsPop, consent);

  const launcher = el('button', 'ide-ai-launch clio-launch');
  launcher.type = 'button';
  const launcherOrb = orb();
  launcher.append(launcherOrb, el('span', '', NAME));

  function cursorOrigin() {
    for (const icon of [headerOrb, launcherOrb]) {
      const box = icon.getBoundingClientRect?.();
      if (box?.width && box.height) return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    }
    return null;
  }
  launcher.setAttribute('aria-label', NAME);
  launcher.addEventListener('click', () => toggle().catch(showError));
  launcher.disabled = true;
  launcher.setAttribute('aria-pressed', 'false');
  launcher.title = preview
    ? '학생 미리보기에서는 Clio를 사용할 수 없습니다.'
    : '선생님이 Clio를 허용한 문제를 열면 사용할 수 있습니다.';

  function empty() {
    const node = el('div', 'aia-empty aia-tutor-empty');
    node.append(orb(), el('h3', '', '이 문제를 함께 살펴봐요'),
      el('p', '', '막힌 지점을 물어보면 정답 대신 다음에 시도할 일을 안내합니다.'));
    const examples = el('div', 'aia-tutor-examples');
    for (const [label, prompt] of [
      ['예제 출력이 다른 이유', '예제 입출력을 함께 보면서 출력 과정을 설명해 주세요.'],
      ['오류 메시지의 뜻', '이 오류 메시지가 어떤 뜻인지 설명해 주세요: ']
    ]) {
      const button = el('button', 'aia-tutor-example', label);
      button.type = 'button';
      button.addEventListener('click', () => {
        question.value = prompt;
        question.focus({ preventScroll: true });
      });
      examples.append(button);
    }
    node.append(examples);
    return node;
  }

  function showProblem(problem) {
    problemTitle.textContent = problem.title || '현재 문제';
    problemTitle.title = problemTitle.textContent;
    clearGuidance();
    if (typeof problem.aiTutorGuidance === 'string' && problem.aiTutorGuidance.trim()) {
      guidanceText.textContent = problem.aiTutorGuidance;
      problemContext.append(teacherGuidance);
    }
  }

  function noticeCallout(notice, detail) {
    const copy = {
      'answer-seeking': ['정답은 알려 드릴 수 없어요',
        'Clio는 정답이나 풀이 코드를 알려 주거나, 답이 맞는지 판단해 줄 수 없어요. 첫 글자, 글자 수, 틀린 보기 빼기처럼 돌려서 묻는 것도 마찬가지예요.',
        '막힌 개념이나 오류 메시지를 물어보면 스스로 풀 수 있게 다음 단계를 안내할게요. 답이 맞는지는 [정답 확인]으로 직접 확인해 보세요.'],
      'no-reply': ['Clio가 답변을 만들지 못했어요', detail || '막힌 개념이나 오류 메시지를 포함해 질문해 보세요.'],
      'review-failed': ['답변 검토를 통과하지 못했어요', '클리오가 다시 작성했지만 정답 유출 여부를 확인하지 못해 답변을 표시하지 않았어요. 궁금한 개념이나 코드 위치를 알려 주세요.'],
      'code-action-failed': ['요청한 코드 동작을 완료하지 못했어요', '메모나 강조를 붙일 위치를 선택하고 다시 요청해 보세요.'],
      'question-blocked': ['질문을 보내지 않았어요', detail]
    };
    if (!Object.hasOwn(copy, notice)) return null;
    const [title, description, tip] = copy[notice];
    const box = el('aside', 'clio-callout is-warning');
    box.setAttribute('role', 'note');
    const icon = el('span', 'clio-callout-icon');
    icon.append(svgIcon('warning'));
    const content = el('div', 'clio-callout-body');
    content.append(el('strong', 'clio-callout-title', title));
    if (description) content.append(el('p', '', description));
    if (tip) content.append(el('p', 'clio-callout-tip', tip));
    box.append(icon, content);
    return box;
  }

  function showNotice(body, notice, detail) {
    if (body.querySelector('.clio-callout')) return;
    const callout = noticeCallout(notice, detail);
    if (callout) body.prepend(callout);
  }

  function appendMessage(role, text, notice, entries = []) {
    log.querySelector('.aia-tutor-empty')?.remove();
    if (role === 'assistant' || role === 'notice') {
      const body = el('div', 'aia-turn-body');
      const skills = createAiSkillView();
      for (const entry of entries) if (entry.type === 'skill' && skills.add(entry) && !skills.element.parentElement) body.append(skills.element);
      if (role === 'assistant' && text) {
        const answer = el('div', 'aia-answer');
        renderClioMarkdown(answer, text);
        body.append(answer);
      }
      if (role === 'assistant' && !notice) for (const entry of entries) if (entry.type === 'tutor-card' && STUDY_KINDS.includes(entry.kind) && entry.items?.length) appendStudyCard(body, entry.kind, entry.items);
      showNotice(body, notice || (role === 'notice' ? 'question-blocked' : undefined), role === 'notice' ? text : undefined);
      const turn = el('div', 'aia-turn');
      turn.append(orb(), body);
      log.append(turn);
    } else if (role === 'user') {
      const item = el('div', 'aia-user');
      item.append(el('div', 'aia-bubble', text));
      log.append(item);
      scroll();
      return item;
    } else {
      log.append(el('div', 'aia-note', text));
    }
    scroll();
  }

  function appendPendingAssistant() {
    log.querySelector('.aia-tutor-empty')?.remove();
    const body = el('div', 'aia-turn-body');
    const answer = el('div', 'aia-answer is-streaming');
    answer.hidden = true;
    const activity = createAiActivity('현재 작업을 저장하고 있습니다…');
    body.append(activity, answer);
    const turn = el('div', 'aia-turn');
    turn.append(orb(), body);
    log.append(turn);
    scroll();
    const draft = createAiDraft(text => {
      paintStableMarkdown(answer, text, renderClioMarkdown);
      answer.hidden = !text;
      activity.hidden = !!text;
      scroll();
    });
    return { turn, body, answer, activity, draft, skills: createAiSkillView() };
  }

  function onTutorEvent(event) {
    if (!activeTurn || event?.requestId !== activeRequestId) return;
    if (event.type === 'status') {
      activeTurn.activity.children[0].textContent = event.text;
    } else if (event.type === 'skill') {
      const skills = activeTurn.skills;
      if (skills.add(event) && !skills.element.parentElement) activeTurn.body.insertBefore(skills.element, activeTurn.activity);
    } else if (event.type === 'request-context') {
      contextMeter.title = `이번 작업 누적 추정 ${event.total.toLocaleString()} 입력 토큰 · ${event.requests}회 (생성 ${event.answerTokens.toLocaleString()}, 검토 ${event.reviewTokens.toLocaleString()}, 최대 요청 ${event.peak.toLocaleString()})`;
    } else if (event.type === 'draft') {
      if (typeof event.text !== 'string') return;
      activeTurn.draft.update(event.text);
    } else if (event.type === 'notice') {
      showNotice(activeTurn.body, event.notice);
    } else if (event.type === 'clear') {
      activeTurn.draft.reset();
      activeTurn.answer.replaceChildren();
      activeTurn.answer.hidden = true;
      activeTurn.activity.hidden = false;
    }
    scroll();
  }

  function finishPendingAssistant(turn, text) {
    turn.draft.flush(text);
    turn.answer.classList.remove('is-streaming');
    turn.activity.remove();
    scroll();
  }

  async function addCodeActions(body, answer) {
    const batch = beginCodeActions(cursorOrigin);
    try { await playCodeActions(body, answer, batch); }
    finally { await batch?.finish(); }
  }

  /** A live checklist in the chat that mirrors what Clio is doing in the editor, step by step. */
  function createWorkLog(body, total) {
    const box = el('div', 'clio-worklog is-working');
    box.setAttribute('role', 'status');
    const head = el('div', 'clio-worklog-head');
    const headText = el('span', 'clio-worklog-title', '코드에서 작업하고 있어요…');
    const count = el('span', 'clio-worklog-count', `0/${total}`);
    head.append(el('span', 'clio-worklog-spinner'), headText, count);
    const steps = el('ol', 'clio-worklog-steps');
    box.append(head, steps);
    body.append(box);
    let finished = 0;
    const settle = (item, state) => {
      item.classList.remove('is-running');
      item.classList.add(state);
      count.textContent = `${++finished}/${total}`;
    };
    return {
      step(label) {
        const item = el('li', 'clio-step is-running');
        item.append(el('span', 'clio-step-icon'), el('span', 'clio-step-label', label));
        steps.append(item);
        scroll();
        return { done: () => settle(item, 'is-done'), skip: () => settle(item, 'is-skipped'), fail: cause => {
          settle(item, 'is-failed');
          const detail = el('span', 'aia-action-error', strip(String(cause?.message || cause)).slice(0, 240));
          detail.setAttribute('role', 'alert'); item.append(detail);
        } };
      },
      finish(text, complete = true) {
        box.classList.remove('is-working');
        box.classList.add(complete ? 'is-done' : 'is-partial');
        headText.textContent = text;
        count.remove();
      }
    };
  }
  const lineLabel = ({ file, startLine, endLine }) => `${file} ${endLine && endLine !== startLine ? `${startLine}~${endLine}` : startLine}줄`;

  async function playCodeActions(body, answer, batch) {
    const version = generation;
    const highlights = (answer.highlights || []).map(focus => ({ ...focus }));
    const comments = (answer.comments || []).map(comment => ({ ...comment, location: { ...comment.location } }))
      .sort((a, b) => b.location.startLine - a.location.startLine);
    if (!comments.length && !highlights.length) return;
    const isStudy = focus => STUDY_KINDS.includes(focus.kind);
    const direct = highlights.filter(focus => !isStudy(focus));
    const work = comments.length + direct.length ? createWorkLog(body, comments.length + direct.length) : null;
    let added = 0;
    for (const [index, comment] of comments.entries()) {
      const step = work.step(`${lineLabel({ file: comment.location.file, startLine: comment.location.startLine })}에 설명 주석 쓰기`);
      if (version !== generation) return;
      let result;
      try { result = await onApplyComment(comment, null, cursorOrigin, batch); }
      catch (cause) { if (version !== generation) return; step.fail(cause); continue; }
      if (version !== generation) return;
      if (!result) { step.fail('주석을 추가하지 못했습니다. 코드 변경 여부를 확인하세요.'); continue; }
      step.done();
      added++;
      const { file, startLine } = comment.location;
      for (const focus of highlights) {
        if (focus.kind === 'compare' || focus.kind === 'trace' || focus.file !== file || startLine <= focus.startLine || startLine > focus.endLine || typeof result.insertedLine !== 'string') continue;
        const lines = focus.source.split('\n');
        lines.splice(startLine - focus.startLine, 0, result.insertedLine);
        focus.source = lines.join('\n');
      }
      for (const location of [...highlights, ...comments.slice(index + 1).map(item => item.location)]) {
        if (location.file !== file) continue;
        if (location.startLine >= startLine) location.startLine++;
        if (location.endLine >= startLine) location.endLine++;
      }
    }
    const shown = [];
    const relationGroups = new Map();
    let highlighted = 0;
    for (const focus of direct) {
      if (version !== generation) return;
      const skill = ANNOTATION_TOOLS.find(tool => tool.id === focus.kind);
      const step = work.step(`${lineLabel(focus)} ${skill?.label || (focus.note ? '강조하고 메모 남기기' : '강조하기')}`);
      const show = el('button', 'aia-tutor-example clio-show-selection', `${focus.file} · ${focus.startLine}줄 보기`);
      show.type = 'button';
      show.addEventListener('click', async () => {
        if (version !== generation || !body.isConnected || busy || preparing || switchingChat || managing) return;
        show.disabled=true;
        const pending=codeAction;
        const run=async()=>{
          await pending;
          if (version !== generation || !body.isConnected || busy || preparing || switchingChat || managing) return false;
          const nextBatch=beginCodeActions(cursorOrigin);
          try { return (await onFocusCode(focus,true,cursorOrigin,nextBatch)) !== false; }
          finally { await nextBatch?.finish(); }
        };
        const next=run(); codeAction=next.catch(showError);
        try { if (!await next) show.textContent='현재 코드 위치를 표시할 수 없어요'; }
        catch { show.textContent='코드 위치를 표시하지 못했어요'; }
        finally { show.disabled=false; }
      });
      if (focus.kind === 'relation' && focus.groupId) {
        const group = relationGroups.get(focus.groupId) || [];
        group.push({focus,show}); relationGroups.set(focus.groupId,group);
      } else shown.push(show);
      if (focus.kind === 'focus') {
        const exit = el('button', 'aia-tutor-example clio-exit-focus', '코드 집중 해제');
        exit.type = 'button';
        exit.addEventListener('click', () => { if (version === generation) onClearFocus(focus.groupId); exit.disabled = true; });
        shown.push(exit);
      }
      try {
        const result = await onFocusCode(focus, false, cursorOrigin, batch);
        if (version !== generation) return;
        if (result === false) step.fail('코드 위치를 찾지 못했습니다. 코드 변경 여부를 확인하세요.');
        else { step.done(); highlighted++; }
      } catch (cause) { if (version !== generation) return; step.fail(cause); }
    }
    const summary = [];
    if (comments.length) summary.push(added === comments.length ? `설명 주석 ${added}개를 추가했어요.` : `설명 주석 ${comments.length}개 중 ${added}개를 추가했어요.`);
    if (direct.length) summary.push(highlighted === direct.length ? `코드 ${highlighted}곳을 표시했어요.` : `코드 ${direct.length}곳 중 ${highlighted}곳을 표시했어요.`);
    work?.finish(summary.join(' '), added + highlighted === comments.length + direct.length);
    body.append(...shown);
    for (const group of relationGroups.values()) body.append(createTutorRelationGroup(group));
    for (const kind of STUDY_KINDS) {
      const items = highlights.filter(focus => focus.kind === kind).sort((a,b) => a.order-b.order);
      if (items.length) appendStudyCard(body,kind,items);
    }
    scroll();
  }

  function appendStudyCard(body, kind, items) {
    const version = generation;
    const createCard = ['trace','compare'].includes(kind) ? createTutorVisualCard : createTutorStudyCard;
    body.append(createCard(kind, items, async focus => {
      if (version !== generation || !body.isConnected || busy || preparing || switchingChat || managing) return false;
      const pending = codeAction;
      const run = async () => {
        await pending;
        if (version !== generation || !body.isConnected || busy || preparing || switchingChat || managing) return false;
        const nextBatch = beginCodeActions(cursorOrigin);
        try { return (await onFocusCode(focus, false, cursorOrigin, nextBatch)) !== false; }
        finally { await nextBatch?.finish(); }
      };
      const next = run();
      codeAction = next.catch(showError);
      return next;
    }));
  }

  let sendAppearance;
  function updateSend() {
    const provider = status?.providers.find(item => item.id === modelPicker.choice.provider);
    const connected = !!provider?.loggedIn;
    const loading = !status;
    const savingModel = modelPicker.saving;
    send.disabled = stopping || switchingChat || (!busy && !preparing && (!connected || loading || savingModel));
    question.disabled = busy || switchingChat;
    toolButton.hidden = !context?.codeTools;
    toolButton.disabled = busy || preparing || switchingChat;
    managerButton.hidden = !context?.allowed || !context?.codeTools;
    managerButton.disabled = busy || preparing || switchingChat;
    if (managerButton.hidden || managerButton.disabled) closeManager();
    const readiness = aiConnectionLabel(provider, status, modelPicker.choice.model);
    connect.textContent = savingModel ? '선택한 모델을 저장하고 있습니다…' : status
      ? `${readiness}. 모델 선택 또는 AI 설정을 확인하세요.`
      : 'AI 연결 상태를 확인하고 있습니다…';
    if (busy || preparing || switchingChat || !context?.codeTools) closeTools();
    if (busy || preparing || switchingChat) closeSessions();
    sessionsButton.disabled = newChatButton.disabled = busy || preparing || switchingChat || loading || savingModel;
    connect.hidden = !savingModel && !!connected && !/다운로드 필요|실행 오류|오프라인/.test(readiness);
    send.classList.toggle('is-stop', busy || preparing);
    const appearance = stopping ? 'stopping' : preparing ? 'preparing' : busy ? 'busy' : 'ready';
    if (sendAppearance !== appearance) {
      sendAppearance = appearance;
      send.replaceChildren(svgIcon(busy || preparing ? 'stop' : 'up'));
      if (busy || preparing) send.append(el('span', '', stopping ? '중지 중…' : preparing ? '저장 중' : '중지'));
    }
    send.setAttribute('aria-label', stopping ? '응답 중지 중' : preparing ? '저장 중, 전송 취소' : busy ? '응답 중지' : '보내기');
    send.title = stopping ? '응답 중지 중' : preparing ? '저장 중인 질문 취소' : busy ? '응답 중지' : '보내기';
    modelPicker.setDisabled(busy || preparing || switchingChat || !status);
  }

  function paintContext(info, draft = '') {
    inputHint.paint();
    if (info && Number.isFinite(info.used) && Number.isFinite(info.budget) && info.budget > 0) {
      contextUsage = { used: Math.max(0, info.used), budget: info.budget };
    }
    const ratio = Math.max(0, Math.min(1, (contextUsage.used + estimateTokens(`${question.value}${draft}`)) / contextUsage.budget));
    const percent = ratio * 100;
    const label = percent <= 0 ? '0%' : percent < 10
      ? `${Math.max(0.1, Math.round(percent * 10) / 10)}%` : `${Math.round(percent)}%`;
    contextFill.style.width = `${Math.max(percent > 0 ? 1.5 : 0, Math.round(percent * 10) / 10)}%`;
    contextLabel.textContent = label;
    contextMeter.setAttribute('aria-valuenow', String(Math.round(percent)));
    contextMeter.classList.toggle('is-high', ratio >= COMPRESS_AT);
  }

  async function load() {
    if (!context?.allowed || !visible) return;
    if (!hasConsent()) { showConsent(); return; }
    const version = ++generation;
    busy = false;
    stopping = false;
    switchingChat = false;
    status = null;
    modelPicker.setStatus(null);
    closeSessions();
    updateSend();
    error.textContent = '';
    log.replaceChildren(skeleton('Clio를 불러오는 중…', { shape: 'text', rows: 4 }));
    problemTitle.replaceChildren(skeletonText('문제를 불러오는 중…'));
    clearGuidance();
    try {
      await codeAction;
      if (version !== generation || !visible) return;
      await api.invoke('ai:tutor-open', { problemId: context.problemId });
      if (version !== generation || !visible) return;
      const info = await api.invoke('ai:tutor-info');
      if (version !== generation || !visible) return;
      status = info.status;
      modelPicker.setStatus(status);
      updateSend();
      title.textContent = `${NAME} · ${info.title}`;
      lesson.textContent = info.lesson || '';
      showProblem(info.problem || { title: info.title });
      log.replaceChildren();
      for (const item of info.history) appendMessage(item.failed ? 'notice' : item.role, item.content, item.notice, item.entries);
      if (!info.history.length) log.append(empty());
      scroll(true);
      paintContext(info.context);
      question.focus({ preventScroll: true });
    } catch (cause) {
      if (version !== generation) return;
      status = null;
      error.textContent = strip(cause.message);
      log.replaceChildren();
      updateSend();
    }
  }

  async function refreshPickerStatus() {
    if (!visible || !status || modelPicker.saving) return;
    const version = generation;
    try {
      const info = await api.invoke('ai:tutor-info');
      if (version !== generation || !visible || !context?.allowed || modelPicker.saving) return;
      status = info.status;
      modelPicker.setStatus(status);
      updateSend();
    } catch (cause) {
      showError(cause);
    }
  }

  async function ask() {
    const text = question.value.trim();
    if (!text || busy || preparing || switchingChat || managing || send.disabled || !context?.allowed) return;
    if (!hasConsent()) { showConsent(); return; }
    const version = generation;
    error.textContent = '';
    question.value = '';
    announcement.say();
    const requestId = `tutor-${++requestSequence}`;
    activeRequestId = requestId;
    const isCurrent = () => version === generation && activeRequestId === requestId;
    const pendingUser = appendMessage('user', text);
    activeTurn = appendPendingAssistant();
    activeTurn.pendingUser = pendingUser;
    scroll(true);
    pendingText = text;
    paintContext(null, text);
    busy = true;
    preparing = true;
    updateSend();
    try {
      await codeAction;
      if (!isCurrent()) return;
      await beforeAsk();
      if (!isCurrent() || !context?.allowed) return;
      activeTurn.activity.children[0].textContent = '답변을 준비하고 있습니다…';
      preparing = false;
      pendingText = '';
      updateSend();
      const attachment = codeSelection;
      const answer = await api.invoke('ai:tutor-ask', {
        question: text, provider: modelPicker.choice.provider, model: modelPicker.choice.model,
        effort: modelPicker.choice.effort, requestId, activeFile: getActiveFile(),
        ...(/(?:^|\s)@오류추적(?=$|[\s.,!?;:])/.test(text) ? { diagnostics: getDiagnostics() } : {}),
        ...(attachment ? { codeSelection: { file: attachment.file, start: attachment.start, end: attachment.end,
          excluded: attachment.excluded === true, ...(attachment.changed ? { changed: true } : {}) } } : {})
      });
      if (!isCurrent()) return;
      finishPendingAssistant(activeTurn, answer.blocked ? '' : answer.reply);
      showNotice(activeTurn.body, answer.blocked ? 'question-blocked' : answer.notice, answer.blocked ? answer.reply : undefined);
      announcement.say(answer.blocked || answer.notice ? '클리오 AI 안내가 도착했습니다.' : '클리오 AI 답변이 완료되었습니다.');
      if (!answer.blocked && !answer.notice && (answer.comments || answer.highlights)) codeAction = addCodeActions(activeTurn.body, answer).catch(showError);
      if (!isCurrent()) return;
      paintContext(answer.context);
    } catch (cause) {
      if (isCurrent()) {
        const detail = strip(cause.message);
        if (!activeTurn) {
          error.textContent = detail;
        } else {
          finishPendingAssistant(activeTurn, '');
          const failure = createAiFailure(detail);
          const edit = el('button', 'aia-undo', '질문 다시 편집'); edit.type = 'button';
          edit.addEventListener('click', () => {
            if (version !== generation || busy || switchingChat || question.value.trim()) return;
            question.value = text;
            paintContext(); question.focus({ preventScroll: true });
          });
          failure.append(edit); activeTurn.body.append(failure);
          scroll();
        }
        paintContext();
      }
    } finally {
      if (isCurrent()) {
        if (activeRequestId === requestId) {
          activeTurn?.draft.reset();
          activeRequestId = null;
          activeTurn = null;
        }
        preparing = false;
        pendingText = '';
        busy = false;
        stopping = false;
        updateSend();
        if (panel.contains(document.activeElement)) question.focus({ preventScroll: true });
      }
    }
  }

  function cancelAsk() {
    if (stopping || (!busy && !preparing)) return;
    if (preparing) {
      activeTurn?.pendingUser?.remove();
      activeTurn?.turn.remove();
      activeTurn = null;
      activeRequestId = null;
      question.value = pendingText;
      pendingText = '';
      preparing = false;
      busy = false;
      error.textContent = '';
      updateSend();
      paintContext();
      question.focus({ preventScroll: true });
      return;
    }
    const version = generation, requestId = activeRequestId;
    stopping = true;
    updateSend();
    return api.invoke('ai:tutor-cancel').catch(cause => {
      if (version !== generation || requestId !== activeRequestId) return;
      stopping = false; updateSend(); showError(cause);
    });
  }

  const historyPopup = createAiHistoryPopup({
    element: sessionsPop, trigger: sessionsButton,
    load: () => api.invoke('ai:tutor-sessions'),
    isCurrent: () => visible && !!context?.allowed && !!status && !modelPicker.saving && !busy && !preparing && !switchingChat,
    onPick: openSession, onError: showError
  });
  function closeSessions(options) { historyPopup.close(options); }
  async function toggleSessions() {
    modelPicker.close(); closeTools();
    await historyPopup.toggle();
  }

  async function openSession(id) {
    if (!status || !visible || !context?.allowed || modelPicker.saving || busy || preparing || switchingChat || managing) return;
    switchingChat = true;
    updateSend();
    const version = generation;
    try {
      await codeAction;
      if (version !== generation || !visible) return;
      const data = await api.invoke('ai:tutor-chat-open', { id });
      if (version !== generation || !visible) return;
      closeSessions();
      log.replaceChildren();
      for (const message of data.messages || []) appendMessage(message.failed ? 'notice' : message.role, message.content, message.notice, message.entries);
      if (!data.messages?.length) log.append(empty());
      scroll(true);
      paintContext(data.context);
    } finally {
      if (version === generation) { switchingChat = false; updateSend(); if (visible) question.focus({ preventScroll: true }); }
    }
  }

  async function newChat() {
    if (!status || !visible || !context?.allowed || modelPicker.saving || busy || preparing || switchingChat || managing) return;
    switchingChat = true;
    updateSend();
    const version = generation;
    try {
      await codeAction;
      if (version !== generation || !visible) return;
      const result = await api.invoke('ai:tutor-reset');
      if (version !== generation || !visible) return;
      closeSessions();
      log.replaceChildren();
      log.append(empty());
      scroll(true);
      paintContext(result.context);
    } catch (cause) {
      if (version === generation) error.textContent = strip(cause.message);
    } finally {
      if (version === generation) { switchingChat = false; updateSend(); if (visible) question.focus({ preventScroll: true }); }
    }
  }

  function placePanel() {
    if (dockRegistration) {
      dockRegistration.setDocked(docked && dockHost?.isConnected);
      dockRegistration.setVisible(visible, { activate: false });
    } else {
      const host = docked && dockHost?.isConnected ? dockHost : document.body;
      if (panel.parentElement !== host) host.append(panel);
    }
    panel.classList.toggle('is-docked', docked);
    panel.classList.toggle('is-floating', !docked);
    if (docked) {
      panel.style.left = '';
      panel.style.top = '';
      panel.style.right = '';
      panel.style.bottom = '';
    } else if (floatingPosition) {
      applyFloatingPosition();
    }
    const label = docked ? 'Clio 팝업으로 띄우기' : 'Clio를 오른쪽 패널에 고정';
    placement.title = label;
    placement.setAttribute('aria-label', label);
    placement.setAttribute('aria-pressed', String(!docked));
  }

  function applyFloatingPosition() {
    if (!floatingPosition) return;
    const rect = panel.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = Math.max(8, Math.min(floatingPosition.x, globalThis.innerWidth - rect.width - 8));
    const y = Math.max(48, Math.min(floatingPosition.y, globalThis.innerHeight - rect.height - 8));
    floatingPosition = { x, y };
    Object.assign(panel.style, { left: `${x}px`, top: `${y}px`, right: 'auto', bottom: 'auto' });
  }

  function saveFloatingPosition() {
    try { localStorage.setItem(POSITION_KEY, JSON.stringify(floatingPosition)); }
    catch (error) { showError(error); }
  }

  header.title = '끌어서 Clio 창 이동';
  header.addEventListener('pointerdown', event => {
    if (docked || event.button !== 0 || event.target.closest?.('button')) return;
    const rect = panel.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const start = { x: event.clientX, y: event.clientY, left: rect.left, top: rect.top };
    header.setPointerCapture?.(event.pointerId);
    const move = next => {
      const current = panel.getBoundingClientRect();
      floatingPosition = {
        x: Math.max(8, Math.min(start.left + next.clientX - start.x, globalThis.innerWidth - current.width - 8)),
        y: Math.max(48, Math.min(start.top + next.clientY - start.y, globalThis.innerHeight - current.height - 8))
      };
      Object.assign(panel.style, {
        left: `${floatingPosition.x}px`, top: `${floatingPosition.y}px`, right: 'auto', bottom: 'auto'
      });
    };
    const up = () => {
      header.removeEventListener('pointermove', move);
      header.removeEventListener('pointerup', up);
      header.removeEventListener('pointercancel', up);
      header.releasePointerCapture?.(event.pointerId);
      saveFloatingPosition();
    };
    header.addEventListener('pointermove', move);
    header.addEventListener('pointerup', up, { once: true });
    header.addEventListener('pointercancel', up, { once: true });
  });

  const onResize = () => { skillPreview.hide(); if (!docked && visible) applyFloatingPosition(); };
  const outsideSessions = event => {
    if (!sessionsPop.hidden && !sessionsPop.contains(event.target) &&
      event.target !== sessionsButton && !sessionsButton.contains(event.target)) closeSessions();
  };

  function setDocked(value) {
    docked = !!value;
    try { localStorage.setItem('classtime.aiTutor.docked', String(docked)); } catch (error) { showError(error); }
    placePanel();
  }

  function close() {
    if (!visible) return;
    visible = false;
    panel.hidden = true;
    dockRegistration?.setVisible(false);
    consent.hidden = true;
    closeManager();
    closeTools();
    modelPicker.close();
    launcher.classList.remove('is-active');
    launcher.setAttribute('aria-pressed', 'false');
    closeSessions();
    launcher.focus();
  }

  const consentKey = () => `classtime.aiTutor.consentToday.${context?.studentId || 'local'}`;

  function hasConsent() {
    const key = consentKey(), day = today();
    if (acceptedConsent?.key === key && (!acceptedConsent.day || acceptedConsent.day === day)) return true;
    try { return localStorage.getItem(key) === day; } catch { return false; }
  }

  function showConsent() {
    visible = true;
    placePanel();
    panel.hidden = false;
    if (consent.hidden) skipToday.checked = false;
    consent.hidden = false;
    launcher.classList.add('is-active');
    launcher.setAttribute('aria-pressed', 'true');
    acceptConsent.focus();
  }

  async function open() {
    if (preview || !context?.allowed) return;
    if (!hasConsent()) { showConsent(); return; }
    if (visible) { dockRegistration?.setVisible(true); panel.hidden = false; return; }
    await beforeOpen();
    if (preview || !context?.allowed || visible) return;
    if (!hasConsent()) { showConsent(); return; }
    visible = true;
    placePanel();
    panel.hidden = false;
    if (!docked && floatingPosition) applyFloatingPosition();
    launcher.classList.add('is-active');
    launcher.setAttribute('aria-pressed', 'true');
    if (busy || switchingChat) return;
    await load();
  }

  async function acceptAndOpen() {
    if (!visible || consent.hidden || !context?.allowed) return;
    const key = consentKey(), day = skipToday.checked ? today() : null;
    acceptedConsent = { key, day };
    if (day) {
      try { localStorage.setItem(key, day); } catch { /* keep the preference for this app session */ }
    }
    close();
    await open();
  }

  async function toggle() {
    if (visible) close();
    else await open();
  }

  function setContext(problem, { workspaceId, studentId } = {}) {
    const next = problem ? {
      workspaceId, studentId, problemId: problem.id, allowed: problem.aiHelp === true,
      codeTools: !['choice', 'blank', 'short', 'theory'].includes(problem.type)
    } : null;
    const same = context?.workspaceId === next?.workspaceId
      && context?.studentId === next?.studentId
      && context?.problemId === next?.problemId && context?.allowed === next?.allowed && context?.codeTools === next?.codeTools;
    if (same) return;
    const hadContext = !!context;
    const restored = problemDrafts.switch(context, next, preparing ? pendingText : question.value);
    context = next;
    announcement.say();
    closeSessions();
    codeAction = undefined;
    stopping = false;
    question.value = restored;
    switchingChat = false;
    clearGuidance();
    closeManager();
    closeTools();
    codeSelection = null;
    selectionSummary.remove();
    generation++;
    activeTurn?.draft.reset();
    activeRequestId = null;
    activeTurn = null;
    busy = false;
    preparing = false;
    pendingText = '';
    status = null;
    modelPicker.setStatus(null);
    contextUsage = { used: 0, budget: BUDGET };
    paintContext();
    updateSend();
    const enabled = !preview && !!context?.allowed;
    launcher.disabled = !enabled;
    launcher.title = enabled ? NAME : preview
      ? '학생 미리보기에서는 Clio를 사용할 수 없습니다.'
      : '선생님이 Clio를 허용한 문제를 열면 사용할 수 있습니다.';
    if (!enabled) {
      if (visible) close();
      if (hadContext && !preview) api.invoke('ai:tutor-close').catch(showError);
      title.textContent = NAME;
      lesson.textContent = '';
      log.replaceChildren(empty());
      return;
    }
    if (visible) load();
  }

  function attach(ide) {
    ide.titleActions.prepend(launcher);
    dockHost = ide.body;
    dockRegistration = ide.registerAiPanel?.(panel, { onActivate: open }) || null;
    placePanel();
    unsubscribeTutorEvents?.();
    unsubscribeTutorEvents = api.onAiTutorEvent?.(onTutorEvent) || null;
    globalThis.addEventListener?.('resize', onResize);
    globalThis.addEventListener?.('pointerdown', outsideSessions, true);
  }

  function detach() {
    if (visible) close();
    unsubscribeTutorEvents?.();
    unsubscribeTutorEvents = null;
    activeTurn?.draft.reset();
    activeRequestId = null;
    activeTurn = null;
    const hadContext = !!context;
    context = null;
    status = null;
    modelPicker.setStatus(null);
    problemDrafts.clear(); question.value = '';
    codeSelection = null;
    selectionSummary.remove();
    generation++;
    codeAction = undefined;
    busy = false;
    launcher.disabled = true;
    launcher.remove();
    dockRegistration?.detach();
    dockRegistration = null;
    panel.remove();
    dockHost = null;
    globalThis.removeEventListener?.('resize', onResize);
    globalThis.removeEventListener?.('pointerdown', outsideSessions, true);
    if (hadContext && !preview) api.invoke('ai:tutor-close').catch(showError);
  }

  question.addEventListener('input', event => { paintContext(); if (!isAiComposition(event)) paintTools(true); });

  return { launcher, attach, detach, open, toggle, setContext, setCodeSelection };
}

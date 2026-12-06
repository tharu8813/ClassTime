import { el } from './dom.mjs';

export function createAiComposerControls({ leading = [], modelPicker }) {
  const controls = el('div', 'aia-tools');
  controls.append(...leading, modelPicker.element);
  return controls;
}

export function createAiComposer({
  className = '', beforeInput = [], input, status = null, controls, contextMeter, inputHint
}) {
  const classes = ['aia-composer', className].filter(Boolean).join(' ');
  const composer = el('footer', classes);
  composer.append(...beforeInput, input);
  if (inputHint) composer.append(inputHint);
  if (status) composer.append(status);
  if (controls) composer.append(controls);
  if (contextMeter) {
    const details = el('details', 'aia-context-details');
    details.append(el('summary', 'small-muted', 'AI 참고 분량'), contextMeter);
    composer.append(details);
  }
  return composer;
}

export function createAiContextMeter({ title, ariaLabel }) {
  const element = el('div', 'aia-context');
  const fill = el('span', 'aia-context-fill');
  const track = el('span', 'aia-context-track');
  const label = el('span', 'aia-context-label', '0%');
  track.append(fill);
  if (ariaLabel) {
    element.setAttribute('role', 'meter');
    element.setAttribute('aria-label', ariaLabel);
    element.setAttribute('aria-valuemin', '0');
    element.setAttribute('aria-valuemax', '100');
  }
  element.title = title;
  element.append(el('span', 'aia-context-name', '컨텍스트'), track, label);
  return { element, fill, label };
}

/** IME confirmation must never send, stop or select a suggestion. */
export function isAiComposition(event) {
  return event.isComposing === true || event.keyCode === 229;
}

/** Insert @ at the caret without discarding the selected text. */
export function insertAiMention(input) {
  const value = input.value || '';
  const at = input.selectionEnd ?? value.length;
  const before = value.slice(0, at);
  const token = before && !/\s$/.test(before) ? ' @' : '@';
  if (value.length + token.length > input.maxLength && input.maxLength >= 0) return false;
  input.value = before + token + value.slice(at);
  input.focus();
  input.setSelectionRange?.(at + token.length, at + token.length);
  return true;
}

export function aiConnectionLabel(provider, status, model) {
  if (!provider) return '연결 상태 확인 중';
  if (provider.kind === 'local') {
    if (status?.local?.error) return '로컬 실행 오류';
    if (!provider.loggedIn) return '로컬 AI 준비 필요';
    if (Array.isArray(status?.local?.models) && model && !status.local.models.some(item => item.id === model)) return '모델 다운로드 필요';
    return '로컬 모델 준비됨';
  }
  if (!provider.loggedIn) return provider.kind === 'cli' ? 'CLI 준비 필요' : '연결 필요';
  if (globalThis.navigator?.onLine === false) return '오프라인 · 서비스 확인 필요';
  return provider.kind === 'cli' ? 'CLI 감지됨 · 응답 미확인' : '연결됨 · 응답 미확인';
}

/** Present trusted core error messages in a compact, actionable UI. No retries or model changes. */
export function aiFailureInfo(message) {
  const detail = String(message || '').trim();
  if (detail === 'AI 요청을 취소했습니다.') return { kind: 'cancelled', title: '응답을 중지했어요', detail };
  if (/사용량 한도|무료 한도|요청 제한|할당량.*(?:초과|소진)|HTTP 429\b/i.test(detail))
    return { kind: 'quota', title: '사용량 제한에 도달했어요', detail };
  if (/로그인 정보|로그인하지 않았|권한이 없|HTTP (?:401|403)\b/i.test(detail))
    return { kind: 'auth', title: '연결 정보를 확인해 주세요', detail };
  if (/로컬 AI.*실행 중이 아닙니다|모델.*다운로드|모델을 찾을 수 없/i.test(detail))
    return { kind: 'model', title: '모델을 준비해 주세요', detail };
  if (/인터넷 연결|서버 주소|응답 시간이 초과|오프라인/i.test(detail))
    return { kind: 'network', title: '연결 또는 응답 상태를 확인해 주세요', detail };
  return { kind: 'failure', title: '요청을 완료하지 못했어요', detail };
}

export function createAiFailure(message) {
  const info = aiFailureInfo(message);
  const node = el('div', 'aia-error aia-request-failure');
  node.dataset.kind = info.kind;
  node.setAttribute('role', info.kind === 'cancelled' ? 'status' : 'alert');
  node.append(el('strong', '', info.title));
  if (info.detail) node.append(el('p', '', info.detail));
  return node;
}

// Keyboard guidance and a character count near the input limit.
export function createAiInputHint(input, id) {
  const element = el('div', 'aia-input-hint');
  element.id = id;
  const hint = el('span', '', 'Enter 보내기 · Shift+Enter 줄바꿈');
  const count = el('span', 'aia-input-count');
  element.append(hint, count);
  input.setAttribute('aria-describedby', id);
  function paint() {
    const length = (input.value || '').length, max = input.maxLength;
    count.hidden = !(max > 0 && length >= max * 0.8);
    count.textContent = max > 0 ? `${length.toLocaleString()}/${max.toLocaleString()}자` : '';
    count.classList.toggle('is-limit', max > 0 && length >= max);
  }
  paint();
  return { element, paint };
}

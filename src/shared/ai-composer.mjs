import { el } from './dom.mjs';

export function createAiComposerControls({ leading = [], modelPicker }) {
  const controls = el('div', 'aia-tools');
  controls.append(...leading, modelPicker.element);
  return controls;
}

export function createAiComposer({
  className = '', beforeInput = [], input, status = null, controls, contextMeter
}) {
  const classes = ['aia-composer', className].filter(Boolean).join(' ');
  const composer = el('footer', classes);
  composer.append(...beforeInput, input);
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

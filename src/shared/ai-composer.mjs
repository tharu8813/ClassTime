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

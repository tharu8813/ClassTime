// The one confirmation box for both apps (electron/app-dialogs.cjs sends the contents).
import { el, action, createDialog } from './dom.mjs';
import { svgIcon } from './icons.mjs';

const KINDS = Object.freeze({
  info: { icon: 'info', label: '안내' }, question: { icon: 'info', label: '확인' },
  warning: { icon: 'warning', label: '주의' }, error: { icon: 'error', label: '오류' }
});
const DESTRUCTIVE = /삭제|초기화|제거|정리|지우|폐기|되돌리기|저장하지 않고/;

/** Cancel comes first and the main action last, as in every other ClassTime dialog. */
export function buttonOrder({ buttons, cancelId, defaultId }) {
  const rest = buttons.map((_, index) => index).filter(index => index !== cancelId);
  // With several choices the suggested one ends up at the far right.
  if (defaultId !== cancelId) rest.sort((a, b) => Number(a === defaultId) - Number(b === defaultId));
  return buttons.length > 1 ? [cancelId, ...rest] : [0];
}

export function renderMessageBox(host, payload, answer) {
  const kind = KINDS[payload.type] || KINDS.info;
  const dialog = createDialog('profile-dialog message-box', { labelledBy: 'message-box-title' });
  dialog.dataset.kind = payload.type;
  let done = false;
  const order = buttonOrder(payload);
  const finish = response => {
    if (done) return;
    done = true;
    for (const button of dialog.querySelectorAll('button')) button.disabled = true;
    Promise.resolve(answer(response, checkbox?.checked === true)).catch(() => { done = false; for (const button of dialog.querySelectorAll('button')) button.disabled = false; sync(); });
  };
  const head = el('header', 'message-box-head');
  const heading = el('h2', '', payload.message); heading.id = 'message-box-title';
  const mark = el('span', 'message-box-mark'); mark.append(svgIcon(kind.icon)); mark.setAttribute('role', 'img'); mark.setAttribute('aria-label', kind.label);
  head.append(mark, heading);
  dialog.append(head);
  if (payload.detail) {
    const detail = el('p', 'message-box-detail', payload.detail); detail.id = 'message-box-detail';
    detail.tabIndex = -1;
    dialog.setAttribute('aria-describedby', detail.id); dialog.append(detail);
  }
  let checkbox = null;
  if (payload.checkboxLabel) {
    const row = el('label', 'field message-box-check');
    checkbox = el('input'); checkbox.type = 'checkbox'; checkbox.checked = payload.checkboxChecked === true;
    row.append(checkbox, el('span', 'field-label', payload.checkboxLabel)); dialog.append(row);
  }
  const footer = el('footer', 'row-buttons message-box-actions'), controls = new Map();
  order.forEach((index, position) => {
    const main = position === order.length - 1;
    const danger = index !== payload.cancelId && payload.type === 'warning' && DESTRUCTIVE.test(payload.buttons[index]);
    const button = action(payload.buttons[index], () => finish(index), `button ${danger ? 'danger' : main ? 'primary' : index === payload.cancelId ? 'subtle' : ''}`.trim());
    controls.set(index, button); footer.append(button);
  });
  const sync = () => { if (payload.checkboxRequired) for (const [index, button] of controls) if (index !== payload.cancelId) button.disabled = !checkbox.checked; };
  checkbox?.addEventListener('change', sync); sync();
  dialog.append(footer);
  dialog.addEventListener('cancel', event => { event.preventDefault(); finish(payload.cancelId); });
  host.replaceChildren(dialog); dialog.showModal();
  controls.get(payload.defaultId)?.focus();
  return dialog;
}

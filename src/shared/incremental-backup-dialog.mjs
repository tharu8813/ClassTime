import { el, createDialog, closeDialog } from './dom.mjs';

export function chooseIncrementalSnapshot(listing) {
  return new Promise(resolve => {
    const previous = document.activeElement;
    const dialog = createDialog('app-settings-dialog lesson-settings-dialog', { label: '증분 백업 시점 선택' });
    const form = el('form', 'lesson-settings-form');
    const head = el('header', 'add-problem-head'); head.append(el('h2', '', '증분 백업 시점 선택'));
    const body = el('div', 'lesson-settings-body');
    const entries = listing.entries || [], valid = entries.filter(entry => entry.valid);
    body.append(el('p', 'muted', '복원하려는 시점을 선택하세요. 실제 복원 때 전체 블록과 SQLite 무결성을 다시 검사합니다.'));
    const select = el('select', 'field-input');
    select.setAttribute('aria-label', '복원 시점'); select.required = true;
    for (const entry of valid) {
      const option = el('option', '', new Date(entry.createdAt).toLocaleString('ko-KR') + ' · 저장본 ' + entry.revision + ' · ' + (entry.size / 1048576).toFixed(2) + 'MiB');
      option.value = entry.name; select.append(option);
    }
    body.append(select);
    if (entries.length !== valid.length) body.append(el('p', 'field-warning', '손상된 목록 ' + (entries.length - valid.length) + '개는 선택할 수 없습니다.'));
    if (listing.omitted) body.append(el('p', 'small-muted', '최근 500개만 표시합니다. 이전 기록 ' + listing.omitted + '개는 표시하지 않습니다.'));
    if (!valid.length) body.append(el('p', 'field-warning', '복원할 수 있는 백업 목록이 없습니다.'));
    const footer = el('footer', 'lesson-settings-foot');
    const cancel = el('button', 'button subtle', '취소'); cancel.type = 'button';
    const ok = el('button', 'button primary', '복원 위치 선택'); ok.type = 'submit'; ok.disabled = !valid.length;
    footer.append(cancel, ok);
    let done = false;
    const finish = value => { if (done) return; done = true; closeDialog(dialog, previous); resolve(value); };
    cancel.addEventListener('click', () => finish(null));
    dialog.addEventListener('cancel', event => { event.preventDefault(); finish(null); });
    dialog.addEventListener('close', () => finish(null));
    form.addEventListener('submit', event => { event.preventDefault(); if (valid.some(entry => entry.name === select.value)) finish(select.value); });
    form.append(head, body, footer); dialog.append(form); document.body.append(dialog); dialog.showModal();
    (valid.length ? select : cancel).focus();
  });
}

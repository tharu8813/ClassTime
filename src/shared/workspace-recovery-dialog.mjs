import { el, createDialog, closeDialog } from './dom.mjs';
export function chooseLocalBackup(listing) {
  return new Promise(resolve => {
    const previous = document.activeElement;
    const dialog = createDialog('app-settings-dialog lesson-settings-dialog', { label: '자동 백업 및 복구' });
    const form = el('form', 'lesson-settings-form');
    const head = el('header', 'add-problem-head'); head.append(el('h2', '', '자동 백업 및 복구'));
    const body = el('div', 'lesson-settings-body');
    body.append(el('p', 'muted', '원본을 잃었거나 열리지 않을 때 이 PC의 백업을 새 파일로 복원합니다. 원본과 백업을 덮어쓰지 않습니다.'),
      el('p', 'small-muted', '자동 백업은 평문이며 학생·성적 데이터가 포함됩니다. 공유하지 마세요. PC 이동에는 암호화 백업을 권장합니다.'),
      el('p', 'small-muted', '보관 위치: ' + listing.root));
    const entries = listing.entries || [], valid = entries.filter(entry => entry.valid);
    const select = el('select', 'field-input');
    select.setAttribute('aria-label', '복원할 워크스페이스 및 백업 시점'); select.required = true;
    for (const entry of valid) {
      const option = el('option', '', entry.title + ' · ' + new Date(entry.time).toLocaleString('ko-KR') +
        ' · 저장본 ' + entry.revision + ' · ' + (entry.automatic ? '자동' : '보호 사본') + ' · ' + (entry.size / 1048576).toFixed(2) + 'MiB');
      option.value = entry.id; select.append(option);
    }
    if (valid.length) body.append(select, el('p', 'small-muted', '복원할 때 전체 무결성을 검사합니다. 교사 비밀번호가 설정된 백업은 열 때 기존 비밀번호를 요구합니다.'));
    else body.append(el('p', 'muted', '읽을 수 있는 백업이 없습니다. 별도 폴더의 백업 또는 암호화 백업을 확인하세요.'));
    if (entries.length !== valid.length) body.append(el('p', 'field-warning', '열 수 없는 백업 ' + (entries.length - valid.length) + '개는 제외했습니다.'));
    if (listing.omitted) body.append(el('p', 'small-muted', '최근 100개만 표시합니다. 이전 기록은 보관 위치에서 확인할 수 있습니다.'));
    const footer = el('footer', 'lesson-settings-foot');
    const cancel = el('button', 'button subtle', '닫기'); cancel.type = 'button';
    const ok = el('button', 'button primary', '새 파일로 복원'); ok.type = 'submit'; ok.disabled = !valid.length;
    footer.append(cancel, ok);
    let done = false;
    const finish = value => { if (done) return; done = true; closeDialog(dialog, previous); resolve(value); };
    cancel.addEventListener('click', () => finish(null));
    dialog.addEventListener('cancel', event => { event.preventDefault(); finish(null); });
    dialog.addEventListener('close', () => finish(null));
    form.addEventListener('submit', event => { event.preventDefault(); if (valid.some(entry => entry.id === select.value)) finish(select.value); });
    form.append(head, body, footer); dialog.append(form); document.body.append(dialog); dialog.showModal();
    (valid.length ? select : cancel).focus();
  });
}

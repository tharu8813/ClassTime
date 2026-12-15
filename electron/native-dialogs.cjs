'use strict';

function createNativeDialogs(dialog, { title, icon, getFocusedWindow }) {
  function showMessageBox(options, owner = getFocusedWindow()) {
    const styled = { title, noLink: true, ...options };
    if (icon && !styled.icon && !['warning', 'error'].includes(styled.type)) styled.icon = icon;
    return owner ? dialog.showMessageBox(owner, styled) : dialog.showMessageBox(styled);
  }
  return { showMessageBox, confirm: createConfirm(showMessageBox) };
}

/** A yes/no question asked by a page. The page chooses the words; it never receives anything but the answer. */
function createConfirm(showMessageBox) {
  return async function confirm(owner, { message, detail, action, warning }) {
    if (typeof message !== 'string' || !message.trim() || message.length > 500
      || typeof action !== 'string' || !action.trim() || action.length > 40
      || (detail !== undefined && (typeof detail !== 'string' || detail.length > 4000))) {
      throw new Error('확인 창에 표시할 내용이 올바르지 않습니다.');
    }
    const { response } = await showMessageBox({ type: warning ? 'warning' : 'question',
      message, detail, buttons: [action, '취소'], defaultId: 1, cancelId: 1 }, owner);
    return response === 0;
  };
}

async function showSavedFile(dialog, shell, filename, message, nextStep) {
  if (!shell) return;
  const { response } = await dialog.showMessageBox({ type: 'info', message,
    detail: `${filename}\n\n${nextStep}`, buttons: ['폴더 열기', '닫기'], defaultId: 1, cancelId: 1 });
  if (response === 0) shell.showItemInFolder(filename);
}

module.exports = { createNativeDialogs, createConfirm, showSavedFile };

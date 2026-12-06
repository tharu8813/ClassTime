import { el, action, createDialog, closeDialog } from './dom.mjs';

const recoveryText = {
  none: '아직 복구 키가 생성되지 않았습니다. 수업 배포 전이라면 정상입니다.',
  ready: '이 PC에서 기존 학생 파일의 비밀번호 복구 키를 사용할 수 있습니다.',
  unprotected: '이전 형식의 보호되지 않은 복구 키가 있습니다. PC 이전에는 암호화 백업을 사용하세요.',
  unavailable: '현재 Windows 계정에서 복구 키를 열 수 없습니다. 원래 PC 또는 계정에서 암호화 백업을 만드세요.',
  invalid: '복구 키 정보가 손상되었습니다. 원본과 이전 백업을 보관하고 정상 백업을 확인하세요.'
};
export function describeRecoveryStatus(value) { return recoveryText[value] || '복구 키 상태를 확인할 수 없습니다.'; }
export function showTransferDialog(status, inspected = false) {
  return new Promise(resolve => {
    const previous = document.activeElement;
    const dialog = createDialog('app-settings-dialog lesson-settings-dialog', { label: inspected ? '암호화 백업 검사 결과' : 'PC 이전 준비' });
    const head = el('header', 'add-problem-head'); head.append(el('h2', '', inspected ? '암호화 백업 검사 결과' : 'PC 이전 준비'));
    const body = el('div', 'lesson-settings-body');
    body.append(el('h3', '', status.title),
      el('p', '', '저장본 ' + status.revision + ' · 수업 ' + status.lessons + '개 · 학생 ' + status.students + '명 · 제출 ' + status.submissions + '개'));
    if (inspected) {
      body.append(el('p', 'muted', '백업 암호 및 파일 무결성 검사를 통과했습니다. 원본과 현재 작업은 변경하지 않았습니다.'),
        el('p', status.recoveryDestinationReady ? 'muted' : 'field-warning',
          status.recoveryIncluded ? (status.recoveryDestinationReady ? '복구 키가 포함되어 있으며 이 PC의 보호 저장소를 사용할 수 있습니다. 실제 복원 후 상태를 다시 확인하세요.' : '복구 키가 포함되어 있으나 이 PC의 보호 저장소를 사용할 수 없습니다.') : '아직 생성된 복구 키가 없는 백업입니다.'));
    } else {
      body.append(el('p', ['unavailable','invalid','unprotected'].includes(status.recovery) ? 'field-warning' : 'muted', describeRecoveryStatus(status.recovery)),
        el('p', 'small-muted', '1. 암호화 백업을 USB 등 별도 저장장치에 저장하세요.\n2. 백업 검사에서 암호와 수업·학생·제출 개수를 확인하세요.\n3. 새 PC의 ClassTime에서 암호화 백업을 새 파일로 복원하세요.'),
        el('p', 'small-muted', '백업 암호와 선택형 교사 비밀번호는 서로 다릅니다. 백업 암호를 잊으면 복원할 수 없습니다. 이전을 확인하기 전에는 원래 PC의 파일을 지우지 마세요. 실행 환경이나 외부 IDE 설치, 앱 설정은 워크스페이스 백업에 포함되지 않습니다.'));
      if (status.pendingLegacy) body.append(el('p', 'field-warning', '아직 이관되지 않은 성적 DB가 있습니다. 먼저 정상적으로 워크스페이스를 열어 이관하세요.'));
    }
    const footer = el('footer', 'lesson-settings-foot');
    let done = false;
    const finish = value => { if (done) return; done = true; closeDialog(dialog, previous); resolve(value); };
    footer.append(action(inspected ? '확인' : '닫기', () => finish(null), 'button subtle'));
    if (!inspected && !status.pendingLegacy && !['unavailable','invalid'].includes(status.recovery)) footer.append(action('암호화 백업 만들기', () => finish('backup'), 'button primary'));
    dialog.addEventListener('cancel', event => { event.preventDefault(); finish(null); });
    dialog.addEventListener('close', () => finish(null));
    dialog.append(head, body, footer); document.body.append(dialog); dialog.showModal();
  });
}

import { api, el, action, clear } from './dom.mjs';
const LABEL = {mysql:'MySQL',mssql:'SQL Server'};

// Both apps have separate local recovery journals. Never expose proof material or bypass native approval.
export function renderDbRecovery({title='임시 채점 DB 복구 기록', invoke=(channel,payload)=>api.invoke(channel,payload)}={}) {
  const recoverySection = el('section', 'settings-section');
  const recoveryResult = el('div', 'db-messages');
  recoverySection.append(el('h3', '', title),
    el('p', 'small-muted', '비정상 종료 또는 정리 실패 시 남은 세션 기록입니다. 종료된 프로세스와 동일 서버, 소유권 기록을 확인한 뒤 명시적으로 승인한 경우에만 정리합니다.'),
    action('복구 기록 확인', async () => {
      clear(recoveryResult);
      try {
        const records = await invoke('db:recovery-records');
        if (!records.length) recoveryResult.append(el('p', 'small-muted', '남은 기록이 없습니다.'));
        for (const record of records) {
          const state = { planned: '생성 예정', creating: '생성 중', owned: '소유권 기록 완료', review: '검토 필요' }[record.state];
          const owner = { running: '프로세스 실행 중 또는 PID 재사용', stopped: '프로세스 종료', unknown: '프로세스 상태 확인 불가' }[record.owner];
          const row = el('div', 'test-card');
          row.append(el('p', 'small-muted', LABEL[record.engine] + ' · ' + record.name + ' · ' + state + ' · ' + owner + ' · ' + new Date(record.updatedAt).toLocaleString('ko-KR')));
          if (!record.verifiable) row.append(el('p', 'small-muted', '소유권 증빙이 없는 이전 기록입니다. 자동 정리하지 않습니다.'));
          if (record.owner === 'stopped' && record.verifiable) {
            const status = el('p', 'small-muted'); status.setAttribute('role','status');
            const button = action('소유권 확인 및 정리', async () => {
              button.disabled = true;
              try {
                const result = await invoke('db:recover-session', { name:record.name });
                const messages = { cleaned:'임시 DB와 복구 기록을 정리했습니다.', 'record-cleared':'이미 DB가 없어 기록만 정리했습니다.', canceled:'취소했습니다.', unverified:'현재 DB의 소유권을 확인할 수 없어 보존했습니다.', 'different-server':'기록과 현재 서버가 달라 보존했습니다.', 'active-or-unknown':'프로세스 상태가 확실하지 않아 보존했습니다.', 'record-changed':'기록이 변경되어 정리하지 않았습니다.', 'cleanup-failed':'DB 정리 실패. 기록을 보존했습니다.', invalid:'복구 기록을 찾지 못했습니다.' };
                status.textContent = messages[result.status] || '복구 상태를 확인할 수 없습니다.';
                if (['cleaned','record-cleared'].includes(result.status)) return;
              } catch (error) { status.textContent = error.message; }
              button.disabled = false;
            }, 'button subtle');
            row.append(button,status);
          }
          recoveryResult.append(row);
        }
      } catch (error) { recoveryResult.append(el('p', 'warning-note', error.message)); }
    }, 'button subtle'), recoveryResult);
  return recoverySection;
}

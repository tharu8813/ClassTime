import { api, el, action, toast } from './dom.mjs';

const strip = message => String(message || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = n / 1024, index = 0;
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index++; }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}
function formatTime(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const total = Math.round(ms / 1000);
  return total < 60 ? `${total}초` : `${Math.floor(total / 60)}분 ${total % 60}초`;
}

/** 앱 설정 > 업데이트: version, channel and the automatic install preferences (docs/AI_UPDATE_ROADMAP.md). */
export function renderUpdateSettings(host, { onError = error => toast(strip(error.message), 'error') } = {}) {
  const info = el('div', 'settings-card'), box = el('div', 'settings-card');
  host.append(info, box);
  let state = null, busy = false;

  const statusText = value => {
    if (!value) return '업데이트 정보를 불러오는 중…';
    if (value.installing) return '작업을 저장하고 설치 프로그램을 시작하는 중…';
    switch (value.status) {
      case 'checking': return '새 버전을 확인하는 중…';
      case 'up-to-date': return '최신 버전을 쓰고 있습니다.';
      case 'available': return value.latest ? `새 버전 ${value.latest}이 있습니다.${value.size ? ` (${formatBytes(value.size)})` : ''}` : '새 버전이 있습니다.';
      case 'downloading': return `새 버전 ${value.latest || ''} 내려받는 중 ${Number(value.percent) || 0}%`;
      case 'ready': return `새 버전 ${value.latest || ''} 설치 준비가 끝났습니다.`;
      case 'installing': return '설치를 준비했습니다. 곧 프로그램이 다시 시작됩니다.';
      case 'error': return value.error || '업데이트를 확인하지 못했습니다.';
      default: return value.latest ? `새 버전 ${value.latest}이 있습니다.` : '아직 확인하지 않았습니다.';
    }
  };

  const paint = next => {
    if (next !== undefined) state = next;
    const value = state || {};
    busy = !!value.installing;
    info.replaceChildren(el('h4', 'settings-card-title', 'ClassTime 업데이트'));
    if (value.supported === false) {
      info.append(el('p', 'small-muted', '이 빌드에서는 자동 업데이트를 사용할 수 없습니다. 패키지로 설치한 Windows x64 앱에서 사용할 수 있습니다.'));
      box.replaceChildren();
      return;
    }
    const version = el('dl', 'settings-info');
    const add = (label, text) => { version.append(el('dt', '', label), el('dd', '', text)); };
    add('현재 버전', value.current || '알 수 없음');
    add('최신 버전', value.latest || (value.status === 'up-to-date' ? value.current || '최신' : '확인 전'));
    add('업데이트 채널', value.channel === 'beta' ? '베타 (미리 보기)' : '안정 (권장)');
    if (value.checkedAt) add('마지막 확인', new Date(value.checkedAt).toLocaleString('ko-KR'));
    add('상태', statusText(value));
    info.append(version);

    if (value.status === 'downloading') {
      const bar = el('div', 'ai-progress'), fill = el('span', 'ai-progress-fill');
      fill.style?.setProperty?.('width', `${Math.max(0, Math.min(100, Number(value.percent) || 0))}%`);
      bar.append(fill);
      const detail = [value.size ? `${formatBytes(value.received || 0)} / ${formatBytes(value.size)}` : '', value.bytesPerSecond ? `${formatBytes(value.bytesPerSecond)}/s` : '', value.remainingMs ? `약 ${formatTime(value.remainingMs)} 남음` : ''].filter(Boolean).join(' · ');
      info.append(bar, el('p', 'small-muted', detail || '내려받는 중입니다.'), action('다운로드 취소', () => run(() => api.invoke('app-update:cancel-download')), 'button subtle compact', 'close'));
    } else if (value.status === 'available' && value.latest) {
      info.append(action(`업데이트 다운로드 (${value.latest})`, () => run(() => api.invoke('app-update:download')), 'button primary compact', 'download'));
    } else if (value.status === 'ready') {
      info.append(action('지금 업데이트 설치', () => run(() => api.invoke('app-update:install')), 'button primary compact', 'download'));
    }
    const actions = el('div', 'row-buttons');
    actions.append(action(value.status === 'checking' ? '확인 중…' : '지금 확인', () => run(() => api.invoke('app-update:check')), 'button subtle compact', 'refresh'),
      action('캐시 정리', () => run(() => api.invoke('app-update:clear-cache')), 'button subtle compact', 'trash'));
    info.append(actions);

    if (value.notes) {
      const details = el('details', 'settings-changelog');
      details.append(el('summary', '', '이 버전의 변경 사항'), el('pre', 'ai-proposal-text', value.notes));
      info.append(details);
    }

    box.replaceChildren(el('h4', 'settings-card-title', '업데이트 동작'));
    const settings = value.settings || {};
    const toggle = (label, hint, key, checked) => {
      const line = el('label', 'settings-row'), text = el('span', 'settings-row-text');
      text.append(el('span', 'settings-row-label', label), el('span', 'settings-row-hint', hint));
      const input = el('input'); input.type = 'checkbox'; input.checked = checked !== false;
      input.addEventListener('change', () => save({ [key]: input.checked }));
      line.append(text, input);
      box.append(line);
    };
    const channel = el('select', 'field-input');
    for (const [id, label] of [['stable', '안정 (권장)'], ['beta', '베타 (미리 보기)']]) { const option = el('option', '', label); option.value = id; channel.append(option); }
    channel.value = settings.channel === 'beta' ? 'beta' : 'stable';
    channel.addEventListener('change', () => save({ channel: channel.value }));
    const channelRow = el('label', 'settings-row'), channelText = el('span', 'settings-row-text');
    channelText.append(el('span', 'settings-row-label', '업데이트 채널'), el('span', 'settings-row-hint', '베타는 새 기능을 먼저 받지만 문제가 있을 수 있습니다.'));
    channelRow.append(channelText, channel); box.append(channelRow);
    toggle('자동으로 확인', '앱을 열 때와 한 시간마다 새 버전을 확인합니다.', 'autoCheck', settings.autoCheck);
    toggle('자동으로 다운로드', '새 버전이 있으면 백그라운드에서 내려받고 상단에 진행률을 표시합니다.', 'autoDownload', settings.autoDownload);
    toggle('종료할 때 설치', '업데이트가 준비되면 앱을 닫을 때 자동으로 설치합니다.', 'installOnQuit', settings.installOnQuit);
    toggle('설치 후 자동으로 다시 실행', '설치가 끝나면 ClassTime을 다시 엽니다.', 'relaunchAfterInstall', settings.relaunchAfterInstall);
    box.append(el('p', 'small-muted', '업데이트해도 사용자 설정, 인증 정보, 수업·워크스페이스 파일, 코드 기록, 로컬 AI 모델과 실행 환경은 보존됩니다. 설치 전에 작업을 저장하고 설치 파일의 SHA-256을 다시 확인합니다.'));
  };

  async function save(patch) {
    try {
      await api.invoke('app-update:settings', patch);
      toast('업데이트 설정을 저장했습니다.', 'success');
    } catch (error) { onError(error); }
  }
  async function run(task) {
    if (busy) return;
    busy = true;
    try { await task(); }
    catch (error) { onError(error); }
    finally { busy = false; }
  }

  const stop = api.onAppUpdate?.(next => paint(next));
  api.invoke('app-update:status').then(paint).catch(error => { info.append(el('p', 'warning-note', strip(error.message))); });
  return () => stop?.();
}

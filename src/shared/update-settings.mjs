import { api, el, action, confirmAction, toast } from './dom.mjs';
import { downloadDetails, updatePercent } from './app-update.mjs';
import { skeletonText } from './skeleton.mjs';

const strip = message => String(message || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function renderUpdateSettings(host, { onError = error => toast(strip(error.message), 'error') } = {}) {
  const info = el('div', 'settings-card update-overview');
  const options = el('div', 'settings-card update-options');
  const heading = el('h4', 'settings-card-title', '프로그램 버전');
  const versions = el('dl', 'update-versions');
  const version = label => {
    const group = el('div');
    const value = el('dd', '', '—');
    group.append(el('dt', '', label), value);
    versions.append(group);
    return value;
  };
  const current = version('현재 버전'), latest = version('최신 버전');
  const status = el('p', 'update-status');
  status.append(skeletonText('업데이트 정보를 불러오는 중…', 'long'));
  status.setAttribute('role', 'status');
  const transfer = el('div', 'update-transfer');
  const progress = el('progress', 'update-meter'), detail = el('span', 'small-muted');
  progress.max = 100;
  progress.setAttribute('aria-label', '업데이트 다운로드 진행률');
  transfer.append(progress, detail);
  transfer.hidden = true;

  let state, pending = false, saving = false, disposed = false, received = false, cancelPending = false, cancelRequested = false, statusRequest = 0;
  const actions = el('div', 'row-buttons');
  const primary = action('', () => run({
    downloading: 'app-update:cancel-download', ready: 'app-update:install',
    available: 'app-update:download', error: 'app-update:retry'
  }[state?.status]), 'button primary compact');
  const check = action('업데이트 확인', () => run('app-update:check'), 'button subtle compact', 'refresh');
  const retryStatus = action('업데이트 정보 다시 불러오기', () => reloadStatus(), 'button subtle compact', 'refresh');
  retryStatus.hidden = true;
  actions.append(primary, check);
  actions.hidden = true;

  const notes = el('details', 'settings-changelog'), changes = el('pre', 'update-changes');
  notes.append(el('summary', '', '변경 사항'), changes);
  notes.hidden = true;
  const checked = el('p', 'small-muted');
  info.append(heading, versions, status, transfer, actions, retryStatus, checked, notes);
  const cache = el('div', 'settings-card update-options');
  const clear = action('캐시 정리', async () => {
    if (await confirmAction('업데이트 다운로드 캐시를 정리할까요?', '캐시 정리', {
      detail: '받아 둔 설치 파일을 지웁니다. 다음 업데이트 때 다시 내려받습니다.'
    })) await run('app-update:clear-cache');
  }, 'button subtle compact', 'trash');
  cache.append(el('h4', 'settings-card-title', '다운로드 캐시'),
    el('p', 'small-muted', '캐시에 저장된 설치 파일을 정리할 수 있습니다.'), clear);
  host.append(info, options, cache);
  options.hidden = cache.hidden = true;
  options.append(el('h4', 'settings-card-title', '업데이트 설정'), el('p', 'small-muted', '변경 즉시 적용됩니다.'));

  const fields = {};
  const row = (label, hint, key, input) => {
    const line = el('label', 'settings-row'), text = el('span', 'settings-row-text');
    text.append(el('span', 'settings-row-label', label), el('span', 'settings-row-hint', hint));
    line.append(text, input);
    options.append(line);
    fields[key] = input;
    input.addEventListener('change', () => save({ [key]: input.type === 'checkbox' ? input.checked : input.value }));
  };
  const channel = el('select', 'field-input');
  for (const [id, label] of [['stable', '안정 (권장)'], ['beta', '베타 (미리 보기)']]) {
    const item = el('option', '', label);
    item.value = id;
    channel.append(item);
  }
  row('업데이트 채널', '베타 버전에는 아직 해결되지 않은 문제가 있을 수 있습니다.', 'channel', channel);
  for (const [key, label, hint] of [
    ['autoCheck', '자동으로 확인', '앱을 열 때와 한 시간마다 새 버전을 확인합니다.'],
    ['autoDownload', '자동으로 다운로드', '확인한 새 버전을 백그라운드에서 내려받습니다.'],
    ['installOnQuit', '종료할 때 설치', '다운로드가 끝나면 앱을 닫을 때 설치합니다.'],
    ['relaunchAfterInstall', '설치 후 다시 열기', '설치를 마치면 ClassTime을 다시 실행합니다.']
  ]) {
    const input = el('input', 'settings-switch');
    input.type = 'checkbox';
    row(label, hint, key, input);
  }

  function paint(next = state) {
    if (disposed || !next) return;
    state = next;
    const supported = next.supported !== false;
    const phase = next.installing ? 'installing' : next.status;
    const downloading = phase === 'downloading';
    if (!downloading) cancelRequested = false;
    const locked = ['checking', 'downloading', 'installing'].includes(phase);
    current.textContent = next.current || '—';
    latest.textContent = next.latest || (phase === 'up-to-date' ? next.current : '확인 전');
    retryStatus.hidden = true;
    const message = (cancelPending || cancelRequested) && downloading ? '다운로드 취소를 요청했습니다. 상태를 확인하고 있습니다.' : !supported ? '업데이트는 설치된 Windows x64 앱에서 사용할 수 있습니다.' : ({
      checking: '새 버전을 확인하고 있습니다.',
      'up-to-date': '최신 버전입니다.',
      available: '다운로드할 새 버전이 있습니다.',
      downloading: '새 버전을 다운로드하고 있습니다.',
      ready: '설치 준비가 끝났습니다. 설치 전에 작업을 저장합니다.',
      installing: '업데이트를 설치하고 있습니다.',
      error: `${strip(next.error) || '업데이트 작업을 완료하지 못했습니다.'} 인터넷 연결과 오류 내용을 확인한 뒤 다시 시도하세요.`
    }[phase] || '아직 업데이트를 확인하지 않았습니다.');
    if (status.textContent !== message) status.textContent = message;
    status.classList.toggle('update-error', phase === 'error');
    transfer.hidden = !downloading;
    if (downloading) {
      progress.value = updatePercent(next);
      detail.textContent = downloadDetails(next);
    }
    const label = { downloading: '다운로드 취소', available: '다운로드', ready: '업데이트 설치', error: '다시 시도' }[phase];
    primary.hidden = !label;
    if (primary.textContent !== label) primary.textContent = label || '';
    // Automatic check waits for its download. Keep cancellation available throughout that request.
    primary.disabled = cancelPending || cancelRequested || (pending && !downloading);
    check.disabled = clear.disabled = pending || locked;
    actions.hidden = options.hidden = cache.hidden = !supported;
    checked.textContent = next.checkedAt ? `마지막 확인 ${new Date(next.checkedAt).toLocaleString('ko-KR')}` : '';
    if (changes.textContent !== (next.notes || '')) changes.textContent = next.notes || '';
    notes.hidden = !next.notes;
    for (const [key, field] of Object.entries(fields)) {
      field.disabled = saving || phase === 'installing' || (key === 'channel' && locked);
      if (saving) continue;
      if (field.type === 'checkbox') field.checked = next.settings?.[key] === true;
      else field.value = next.settings?.[key] || 'stable';
    }
  }

  async function save(patch) {
    if (saving || disposed || !state) return;
    saving = true;
    paint();
    try {
      const settings = await api.invoke('app-update:settings', patch);
      if (settings) state = { ...state, settings };
    } catch (error) { onError(error); }
    finally { saving = false; paint(); }
  }
  async function run(channel) {
    if (!channel) return;
    if (channel === 'app-update:cancel-download') {
      if (cancelPending || cancelRequested || state?.status !== 'downloading') return;
      cancelPending = cancelRequested = true; paint();
      try {
        if (!await api.invoke(channel)) { cancelRequested = false; await reloadStatus(); }
      } catch (error) { cancelRequested = false; onError(error); }
      finally { cancelPending = false; paint(); }
      return;
    }
    if (pending) return;
    pending = true;
    paint();
    try { await api.invoke(channel); }
    catch (error) { if (state?.status !== 'error') onError(error); }
    finally { pending = false; paint(); }
  }

  async function reloadStatus() {
    const request = ++statusRequest;
    received = false;
    retryStatus.hidden = true;
    status.replaceChildren(skeletonText('업데이트 정보를 불러오는 중…', 'long'));
    try {
      const next = await api.invoke('app-update:status');
      if (disposed || request !== statusRequest || received) return;
      if (!next) throw new Error('업데이트 정보가 없습니다.');
      paint(next);
    } catch (error) {
      if (!disposed && request === statusRequest && !received) {
        status.textContent = `업데이트 정보를 불러오지 못했습니다: ${strip(error.message)}`;
        retryStatus.hidden = false;
      }
    }
  }
  const stop = api.onAppUpdate?.(next => { received = true; paint(next); });
  reloadStatus();
  return () => { disposed = true; stop?.(); };
}

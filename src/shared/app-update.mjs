import { action, api, el } from './dom.mjs';

// Title-bar update control (docs/AI_UPDATE_ROADMAP.md): download progress with size / speed / time left, cancel,
// retry, then the install button. The settings card owns the preferences; this only shows the current update.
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
  if (total < 60) return `${total}초`;
  const minutes = Math.floor(total / 60);
  return minutes < 60 ? `${minutes}분 ${total % 60}초` : `${Math.floor(minutes / 60)}시간 ${minutes % 60}분`;
}

export const updatePercent = state => Math.max(0, Math.min(100, Number(state?.percent) || 0));
export function downloadDetails(state) {
  const left = formatTime(state.remainingMs);
  return [
    `${updatePercent(state)}%`,
    state.size ? `${formatBytes(state.received || 0)} / ${formatBytes(state.size)}` : '',
    state.bytesPerSecond ? `${formatBytes(state.bytesPerSecond)}/s` : '',
    left ? `약 ${left} 남음` : ''
  ].filter(Boolean).join(' · ');
}

export function mountAppUpdateButton(host) {
  if (!api.onAppUpdate) return () => {};
  const wrap = el('div', 'app-update');
  let current = null;
  const button = action('업데이트', async () => {
    if (button.hidden || button.disabled) return;
    button.disabled = true;
    try {
      if (current?.status === 'available') await api.invoke('app-update:download');
      else await api.invoke('app-update:install');
    } finally { button.disabled = false; }
  }, 'button primary compact app-update-button');
  const cancel = action('취소', async () => {
    if (cancel.disabled) return;
    cancel.disabled = true;
    try {
      await api.invoke('app-update:cancel-download');
    } finally { cancel.disabled = false; }
  }, 'button subtle compact app-update-cancel');
  const retry = action('다시 시도', async () => {
    retry.disabled = true;
    try { await api.invoke('app-update:retry'); } finally { retry.disabled = false; }
  }, 'button subtle compact app-update-retry');
  const bar = el('div', 'app-update-progress'), fill = el('span', 'app-update-progress-fill');
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-label', '업데이트 다운로드');
  bar.append(fill);
  const text = el('span', 'app-update-progress-text');
  bar.hidden = text.hidden = cancel.hidden = retry.hidden = true;
  button.hidden = true;
  const shell = el('div', 'app-update-shell');
  const meter = el('div', 'app-update-meter');
  meter.append(text, bar);
  shell.append(meter, cancel, retry, button);
  wrap.append(shell);
  host.prepend(wrap);

  const hideActions = () => { cancel.hidden = retry.hidden = true; };
  const paint = state => {
    current = state || null;
    const version = state?.latest || state?.version || null;
    const status = state?.status || (version ? 'ready' : 'idle');
    const percent = updatePercent(state);
    hideActions();
    button.disabled = false;
    button.title = '';
    button.removeAttribute('aria-label');
    if (!state?.supported && state) { wrap.hidden = true; return; }
    wrap.hidden = false;
    if (state?.installing) {
      button.hidden = false; button.textContent = '설치 준비 중…'; button.disabled = true;
      text.hidden = false; text.textContent = '작업을 저장하고 설치 프로그램을 시작합니다…';
      bar.hidden = true;
      return;
    }
    if (status === 'downloading') {
      button.hidden = true; bar.hidden = false; text.hidden = false; cancel.hidden = false;
      fill.style?.setProperty?.('width', `${percent}%`);
      text.textContent = downloadDetails(state);
      text.title = `ClassTime ${version || ''} 다운로드 · ${text.textContent}`;
      bar.setAttribute('aria-valuenow', percent);
      bar.setAttribute('aria-valuetext', text.textContent);
      return;
    }
    bar.hidden = true;
    if (status === 'available' && version) {
      button.hidden = false; button.textContent = `업데이트 받기 (${version})`;
      text.hidden = true;
      return;
    }
    if (status === 'checking') {
      button.hidden = true; text.hidden = false; text.textContent = '업데이트 확인 중…';
      return;
    }
    if (status === 'error' || state?.error) {
      button.hidden = true; text.hidden = false; text.textContent = '업데이트 실패';
      text.title = state.error || '업데이트를 확인하지 못했습니다.';
      retry.hidden = false;
      return;
    }
    if (status === 'ready' && version) {
      button.hidden = false; button.textContent = '지금 업데이트';
      button.title = `ClassTime ${version} 설치`;
      button.setAttribute?.('aria-label', `ClassTime ${version} 업데이트 설치`);
      text.hidden = true;
      return;
    }
    button.hidden = true;
    text.hidden = true;
    button.title = '';
  };
  let received = false, disposed = false;
  const unsubscribe = api.onAppUpdate(state => { received = true; paint(state); });
  api.invoke('app-update:status').then(state => { if (!received && !disposed) paint(state); }).catch(() => {});
  return () => { disposed = true; unsubscribe(); };
}

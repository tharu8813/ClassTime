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
      if (current?.installing) await api.invoke('app-update:install-cancel');
      else await api.invoke('app-update:cancel-download');
    } finally { cancel.disabled = false; }
  }, 'button subtle compact app-update-cancel');
  const retry = action('다시 시도', async () => {
    retry.disabled = true;
    try { await api.invoke('app-update:retry'); } finally { retry.disabled = false; }
  }, 'button subtle compact app-update-retry');
  const bar = el('div', 'app-update-progress'), fill = el('span', 'app-update-progress-fill');
  bar.append(fill);
  const text = el('span', 'app-update-progress-text');
  bar.hidden = text.hidden = cancel.hidden = retry.hidden = true;
  button.hidden = true;
  const shell = el('div', 'app-update-shell');
  shell.append(text, bar, cancel, retry, button);
  wrap.append(shell);
  host.prepend(wrap);

  const hideActions = () => { cancel.hidden = retry.hidden = true; };
  const paint = state => {
    current = state || null;
    const version = state?.latest || state?.version || null;
    const status = state?.status || (version ? 'ready' : 'idle');
    const percent = Number.isFinite(Number(state?.percent)) ? Math.max(0, Math.min(100, Number(state.percent))) : 0;
    hideActions();
    button.disabled = false;
    if (!state?.supported && state) { wrap.hidden = true; return; }
    wrap.hidden = false;
    if (state?.installing) {
      button.hidden = false; button.textContent = '설치 준비 중…'; button.disabled = true;
      text.hidden = false; text.textContent = '작업을 저장하고 설치 프로그램을 시작합니다…';
      bar.hidden = true; cancel.hidden = false;
      return;
    }
    if (status === 'downloading') {
      button.hidden = true; bar.hidden = false; text.hidden = false; cancel.hidden = false;
      fill.style?.setProperty?.('width', `${percent}%`);
      const speed = formatBytes(state.bytesPerSecond || 0);
      const left = formatTime(state.remainingMs);
      text.textContent = `업데이트 ${version || ''} 내려받는 중 ${percent}% · ${formatBytes(state.received || 0)} / ${formatBytes(state.size || 0)}${speed !== '0 B' ? ` · ${speed}/s` : ''}${left ? ` · 약 ${left} 남음` : ''}`;
      return;
    }
    if (status === 'available' && version) {
      button.hidden = false; button.textContent = `업데이트 받기 (${version})`;
      text.hidden = false; text.textContent = `새 버전 ${version}이 있습니다.${state.size ? ` (${formatBytes(state.size)})` : ''}`;
      return;
    }
    if (status === 'checking') {
      button.hidden = true; text.hidden = false; text.textContent = '업데이트 확인 중…';
      return;
    }
    if (status === 'error' || state?.error) {
      button.hidden = true; text.hidden = false; text.textContent = state.error || '업데이트를 확인하지 못했습니다.';
      retry.hidden = false;
      return;
    }
    if (status === 'ready' && version) {
      button.hidden = false; button.textContent = '지금 업데이트';
      button.title = `ClassTime ${version} 설치`;
      button.setAttribute?.('aria-label', `ClassTime ${version} 업데이트 설치`);
      text.hidden = false; text.textContent = `새 버전 ${version} 준비됨 · 누르면 저장 후 설치합니다.`;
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

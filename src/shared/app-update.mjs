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

// Steps ClassTime performs before Inno Setup's own progress window takes over (electron/app-update.cjs INSTALL_STAGES).
const INSTALL_STAGE_TEXT = {
  preparing: '업데이트 설치 준비 중…',
  saving: '현재 작업 저장 중…',
  verifying: '설치 파일 무결성 확인 중…',
  closing: 'ClassTime을 종료하고 설치 진행 창을 엽니다…'
};
export const installStageText = stage => INSTALL_STAGE_TEXT[stage] || INSTALL_STAGE_TEXT.preparing;

export function mountAppUpdateButton(host) {
  if (!api.onAppUpdate) return () => {};
  const wrap = el('div', 'app-update');
  let current = null, pending = false, cancelPending = false, cancelRequested = false, actionError = '', statusFailed = false;
  let received = false, disposed = false;
  const button = action('업데이트', () => run(current?.status === 'available' ? 'app-update:download' : 'app-update:install', button), 'button primary compact app-update-button');
  const cancel = action('취소', async () => {
    if (disposed || cancel.hidden || cancel.disabled || cancelPending || cancelRequested) return;
    cancelPending = true; actionError = ''; paint(current);
    try {
      const accepted = await api.invoke('app-update:cancel-download');
      cancelRequested = accepted === true && current?.status === 'downloading';
      if (accepted === false && current?.status === 'downloading') actionError = '취소할 다운로드가 없거나 이미 종료되었습니다.';
    } catch (error) { actionError = describeError(error); }
    finally { cancelPending = false; paint(current); }
  }, 'button subtle compact app-update-cancel');
  const retry = action('다시 시도', () => run(statusFailed ? 'app-update:status' : 'app-update:retry', retry), 'button subtle compact app-update-retry');
  const describeError = error => String(error?.message || error || '업데이트 요청을 완료하지 못했습니다.').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  async function run(channel, control) {
    if (disposed || pending || control.hidden || control.disabled) return;
    pending = true; actionError = ''; paint(current);
    try {
      if (channel === 'app-update:status') {
        const next = await api.invoke(channel);
        if (!received && !disposed) {
          if (!next) throw new Error('업데이트 정보가 없습니다.');
          statusFailed = false;
          paint(next);
        }
      } else await api.invoke(channel);
    } catch (error) { actionError = describeError(error); }
    finally { pending = false; paint(current); }
  }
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
    if (disposed) return;
    current = state || null;
    const version = state?.latest || state?.version || null;
    const status = state?.status || (version ? 'ready' : 'idle');
    const percent = updatePercent(state);
    hideActions();
    if (status !== 'downloading') cancelRequested = false;
    button.disabled = pending;
    cancel.disabled = cancelPending || cancelRequested;
    retry.disabled = pending;
    button.title = '';
    button.removeAttribute?.('aria-label');
    if (state?.supported === false) { wrap.hidden = true; return; }
    wrap.hidden = false;
    if (statusFailed && !state) {
      button.hidden = true; bar.hidden = true; text.hidden = false; retry.hidden = false;
      text.textContent = '업데이트 정보 확인 실패';
      text.title = actionError || '업데이트 상태를 다시 확인해 주세요.';
      return;
    }
    if (state?.installing) {
      button.hidden = false; button.textContent = '설치 준비 중…'; button.disabled = true;
      text.hidden = false; text.textContent = installStageText(state.installStage);
      text.title = '설치가 시작되면 ClassTime이 닫히고 설치 진행 창이 표시됩니다.';
      // No measurable percentage exists for these steps: an indeterminate bar, never a made-up value.
      bar.hidden = false; bar.classList?.add('is-indeterminate');
      bar.removeAttribute?.('aria-valuenow');
      bar.setAttribute('aria-label', '업데이트 설치 준비');
      bar.setAttribute('aria-valuetext', text.textContent);
      fill.style?.removeProperty?.('width');
      return;
    }
    bar.classList?.remove('is-indeterminate');
    bar.setAttribute('aria-label', '업데이트 다운로드');
    if (status === 'downloading') {
      button.hidden = true; bar.hidden = false; text.hidden = false; cancel.hidden = false;
      fill.style?.setProperty?.('width', `${percent}%`);
      const detail = downloadDetails(state);
      text.textContent = cancelPending || cancelRequested ? '다운로드 취소 요청 중…' : actionError ? '다운로드 취소 실패' : detail;
      text.title = actionError || `ClassTime ${version || ''} 다운로드 · ${detail}`;
      bar.setAttribute('aria-valuenow', percent);
      bar.setAttribute('aria-valuetext', detail);
      return;
    }
    bar.hidden = true;
    if (status === 'available' && version) {
      button.hidden = false; button.textContent = `업데이트 받기 (${version})`;
      text.hidden = !actionError;
      if (actionError) { text.textContent = '업데이트 요청 실패'; text.title = actionError; }
      return;
    }
    if (status === 'checking') {
      button.hidden = true; text.hidden = false; text.textContent = '업데이트 확인 중…';
      return;
    }
    if (status === 'error' || state?.error) {
      button.hidden = true; text.hidden = false; text.textContent = '업데이트 실패';
      text.title = actionError || state.error || '업데이트를 확인하지 못했습니다.';
      retry.hidden = false;
      return;
    }
    if (status === 'ready' && version) {
      button.hidden = false; button.textContent = '지금 업데이트';
      button.title = `ClassTime ${version} 설치`;
      button.setAttribute?.('aria-label', `ClassTime ${version} 업데이트 설치`);
      text.hidden = !actionError;
      if (actionError) { text.textContent = '업데이트 설치 요청 실패'; text.title = actionError; }
      return;
    }
    button.hidden = true;
    text.hidden = true;
    button.title = '';
  };
  const unsubscribe = api.onAppUpdate(state => {
    if (disposed) return;
    received = true; statusFailed = false;
    if (current?.status !== state?.status) actionError = '';
    paint(state);
  });
  api.invoke('app-update:status').then(state => { if (!received && !disposed) paint(state); }).catch(error => {
    if (received || disposed) return;
    statusFailed = true; actionError = describeError(error); paint(null);
  });
  return () => { disposed = true; unsubscribe?.(); };
}

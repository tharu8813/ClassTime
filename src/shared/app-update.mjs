import { action, api } from './dom.mjs';

export function mountAppUpdateButton(host) {
  if (!api.onAppUpdate) return () => {};
  const button = action('업데이트', async () => {
    if (button.hidden || button.disabled) return;
    button.disabled = true;
    try { await api.invoke('app-update:install'); }
    finally { button.disabled = false; }
  }, 'button primary compact app-update-button');
  button.hidden = true;
  host.prepend(button);
  const paint = state => {
    button.hidden = !state?.version;
    button.title = state?.version ? `ClassTime ${state.version} 설치` : '';
    button.setAttribute?.('aria-label', state?.version ? `ClassTime ${state.version} 업데이트 설치` : '업데이트');
  };
  let received = false, disposed = false;
  const unsubscribe = api.onAppUpdate(state => { received = true; paint(state); });
  api.invoke('app-update:status').then(state => { if (!received && !disposed) paint(state); }).catch(() => {});
  return () => { disposed = true; unsubscribe(); };
}

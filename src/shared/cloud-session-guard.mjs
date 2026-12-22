// Shared watch over the online account while Student or Editor works on an online lecture.
// The main process ends the session when the server says so (sign-out on all devices, password change,
// suspended account) and only broadcasts the new public state. This module turns those state changes into
// one clear reaction per change instead of a stream of failed-save toasts:
//   - 'revoked'  : signed out with a reason (not by this user here). Work stays on this PC; ask to sign in again.
//   - 'signedOut': this user signed out here. No notice.
//   - 'switched' : another account is now signed in. The open online lecture belongs to the old one.
//   - 'resumed'  : the same account signed in again after a 'revoked'. Saving can continue.
// It also asks the main process to re-check the session when the window comes back to the front
// (throttled there and here), so a session ended on another device is noticed before the next save fails.
import { api, confirmAction } from './dom.mjs';
import { openLoginScreen } from './login-screen.mjs';

export const FOCUS_CHECK_INTERVAL_MS = 60_000;

const keyOf = account => (account?.signedIn ? String(account.email || '').toLocaleLowerCase() : null);

/** Pure: what changed between two public account states (see the list above), or null. */
export function classifyAccountChange(previous, next, { lastSignedInKey = null } = {}) {
  if (!next || typeof next !== 'object' || next.configured === false) return null;
  const was = Boolean(previous?.signedIn), is = Boolean(next.signedIn);
  if (was && !is) return next.reason?.code ? 'revoked' : 'signedOut';
  // Not seeded yet: a reason is only set when a session of this run ended (auth.cjs dropSession), so it still counts.
  if (!is) return !previous && next.reason?.code ? 'revoked' : null;
  const nextKey = keyOf(next);
  if (was) {
    // Same login refreshed (token rotation, profile) keeps its generation. A new sign-in with a new address is a switch.
    const sameLogin = previous.loginGeneration === undefined || next.loginGeneration === undefined || previous.loginGeneration === next.loginGeneration;
    if (!sameLogin && keyOf(previous) && nextKey && keyOf(previous) !== nextKey) return 'switched';
    return null;
  }
  if (lastSignedInKey && nextKey && lastSignedInKey !== nextKey) return 'switched';
  return lastSignedInKey ? 'resumed' : null;
}

export const REVOKED_NOTICE = '작업 내용은 이 PC에 그대로 저장되어 있습니다. 다시 로그인하면 이어서 온라인에 저장합니다.';

/**
 * watchCloudSession({ role, isWorking, onRevoked, onSwitched, onResumed, onSignedOut })
 * isWorking(): true while an online lecture is open (the notice is shown only then).
 * Returns a dispose function.
 */
export function watchCloudSession({ role = null, initialAccount = null, isWorking = () => false, onRevoked, onSwitched, onResumed, onSignedOut,
  subscribe = callback => (typeof api.onCloudChange === 'function' ? api.onCloudChange(callback) : () => {}),
  invoke = (channel, payload) => api.invoke(channel, payload), confirm = confirmAction, openLogin = openLoginScreen,
  target = globalThis.window, now = Date.now } = {}) {
  let account = null, lastSignedInKey = null, noticeOpen = false, disposed = false, lastFocusCheck = -Infinity;
  const call = (fn, ...args) => { try { return fn?.(...args); } catch { return undefined; } };

  async function noticeRevoked(reason) {
    if (noticeOpen || disposed || !isWorking()) return;
    noticeOpen = true;
    try {
      const again = await confirm(reason?.message || '이 PC의 ClassTime 계정 로그인이 끝났습니다.', '다시 로그인', { detail: REVOKED_NOTICE, warning: true });
      if (again && !disposed) await openLogin({ role });
    } catch { /* a closed window must not break the watch */ }
    finally { noticeOpen = false; }
  }

  function apply(next) {
    if (disposed || !next || typeof next !== 'object') return;
    const change = classifyAccountChange(account, next, { lastSignedInKey });
    account = next;
    if (next.signedIn) lastSignedInKey = keyOf(next) || lastSignedInKey;
    if (change === 'revoked') { call(onRevoked, next.reason); void noticeRevoked(next.reason); }
    else if (change === 'signedOut') call(onSignedOut);
    else if (change === 'switched') call(onSwitched, next);
    else if (change === 'resumed') call(onResumed, next);
  }

  // No start-up request of its own: the state is seeded by initialAccount or the first broadcast (the main
  // process broadcasts on restore and profile load), and the first known state is never treated as a change.
  if (initialAccount?.signedIn !== undefined) { account = initialAccount; if (account.signedIn) lastSignedInKey = keyOf(account); }
  const stop = subscribe(payload => { if (payload?.account) apply(payload.account); });

  const onFocus = () => {
    // Unknown yet (no broadcast so far) is checked too: the answer seeds the state.
    if (disposed || (account && !account.signedIn) || now() - lastFocusCheck < FOCUS_CHECK_INTERVAL_MS) return;
    lastFocusCheck = now();
    Promise.resolve().then(() => invoke('cloud:auth-check')).then(state => { if (state?.configured !== undefined) apply(state); }).catch(() => {});
  };
  target?.addEventListener?.('focus', onFocus);
  return () => { disposed = true; call(stop); target?.removeEventListener?.('focus', onFocus); };
}

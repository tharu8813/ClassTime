// Full-window ClassTime account sign-in screen shared by ClassTime Student and Editor.
// Online is the main way to use ClassTime; offline files stay available as a secondary path.
// The password never stays in the page: it is cleared after every attempt.
import { api, el, action } from './dom.mjs';

const ROLE_TEXT = Object.freeze({
  student: {
    app: 'ClassTime Student',
    icon: () => new URL('../../electron/icons/student.png', import.meta.url).href,
    lead: '로그인하면 참여한 강의와 문제를 바로 열고, 작성한 코드가 자동으로 저장됩니다.',
    offline: '선생님께 받은 .classtime 수업 파일로 학습합니다.'
  },
  teacher: {
    app: 'ClassTime Editor',
    icon: () => new URL('../../electron/icons/teacher.png', import.meta.url).href,
    lead: '로그인하면 온라인 강의를 만들고 게시하며, 학생의 학습과 제출을 바로 확인할 수 있습니다.',
    offline: '이 PC의 .classworkspace 파일로 작업합니다.'
  }
});
export const OFFLINE_CHOICE_KEY = 'classtime.offlineChosen';
const invoke = (channel, payload) => api.invoke(channel, payload);

let current = null;

function rememberOffline(value) {
  try { if (value) sessionStorage.setItem(OFFLINE_CHOICE_KEY, '1'); else sessionStorage.removeItem(OFFLINE_CHOICE_KEY); } catch { /* storage unavailable */ }
}
export function offlineChosen() {
  try { return sessionStorage.getItem(OFFLINE_CHOICE_KEY) === '1'; } catch { return false; }
}

async function resolveRole(role) {
  if (role) return role;
  const info = await invoke('app:info').catch(() => null);
  return info?.role === 'teacher' ? 'teacher' : 'student';
}

// Opens the sign-in screen. Resolves 'online' after a successful sign-in, 'offline' when the
// user continues without an account. Only one screen exists at a time.
export function openLoginScreen({ role = null, account = null } = {}) {
  if (current) return current.promise;
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  current = { promise };
  void (async () => {
    const resolvedRole = await resolveRole(role);
    const text = ROLE_TEXT[resolvedRole] || ROLE_TEXT.student;
    let state = account || await invoke('cloud:auth-state').catch(() => null) || {};
    const app = document.getElementById?.('app');
    const previousFocus = document.activeElement;

    const screen = el('div', 'login-screen view-enter');
    screen.setAttribute('role', 'dialog');
    screen.setAttribute('aria-modal', 'true');
    screen.setAttribute('aria-labelledby', 'login-screen-title');
    const panel = el('section', 'login-panel');
    const brand = el('header', 'login-brand');
    const logo = el('img', 'login-logo'); logo.src = text.icon(); logo.alt = '';
    const brandText = el('div', 'login-brand-text');
    brandText.append(el('span', 'login-app-name', text.app));
    const title = el('h1', '', 'ClassTime 계정으로 로그인'); title.id = 'login-screen-title';
    brandText.append(title);
    brand.append(logo, brandText);

    const lead = el('p', 'login-lead', text.lead);
    const reason = el('p', 'warning-note login-reason'); reason.setAttribute('role', 'status');
    const form = el('form', 'login-form'); form.noValidate = true;
    const field = (label, input) => { const wrap = el('label', 'field'); wrap.append(el('span', 'field-label', label), input); form.append(wrap); return input; };
    const email = field('이메일', el('input', 'field-input'));
    email.type = 'email'; email.autocomplete = 'username'; email.spellcheck = false; email.maxLength = 254; email.required = true;
    email.setAttribute('aria-label', 'ClassTime 계정 이메일');
    const password = field('비밀번호', el('input', 'field-input'));
    password.type = 'password'; password.autocomplete = 'current-password'; password.maxLength = 1024; password.required = true;
    password.setAttribute('aria-label', 'ClassTime 계정 비밀번호');
    const feedback = el('p', 'field-warning login-feedback'); feedback.setAttribute('role', 'alert'); feedback.hidden = true;
    const submit = el('button', 'button primary login-submit', '로그인'); submit.type = 'submit';
    form.append(feedback, submit);

    const links = el('div', 'login-links');
    const openWeb = async page => {
      const result = await invoke('cloud:auth-open-web', { page }).catch(() => null);
      if (result && result.ok === false) show(result.error?.message || '웹페이지를 열지 못했습니다.');
    };
    const signup = action('계정 만들기', () => openWeb('signup'), 'button subtle compact', 'link');
    const recover = action('비밀번호 찾기', () => openWeb('recover'), 'button subtle compact');
    links.append(signup, recover);
    const remember = el('p', 'small-muted login-remember', '이 PC에서는 로그인 상태를 기억할 수 없어 앱을 닫으면 다시 로그인해야 합니다.');

    const offline = el('footer', 'login-offline');
    const offlineText = el('div', '');
    offlineText.append(el('strong', '', '로그인하지 않고 사용'), el('span', 'small-muted', text.offline));
    const offlineButton = action('오프라인으로 계속', () => finish('offline'), 'button subtle');
    offline.append(offlineText, offlineButton);

    panel.append(brand, lead, reason, form, links, remember, offline);
    screen.append(panel);

    let busy = false;
    function show(message) { feedback.textContent = message || ''; feedback.hidden = !message; }
    function paint() {
      reason.textContent = state.reason?.message || '';
      reason.hidden = !state.reason?.message;
      signup.disabled = recover.disabled = busy || !state.webConfigured;
      signup.title = recover.title = state.webConfigured ? '' : '계정 웹페이지가 아직 연결되지 않았습니다.';
      remember.hidden = state.rememberAvailable !== false;
      email.disabled = password.disabled = submit.disabled = offlineButton.disabled = busy;
      submit.textContent = busy ? '로그인하는 중…' : '로그인';
    }
    async function signIn() {
      if (busy) return;
      const credentials = { email: String(email.value || '').trim(), password: String(password.value || '') };
      password.value = '';
      if (!credentials.email || !credentials.password) { show('이메일과 비밀번호를 입력하세요.'); (credentials.email ? password : email).focus?.(); return; }
      busy = true; show(''); paint();
      try {
        const result = await invoke('cloud:auth-sign-in', credentials);
        if (!result || result.ok === false) { show(result?.error?.message || '로그인하지 못했습니다.'); password.focus?.(); return; }
        state = result.account || state;
        finish('online');
      } catch (error) {
        show(String(error?.message || '').replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') || '로그인하지 못했습니다.');
      } finally { busy = false; if (screen.isConnected) paint(); }
    }
    function finish(mode) {
      if (!screen.isConnected) return;
      rememberOffline(mode === 'offline');
      screen.remove();
      if (app) app.inert = false;
      stopCloud();
      current = null;
      previousFocus?.focus?.();
      window.dispatchEvent?.(new CustomEvent('classtime:login-screen', { detail: { mode } }));
      resolve(mode);
    }
    form.addEventListener('submit', event => { event.preventDefault?.(); void signIn(); });
    // Another window (or a stored session restore) may sign in meanwhile.
    const stopCloud = typeof api.onCloudChange === 'function' ? api.onCloudChange(payload => {
      if (payload?.account) { state = payload.account; if (state.signedIn && !busy) finish('online'); else paint(); }
    }) : () => {};

    paint();
    if (app) app.inert = true;
    document.body.append(screen);
    email.focus?.();
  })().catch(() => { current = null; resolve('offline'); });
  return promise;
}

// At start-up: show the sign-in screen when online accounts are available, nobody is signed in
// and the user has not chosen offline use in this window. Resolves 'online', 'offline' or
// 'unavailable' (this build has no online account).
export async function startLoginGate(role) {
  const account = await invoke('cloud:auth-state').catch(() => null);
  if (!account?.configured) return 'unavailable';
  if (account.signedIn) return 'online';
  if (offlineChosen()) return 'offline';
  return openLoginScreen({ role, account });
}

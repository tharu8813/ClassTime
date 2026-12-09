// ClassTime online account in Student and Editor (docs/backend/AUTH_ARCHITECTURE.md 2, 8).
// The renderer never sees a token: the main process (electron/cloud) signs in and returns only
// { signedIn, email, displayName, roles, ... }. The account is optional and separate from the
// .classtime file sign-in (name + PIN/password), which this module does not touch.
import { api, el, action, confirmAction } from './dom.mjs';
import { computeQuotaSummary } from './cloud-workspace-client.mjs';
import { renderStorageQuotaCard } from './cloud-workspace-ui.mjs';

const ROLE_LABELS = { student: '학생', teacher: '교사', admin: '관리자' };
const CONNECTIVITY = {
  online: { label: '온라인', tone: 'success', detail: 'ClassTime 서버에 연결되어 있습니다.' },
  offline: { label: '오프라인', tone: 'warn', detail: '인터넷에 연결할 수 없습니다. 오프라인 기능은 그대로 사용할 수 있습니다.' },
  unknown: { label: '확인 전', tone: '', detail: '아직 서버 연결을 확인하지 않았습니다.' },
  maintenance: { label: '점검 중', tone: 'warn', detail: '온라인 서비스 점검 중입니다. 오프라인 기능은 그대로 사용할 수 있습니다.' },
  upgrade_required: { label: '업데이트 필요', tone: 'warn', detail: '온라인 기능을 쓰려면 ClassTime을 업데이트하세요. 오프라인 기능은 그대로 사용할 수 있습니다.' },
  not_configured: { label: '사용 안 함', tone: '', detail: '이 버전에서는 아직 온라인 계정을 사용할 수 없습니다.' }
};
export const FILE_PASSWORD_NOTICE = 'ClassTime 계정은 수업 파일 비밀번호와 다릅니다. 수업 파일(.classtime)을 열 때 쓰는 이름·비밀번호는 여기에 입력하지 마세요.';
export const OFFLINE_NOTICE = '로그인하지 않아도 수업 파일 열기·실행·정답 확인·제출 파일 만들기 등 모든 오프라인 기능을 그대로 사용할 수 있습니다.';
const strip = message => String(message || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function describeConnection(status) {
  return CONNECTIVITY[status?.connectivity] || CONNECTIVITY.unknown;
}
export function roleLabels(roles) {
  return (Array.isArray(roles) ? roles : []).map(role => ROLE_LABELS[role]).filter(Boolean);
}
// Short text for the title-bar badge and its tooltip.
export function describeAccount(account, status) {
  if (!account?.configured) return { visible: false, label: '', title: '' };
  const connection = describeConnection(status);
  if (!account.signedIn) return { visible: true, label: '로그인', title: `ClassTime 계정: 로그인하지 않음 · ${connection.label}` };
  const name = account.displayName || String(account.email || '').split('@')[0] || '계정';
  return { visible: true, label: name, title: `ClassTime 계정: ${account.email || name} · ${connection.label}${account.verified ? '' : ' · 서버 확인 대기'}` };
}

async function invoke(channel, payload) {
  if (typeof api.invoke !== 'function') throw new Error('ClassTime 계정을 사용할 수 없는 화면입니다.');
  return api.invoke(channel, payload);
}
function subscribe(callback) {
  return typeof api.onCloudChange === 'function' ? api.onCloudChange(callback) : () => {};
}

// 앱 설정 › ClassTime 계정. Returns a dispose function.
export function renderCloudAccount(host, { role = 'student' } = {}) {
  let account = null, status = null, disposed = false, busy = false, message = null;
  const intro = el('div', 'settings-card cloud-account-intro');
  intro.append(el('p', 'small-muted', OFFLINE_NOTICE), el('p', 'warning-note cloud-file-password-note', FILE_PASSWORD_NOTICE));
  const connection = el('div', 'settings-card cloud-connection-card');
  const accountCard = el('div', 'settings-card cloud-account-card');
  const feedback = el('p', 'field-warning cloud-account-feedback'); feedback.setAttribute('role', 'alert'); feedback.hidden = true;
  host.append(intro, connection, accountCard, feedback);

  const show = (text, tone = 'error') => {
    if (disposed) return;
    feedback.textContent = text || ''; feedback.hidden = !text;
    feedback.className = tone === 'error' ? 'field-warning cloud-account-feedback' : 'small-muted cloud-account-feedback';
  };
  const run = async (task, { keepMessage = false } = {}) => {
    if (busy || disposed) return null;
    busy = true; if (!keepMessage) show(''); paint();
    try { return await task(); }
    catch (error) { show(strip(error?.message) || '요청을 처리하지 못했습니다.'); return null; }
    finally { busy = false; if (!disposed) paint(); }
  };
  const fail = result => { if (result && result.ok === false) { show(result.error?.message || '요청을 처리하지 못했습니다.'); return true; } return false; };
  const openWeb = page => run(async () => { fail(await invoke('cloud:auth-open-web', { page })); });

  function paintConnection() {
    const info = describeConnection(status);
    const pill = el('span', `pill ${info.tone} cloud-connection-pill`, info.label);
    pill.setAttribute('role', 'status');
    const line = el('div', 'settings-row'), text = el('span', 'settings-row-text');
    text.append(el('span', 'settings-row-label', '연결 상태'), el('span', 'settings-row-hint', info.detail));
    line.append(text, pill);
    const children = [el('h4', 'settings-card-title', '연결'), line];
    if (status?.connectivity !== 'not_configured') {
      const check = action('연결 확인', () => run(async () => { status = await invoke('cloud:status', { check: true }); }), 'button subtle compact', 'refresh');
      check.disabled = busy;
      const row = el('div', 'row-buttons'); row.append(check); children.push(row);
    }
    connection.replaceChildren(...children);
  }

  // Built once and updated in place, so a status event never clears what the user is typing.
  let signedOutView = null;
  function buildSignedOut() {
    const root = el('div', 'cloud-signed-out');
    const reason = el('p', 'warning-note cloud-account-reason'); reason.hidden = true;
    const form = el('form', 'cloud-sign-in');
    form.noValidate = true;
    const field = (label, input) => { const wrap = el('label', 'field'); wrap.append(el('span', 'field-label', label), input); form.append(wrap); return input; };
    const email = field('이메일', el('input', 'field-input cloud-email'));
    email.type = 'email'; email.autocomplete = 'username'; email.spellcheck = false; email.maxLength = 254;
    email.setAttribute('aria-label', 'ClassTime 계정 이메일');
    const password = field('ClassTime 계정 비밀번호', el('input', 'field-input cloud-password'));
    password.type = 'password'; password.autocomplete = 'current-password'; password.maxLength = 1024;
    password.setAttribute('aria-label', 'ClassTime 계정 비밀번호');
    const submit = async () => {
      const credentials = { email: String(email.value || '').trim(), password: String(password.value || '') };
      password.value = ''; // never kept in the page after an attempt
      if (!credentials.email || !credentials.password) { show('이메일과 ClassTime 계정 비밀번호를 입력하세요.'); return; }
      await run(async () => {
        const result = await invoke('cloud:auth-sign-in', credentials);
        if (fail(result)) return;
        account = result.account;
        show('로그인했습니다.', 'info');
      });
    };
    form.addEventListener('submit', event => { event.preventDefault?.(); void submit(); });
    const signIn = action('로그인', submit, 'button primary compact cloud-sign-in-button');
    const signup = action('계정 만들기', () => openWeb('signup'), 'button subtle compact', 'link');
    const recover = action('비밀번호를 잊었어요', () => openWeb('recover'), 'button subtle compact');
    const buttons = el('div', 'row-buttons');
    buttons.append(signIn, signup, recover);
    form.append(buttons);
    const webNote = el('p', 'small-muted', '계정 만들기와 비밀번호 재설정 웹페이지는 아직 준비 중입니다.');
    const remember = el('p', 'warning-note', '이 PC에서는 로그인 상태를 기억할 수 없습니다. 앱을 닫으면 다시 로그인해야 합니다.');
    root.append(el('h4', 'settings-card-title', 'ClassTime 계정 로그인'), reason, form, webNote,
      el('p', 'small-muted', '계정 만들기와 ClassTime 계정 비밀번호 재설정은 브라우저에서 진행합니다. 교사가 학생 수업 파일 비밀번호를 바꾸는 기능과는 다릅니다.'), remember);
    return { root, reason, email, password, signIn, signup, recover, webNote, remember };
  }
  function paintSignedOut() {
    const view = signedOutView ||= buildSignedOut();
    view.reason.textContent = account.reason?.message || ''; view.reason.hidden = !account.reason?.message;
    view.email.disabled = view.password.disabled = view.signIn.disabled = busy;
    view.signup.disabled = view.recover.disabled = busy || !account.webConfigured;
    view.webNote.hidden = Boolean(account.webConfigured);
    view.remember.hidden = account.rememberAvailable !== false;
    if (accountCard.children?.[0] !== view.root && accountCard.firstChild !== view.root) accountCard.replaceChildren(view.root);
  }

  function paintSignedIn() {
    const info = el('dl', 'settings-info cloud-account-info');
    const add = (label, value) => info.append(el('dt', '', label), el('dd', '', value));
    add('이메일', account.email || '—');
    const profile = account.profileStatus === 'loaded' ? account.displayName || '—'
      : account.profileStatus === 'loading' ? '불러오는 중…'
      : account.profileStatus === 'offline' ? '오프라인 — 연결되면 다시 불러옵니다'
      : account.profileStatus === 'unavailable' ? '아직 서버에서 불러올 수 없습니다'
      : account.profileStatus === 'error' ? '불러오지 못했습니다' : '—';
    add('이름', profile);
    const roles = roleLabels(account.roles);
    add('역할', roles.length ? roles.join(', ') : '—');
    add('로그인 유지', account.remembered ? '이 PC에 안전하게 기억합니다' : '앱을 닫으면 로그아웃됩니다');
    const children = [el('h4', 'settings-card-title', 'ClassTime 계정'), info];
    if (!account.verified) children.push(el('p', 'small-muted', '저장된 로그인을 아직 서버에서 확인하지 못했습니다. 인터넷에 연결되면 자동으로 확인합니다.'));
    if (!account.remembered && account.rememberAvailable === false) children.push(el('p', 'warning-note', '이 PC에서는 로그인 상태를 기억할 수 없습니다. 앱을 닫으면 다시 로그인해야 합니다.'));
    if (role === 'teacher' && account.profileStatus === 'loaded' && !account.roles?.includes('teacher'))
      children.push(el('p', 'small-muted', '이 계정은 아직 교사 역할이 없습니다. 온라인 게시 기능은 교사 계정에서만 사용할 수 있습니다.'));
    const buttons = el('div', 'row-buttons');
    const manage = action('계정 관리', () => openWeb('account'), 'button subtle compact', 'link');
    manage.disabled = busy || !account.webConfigured;
    const signOut = action('로그아웃', () => run(async () => {
      const result = await invoke('cloud:auth-sign-out', { scope: 'local' });
      if (fail(result)) return;
      account = result.account; show('이 PC에서 로그아웃했습니다.', 'info');
    }), 'button compact');
    const signOutAll = action('모든 기기에서 로그아웃', async () => {
      if (!await confirmAction('모든 기기에서 ClassTime 계정을 로그아웃할까요?', '모든 기기에서 로그아웃', { detail: '다른 PC와 브라우저의 로그인도 끝납니다. 수업 파일과 오프라인 작업은 그대로 남습니다.' })) return;
      await run(async () => {
        const result = await invoke('cloud:auth-sign-out', { scope: 'global' });
        if (fail(result)) return;
        account = result.account;
        show(result.remote === 'done' ? '모든 기기에서 로그아웃했습니다.' : '이 PC에서는 로그아웃했지만 서버에 연결하지 못해 다른 기기의 로그아웃은 확인하지 못했습니다.', result.remote === 'done' ? 'info' : 'error');
      }, { keepMessage: false });
    }, 'button subtle compact');
    signOut.disabled = signOutAll.disabled = busy;
    buttons.append(manage, signOut, signOutAll);
    children.push(buttons);
    const launchBanner = el('p', 'small-muted cloud-free-launch-banner');
    launchBanner.hidden = true;
    children.push(launchBanner);

    if (role === 'teacher') {
      const quotaSection = el('div', 'cloud-subscription-card');
      quotaSection.hidden = true;
      children.push(quotaSection);
      Promise.all([
        invoke('cloud:entitlements').catch(() => null),
        invoke('cloud:workspace-quota').catch(() => null)
      ]).then(([entRes, quotaRes]) => {
        if (disposed || !quotaSection.isConnected) return;
        const entitlements = entRes?.ok === true ? entRes.entitlements : null;
        if (entitlements?.serviceMode === 'free_open_launch') {
          launchBanner.textContent = entitlements.launchNotice
            || '현재 ClassTime 2.0은 무료 공개 기간으로 운영 중입니다. 결제 없이 온라인 수업·채점·동기화 기능을 이용할 수 있으며, 오프라인 수업 파일 기능은 로그인 없이도 그대로 사용할 수 있습니다.';
          launchBanner.hidden = false;
        }
        if (entRes?.ok !== true && quotaRes?.ok !== true) return;
        const usage = quotaRes?.ok === true ? (quotaRes.usage || quotaRes.data || quotaRes) : null;
        quotaSection.hidden = false;
        renderStorageQuotaCard(quotaSection, computeQuotaSummary(entitlements, usage));
      });
    } else {
      invoke('cloud:entitlements').catch(() => null).then(entRes => {
        if (disposed || !launchBanner.isConnected) return;
        const entitlements = entRes?.ok === true ? entRes.entitlements : null;
        if (entitlements?.serviceMode === 'free_open_launch') {
          launchBanner.textContent = entitlements.launchNotice
            || '현재 ClassTime 2.0은 무료 공개 기간으로 운영 중입니다. 결제 없이 온라인 수업에 참여할 수 있으며, 오프라인 수업 파일(.classtime)은 로그인 없이도 그대로 사용할 수 있습니다.';
          launchBanner.hidden = false;
        }
      });
    }
    accountCard.replaceChildren(...children);
  }

  function paint() {
    if (disposed) return;
    paintConnection();
    if (!account) { accountCard.replaceChildren(el('p', 'small-muted', '계정 정보를 확인하고 있습니다…')); return; }
    if (!account.configured) {
      accountCard.replaceChildren(el('h4', 'settings-card-title', 'ClassTime 계정'),
        el('p', 'small-muted', '이 버전에서는 아직 온라인 계정을 사용할 수 없습니다. 수업 파일과 오프라인 기능은 그대로 사용할 수 있습니다.'));
      return;
    }
    if (account.signedIn) paintSignedIn(); else paintSignedOut();
  }

  const unsubscribe = subscribe(payload => {
    if (disposed || !payload) return;
    if (payload.account) account = payload.account;
    if (payload.status) status = payload.status;
    paint();
  });
  paint();
  // Opening the panel is a user action, so it may check the connection (throttled in the main process).
  Promise.all([invoke('cloud:auth-state'), invoke('cloud:status', { check: true })]).then(([nextAccount, nextStatus]) => {
    if (disposed) return;
    account = nextAccount; status = nextStatus; paint();
  }).catch(error => {
    if (disposed) return;
    account = { configured: false }; status = { connectivity: 'not_configured' }; paint();
    show(strip(error?.message) ? '계정 정보를 불러오지 못했습니다.' : '');
  });
  return () => { disposed = true; unsubscribe(); };
}

// Title-bar badge shared by Student and Editor. Hidden while the account feature is not configured.
export function mountCloudAccountButton(host, { onOpen } = {}) {
  if (typeof api.invoke !== 'function') return () => {};
  let account = null, status = null, disposed = false;
  const button = action('', () => onOpen?.(), 'button subtle compact cloud-account-chip', 'user');
  const dot = el('span', 'cloud-status-dot'); dot.setAttribute('aria-hidden', 'true');
  const label = el('span', 'cloud-account-label');
  button.append(label, dot);
  button.hidden = true;
  host.append(button);
  const paint = () => {
    if (disposed) return;
    const info = describeAccount(account, status);
    button.hidden = !info.visible;
    label.textContent = info.label;
    button.title = info.title;
    button.setAttribute('aria-label', info.title || 'ClassTime 계정');
    dot.dataset.connectivity = status?.connectivity || 'unknown';
  };
  const unsubscribe = subscribe(payload => {
    if (payload?.account) account = payload.account;
    if (payload?.status) status = payload.status;
    paint();
  });
  Promise.all([invoke('cloud:auth-state'), invoke('cloud:status')]).then(([a, s]) => { account = a; status = s; paint(); }).catch(() => {});
  return () => { disposed = true; unsubscribe(); button.remove?.(); };
}

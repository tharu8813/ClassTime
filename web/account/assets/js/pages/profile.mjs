import { clearSkeleton, showSkeleton } from '../skeleton.mjs';
import { startPage } from './common.mjs';
import { createAccountApi } from '../account-api.mjs';
import {
  revokeAllSessionsFlow,
  signInAccount,
  submitEmailChange,
  submitPasswordChange,
  submitProfileUpdate,
} from '../flows.mjs';
import { maskEmail } from '../validate.mjs';
import { describeError } from '../errors.mjs';
import {
  $,
  bindPasswordToggles,
  clearFormErrors,
  resetFieldErrorOnInput,
  setBusy,
  showFieldErrors,
  showFormAlert,
  showView,
} from '../ui.mjs';

const ROLE_LABELS = Object.freeze({ admin: '운영자', teacher: '교사', student: '학생' });

/** 역할 배지 목록. 역할이 없으면 '역할 없음' 하나. */
export function roleBadges(roles) {
  const list = Array.isArray(roles) ? roles.filter(r => typeof r === 'string') : [];
  if (list.length === 0) return ['역할 없음'];
  return ['admin', 'teacher', 'student'].filter(r => list.includes(r)).map(r => ROLE_LABELS[r])
    .concat(list.filter(r => !ROLE_LABELS[r]));
}

/** 브라우저 정보 문자열을 짧은 이름으로 줄인다(예: "Chrome · Windows"). */
export function describeAgent(userAgent) {
  const ua = String(userAgent || '');
  if (!ua) return '알 수 없는 기기';
  const browser = /Electron|ClassTime/i.test(ua) ? 'ClassTime 앱' : /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Chrome\//.test(ua) ? 'Chrome'
    : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS'
    : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  const short = [browser, os].filter(Boolean).join(' · ');
  return short || (ua.length > 60 ? `${ua.slice(0, 57)}…` : ua);
}

function renderSessions(listEl, sessions) {
  listEl.replaceChildren();
  if (!Array.isArray(sessions) || sessions.length === 0) {
    const li = document.createElement('li');
    li.className = 'session-empty';
    li.textContent = '표시할 활성 세션이 없습니다.';
    listEl.append(li);
    return;
  }
  for (const item of sessions) {
    const li = document.createElement('li');
    li.className = 'session-item';
    const name = document.createElement('strong');
    name.textContent = describeAgent(item.userAgent);
    name.title = item.userAgent || '';
    const when = document.createElement('span');
    when.className = 'muted';
    when.textContent = item.createdAt ? `${new Date(item.createdAt).toLocaleString('ko-KR')} 로그인` : '로그인 시각 알 수 없음';
    const text = document.createElement('div');
    text.append(name, when);
    li.append(text);
    if (item.current) {
      const badge = document.createElement('span');
      badge.className = 'badge badge-ok';
      badge.textContent = '지금 이 기기';
      li.append(badge);
    }
    listEl.append(li);
  }
}

function renderRoles(box, roles) {
  box.replaceChildren(...roleBadges(roles).map(text => {
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = text;
    return badge;
  }));
}

function renderIdentity(name, email) {
  const shown = name || String(email || '').split('@')[0] || '내 계정';
  $('[data-account-name]').textContent = shown;
  $('[data-account-avatar]').textContent = shown.slice(0, 1).toUpperCase();
}

/** 로그인 화면으로 돌아갈 때 이유(비밀번호 변경·전체 로그아웃 등)를 함께 보여 준다. */
export const SIGNED_OUT_NOTICES = Object.freeze({
  signout: '로그아웃했습니다.',
  password: '비밀번호를 변경했습니다. 새 비밀번호로 다시 로그인하세요.',
  revoked: '모든 기기에서 로그아웃했습니다. 다시 로그인하세요.',
});

/** 프로필을 읽지 못했을 때의 안내. 저장 버튼은 잠근다. */
export function profileLoadFailedMessage(error) {
  const reason = error ? ` ${describeError(error).message}` : '';
  return `프로필을 불러오지 못해 저장할 수 없습니다.${reason} [새로 고침]을 눌러 다시 시도하세요.`;
}

function setLocale(select, value) {
  const locale = value || 'ko-KR';
  if (![...select.options].some(o => o.value === locale)) select.append(new Option(locale, locale));
  select.value = locale;
}

async function main() {
  const page = await startPage();
  if (!page) return;
  const { config, auth } = page;
  const accountApi = createAccountApi({ auth, config });

  const signinForm = $('#signin-form');
  const profileForm = $('#profile-form');
  const emailForm = $('#email-form');
  const passwordForm = $('#password-form');

  for (const form of [signinForm, profileForm, emailForm, passwordForm]) {
    bindPasswordToggles(form);
    resetFieldErrorOnInput(form);
  }

  let currentEmail = '';
  let currentRevision = null;
  // 'teacher' | 'student' | null: whose fields this form edits (teacher wins when both roles are held).
  let profileRole = null;

  function showRoleFields(me) {
    const roles = Array.isArray(me.roles) ? me.roles : [];
    const available = me.schoolName !== undefined;
    profileRole = !available ? null : roles.includes('teacher') || roles.includes('admin') ? 'teacher' : roles.includes('student') ? 'student' : null;
    for (const box of document.querySelectorAll('[data-role-fields]')) {
      const kind = box.dataset.roleFields;
      box.hidden = !profileRole || (kind !== 'any' && kind !== profileRole);
    }
    $('[data-role-fields-unavailable]').hidden = available;
    $('[data-role-legend]').textContent = profileRole === 'teacher' ? '교사 정보' : '학생 정보';
    const set = (name, value) => { profileForm.elements.namedItem(name).value = value ?? ''; };
    set('schoolName', me.schoolName);
    set('gradeLevel', me.gradeLevel);
    set('className', me.className);
    set('studentNumber', me.studentNumber);
    set('subject', me.subject);
    set('bio', me.bio);
  }

  /** 첫 응답 전에는 입력칸 자리를 표시하고 잠근다. 늦게 온 응답이 그사이 쓴 내용을 덮어쓰지 않는다. */
  function setProfileLoading(loading) {
    profileForm.toggleAttribute('data-loading', loading);
    profileForm.inert = loading;
  }

  async function loadAccountState({ first = false } = {}) {
    const apiDisabled = accountApi.kind === 'disabled';
    $('[data-api-disabled]').hidden = !apiDisabled;
    if (apiDisabled) {
      $('button[type="submit"]', profileForm).disabled = true;
      $('#refresh-sessions-btn').disabled = true;
      $('#revoke-all-btn').disabled = true;
      return;
    }

    const sessionList = $('[data-session-list]');
    showSkeleton(sessionList, 2, { className: 'session-item', label: '로그인된 기기를 불러오는 중…' });
    if (first) setProfileLoading(true);
    // 기기 목록이 프로필 응답을 기다리지 않도록 함께 요청한다.
    const sessionsRequest = accountApi.listSessions();
    const meRes = await accountApi.getMe();
    setProfileLoading(false);
    // 프로필을 읽지 못하면 저장을 막는다. 버전(revision) 없이 저장하면 If-Match "null"로 빈 값을 보내게 된다.
    const loaded = Boolean(meRes.ok && meRes.data);
    $('button[type="submit"]', profileForm).disabled = !loaded;
    const alert = $('[data-form-alert]', profileForm);
    if (!loaded) {
      currentRevision = null;
      showFormAlert(profileForm, profileLoadFailedMessage(meRes.error), { focus: false });
      alert.dataset.loadError = 'true';
    } else if (alert.dataset.loadError) {
      // 다시 불러오기에 성공하면 불러오기 실패 안내만 지운다(저장 충돌 안내 같은 다른 문구는 남긴다).
      delete alert.dataset.loadError;
      alert.hidden = true;
      alert.textContent = '';
    }
    if (loaded) {
      currentRevision = meRes.data.revision;
      profileForm.elements.namedItem('displayName').value = meRes.data.displayName || '';
      setLocale(profileForm.elements.namedItem('locale'), meRes.data.locale);
      renderRoles($('[data-account-roles]'), meRes.data.roles);
      renderIdentity(meRes.data.displayName, currentEmail);
      showRoleFields(meRes.data);
    }

    const sessionsErr = $('[data-sessions-err]');
    sessionsErr.hidden = true;
    const sessRes = await sessionsRequest;
    if (sessRes.ok) {
      renderSessions(sessionList, sessRes.data);
    } else {
      clearSkeleton(sessionList);
      sessionsErr.textContent = '기기 세션 목록을 불러오지 못했습니다.';
      sessionsErr.hidden = false;
    }
  }

  signinForm.addEventListener('submit', async event => {
    event.preventDefault();
    clearFormErrors(signinForm);
    const btn = $('button[type="submit"]', signinForm);
    setBusy(btn, true, '로그인 중…');
    const result = await signInAccount({
      auth,
      input: {
        email: signinForm.elements.namedItem('email').value,
        password: signinForm.elements.namedItem('password').value,
      },
    });
    setBusy(btn, false);
    if (!result.ok) {
      if (result.fieldErrors) showFieldErrors(signinForm, result.fieldErrors);
      else if (result.error) showFormAlert(signinForm, result.error.message);
      return;
    }
    signinForm.reset();
    await enterManage(result.email);
  });

  const signinNotice = $('[data-signin-notice]');
  function backToSignin(reason) {
    currentEmail = '';
    currentRevision = null;
    signinNotice.textContent = SIGNED_OUT_NOTICES[reason] || '';
    signinNotice.hidden = !signinNotice.textContent;
    showView('signin');
  }

  async function enterManage(email, { focus = true } = {}) {
    signinNotice.hidden = true;
    currentEmail = email;
    $('[data-signed-in-email]').textContent = maskEmail(currentEmail);
    renderIdentity('', currentEmail);
    $('[data-account-roles]').replaceChildren();
    showView('manage', { focus });
    await loadAccountState({ first: true });
  }

  $('#signout-btn').addEventListener('click', async () => {
    const btn = $('#signout-btn');
    setBusy(btn, true, '로그아웃 중…');
    await auth.signOut();
    setBusy(btn, false);
    backToSignin('signout');
  });

  profileForm.addEventListener('submit', async event => {
    event.preventDefault();
    clearFormErrors(profileForm);
    $('[data-profile-ok]').hidden = true;
    const btn = $('button[type="submit"]', profileForm);
    setBusy(btn, true, '저장 중…');
    const result = await submitProfileUpdate({
      accountApi,
      revision: currentRevision,
      input: {
        displayName: profileForm.elements.namedItem('displayName').value,
        locale: profileForm.elements.namedItem('locale').value,
        role: profileRole,
        schoolName: profileForm.elements.namedItem('schoolName').value,
        gradeLevel: profileForm.elements.namedItem('gradeLevel').value,
        className: profileForm.elements.namedItem('className').value,
        studentNumber: profileForm.elements.namedItem('studentNumber').value,
        subject: profileForm.elements.namedItem('subject').value,
        bio: profileForm.elements.namedItem('bio').value,
      },
    });
    setBusy(btn, false);
    if (!result.ok) {
      if (result.fieldErrors) showFieldErrors(profileForm, result.fieldErrors);
      else if (result.error) {
        showFormAlert(profileForm, result.error.message);
        if (result.error.code === 'revision_conflict') await loadAccountState();
      }
      return;
    }
    currentRevision = result.data.revision;
    renderIdentity(profileForm.elements.namedItem('displayName').value.trim(), currentEmail);
    $('[data-profile-ok]').hidden = false;
  });

  emailForm.addEventListener('submit', async event => {
    event.preventDefault();
    clearFormErrors(emailForm);
    $('[data-email-ok]').hidden = true;
    const btn = $('button[type="submit"]', emailForm);
    setBusy(btn, true, '요청 중…');
    const result = await submitEmailChange({
      auth,
      config,
      input: {
        currentEmail,
        currentPassword: emailForm.elements.namedItem('currentPassword').value,
        newEmail: emailForm.elements.namedItem('newEmail').value,
      },
    });
    setBusy(btn, false);
    if (!result.ok) {
      if (result.fieldErrors) showFieldErrors(emailForm, result.fieldErrors);
      else if (result.error) showFormAlert(emailForm, result.error.message);
      return;
    }
    emailForm.reset();
    $('[data-email-ok]').hidden = false;
  });

  passwordForm.addEventListener('submit', async event => {
    event.preventDefault();
    clearFormErrors(passwordForm);
    const btn = $('button[type="submit"]', passwordForm);
    setBusy(btn, true, '변경 중…');
    const result = await submitPasswordChange({
      auth,
      config,
      input: {
        currentEmail,
        currentPassword: passwordForm.elements.namedItem('currentPassword').value,
        newPassword: passwordForm.elements.namedItem('newPassword').value,
        newPasswordConfirm: passwordForm.elements.namedItem('newPasswordConfirm').value,
      },
    });
    setBusy(btn, false);
    if (!result.ok) {
      if (result.fieldErrors) showFieldErrors(passwordForm, result.fieldErrors);
      else if (result.error) showFormAlert(passwordForm, result.error.message);
      return;
    }
    passwordForm.reset();
    backToSignin('password');
  });

  $('#refresh-sessions-btn').addEventListener('click', async () => {
    const btn = $('#refresh-sessions-btn');
    setBusy(btn, true, '불러오는 중…');
    await loadAccountState();
    setBusy(btn, false);
  });
  $('#revoke-all-btn').addEventListener('click', async () => {
    const btn = $('#revoke-all-btn');
    if (!globalThis.confirm('이 브라우저와 ClassTime 프로그램을 포함해 로그인된 모든 기기에서 로그아웃합니다. 계속할까요?')) return;
    setBusy(btn, true, '로그아웃 중…');
    const result = await revokeAllSessionsFlow({ accountApi, auth });
    setBusy(btn, false);
    if (!result.ok) {
      const err = $('[data-sessions-err]');
      err.textContent = result.error.message;
      err.hidden = false;
      return;
    }
    backToSignin('revoked');
  });

  // The page opens on a neutral loading view. Only after the stored website session is read does it
  // show either the account screen or the sign-in form, so a signed-in user never sees the form flash.
  const resumed = await auth.getSessionInfo?.();
  if (resumed?.signedIn) await enterManage(resumed.email, { focus: false });
  else showView('signin', { focus: false });
}

if (typeof document !== 'undefined') main();

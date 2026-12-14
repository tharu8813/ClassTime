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

function formatRoles(roles) {
  if (!Array.isArray(roles) || roles.length === 0) return 'student';
  const labels = { student: '학생', teacher: '교사', admin: '관리자' };
  return roles.map(r => labels[r] || r).join(', ');
}

function renderSessions(listEl, sessions) {
  listEl.innerHTML = '';
  if (!Array.isArray(sessions) || sessions.length === 0) {
    const li = document.createElement('li');
    li.textContent = '표시할 활성 세션이 없습니다.';
    listEl.append(li);
    return;
  }
  for (const item of sessions) {
    const li = document.createElement('li');
    const when = item.createdAt ? new Date(item.createdAt).toLocaleString('ko-KR') : '-';
    const agent = item.userAgent || '알 수 없는 기기';
    li.textContent = `${when} · ${agent}${item.current ? ' (현재 세션)' : ''}`;
    listEl.append(li);
  }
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

  async function loadAccountState() {
    const apiDisabled = accountApi.kind === 'disabled';
    $('[data-api-disabled]').hidden = !apiDisabled;
    if (apiDisabled) {
      $('button[type="submit"]', profileForm).disabled = true;
      $('#refresh-sessions-btn').disabled = true;
      $('#revoke-all-btn').disabled = true;
      return;
    }

    const meRes = await accountApi.getMe();
    if (meRes.ok && meRes.data) {
      currentRevision = meRes.data.revision;
      profileForm.elements.namedItem('displayName').value = meRes.data.displayName || '';
      profileForm.elements.namedItem('locale').value = meRes.data.locale || 'ko-KR';
      $('[data-account-roles]').textContent = formatRoles(meRes.data.roles);
      showRoleFields(meRes.data);
    }

    const sessionsErr = $('[data-sessions-err]');
    sessionsErr.hidden = true;
    const sessRes = await accountApi.listSessions();
    if (sessRes.ok) {
      renderSessions($('[data-session-list]'), sessRes.data);
    } else {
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
    currentEmail = result.email;
    signinForm.reset();
    $('[data-signed-in-email]').textContent = maskEmail(currentEmail);
    showView('manage');
    await loadAccountState();
  });

  $('#signout-btn').addEventListener('click', async () => {
    await auth.signOut();
    currentEmail = '';
    currentRevision = null;
    showView('signin');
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
    $('[data-password-ok]').hidden = true;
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
    $('[data-password-ok]').hidden = false;
    currentEmail = '';
    currentRevision = null;
    showView('signin');
  });

  $('#refresh-sessions-btn').addEventListener('click', loadAccountState);
  $('#revoke-all-btn').addEventListener('click', async () => {
    const btn = $('#revoke-all-btn');
    setBusy(btn, true, '로그아웃 중…');
    const result = await revokeAllSessionsFlow({ accountApi, auth });
    setBusy(btn, false);
    if (!result.ok) {
      const err = $('[data-sessions-err]');
      err.textContent = result.error.message;
      err.hidden = false;
      return;
    }
    currentEmail = '';
    currentRevision = null;
    showView('signin');
  });

  // Already signed in on the website (top-bar menu, another page or the app's link): skip the sign-in form.
  const resumed = await auth.getSessionInfo?.();
  if (resumed?.signedIn) {
    currentEmail = resumed.email;
    $('[data-signed-in-email]').textContent = maskEmail(currentEmail);
    showView('manage');
    await loadAccountState();
  }
}

main();

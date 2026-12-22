import { clearSkeleton, showSkeleton } from '../skeleton.mjs';
import { startPage } from './common.mjs';
import { createAccountApi } from '../account-api.mjs';
import { signInAccount, submitPrivacyDeletionFlow } from '../flows.mjs';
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

const STATUS_KO = {
  received: '접수됨',
  verified: '본인 확인 완료',
  processing: '처리 중',
  completed: '완료됨',
  denied: '반려됨',
  withdrawn: '철회됨',
};

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)} KB`;
  return `${n} B`;
}

function dataRow(label, value, extra) {
  const li = document.createElement('li');
  const name = document.createElement('span');
  name.textContent = label;
  const strong = document.createElement('strong');
  strong.textContent = value;
  li.append(name, strong);
  if (extra) li.append(extra);
  return li;
}

function renderSummary(listEl, data) {
  const summary = data?.dataSummary || {};
  listEl.replaceChildren(
    dataRow('표시 이름', data?.account?.displayName || '-'),
    dataRow('소유 워크스페이스', `${summary.ownedWorkspaceCount ?? 0}개`),
    dataRow('수강 이력', `${summary.enrollmentCount ?? 0}건`),
    dataRow('온라인 제출', `${summary.submissionCount ?? 0}건`),
    dataRow('클라우드 저장', `${summary.storageObjectCount ?? 0}개 · ${formatBytes(summary.storageTotalBytes)}`),
  );
}

const KIND_KO = { access: '열람', correction: '정정', deletion: '탈퇴(삭제)', restriction: '처리 제한', withdrawal: '동의 철회' };

function renderRequests(listEl, items) {
  if (!Array.isArray(items) || items.length === 0) {
    const li = document.createElement('li');
    li.className = 'data-empty';
    li.textContent = '접수된 요청이 없습니다.';
    listEl.replaceChildren(li);
    return;
  }
  listEl.replaceChildren(...items.map(req => {
    const when = req.createdAt ? new Date(req.createdAt).toLocaleString('ko-KR') : '-';
    const badge = document.createElement('span');
    badge.className = `badge${req.status === 'completed' ? ' badge-ok' : ''}`;
    badge.textContent = STATUS_KO[req.status] || req.status;
    return dataRow(`${KIND_KO[req.kind] || req.kind} 요청 · ${when}`, '', badge);
  }));
}

function downloadJson(payload) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `classtime-privacy-export-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function main() {
  const page = await startPage();
  if (!page) return;
  const { config, auth } = page;
  const accountApi = createAccountApi({ auth, config });

  const enabled = config.features.accountDeletion === 'mock' || config.features.accountDeletion === 'live';
  $('[data-deletion-disabled]').hidden = enabled;
  $('[data-deletion-mock]').hidden = config.features.accountDeletion !== 'mock';

  const signinForm = $('#privacy-signin-form');
  const deleteForm = $('#privacy-delete-form');
  bindPasswordToggles(signinForm);
  bindPasswordToggles(deleteForm);
  resetFieldErrorOnInput(signinForm);
  resetFieldErrorOnInput(deleteForm);

  // Deletion off only closes the withdrawal request. Sign-in, the data summary, the JSON export and the
  // request status still work, and the page must leave the loading view either way.
  if (!enabled) {
    for (const control of deleteForm.elements) control.disabled = true;
  }

  let currentEmail = '';
  let cachedExport = null;
  let pendingIdempotencyKey = '';

  async function refreshPrivacyState() {
    const summaryList = $('[data-export-summary]');
    const requestList = $('[data-request-list]');
    showSkeleton(summaryList, 5, { label: '내 데이터 요약을 불러오는 중…' });
    showSkeleton(requestList, 1, { label: '요청 처리 상태를 불러오는 중…' });
    const [exportRes, reqRes] = await Promise.all([
      accountApi.exportMyData(),
      accountApi.listPrivacyRequests(),
    ]);
    const exportErr = $('[data-export-err]');
    exportErr.hidden = true;
    if (exportRes.ok) {
      cachedExport = exportRes.data;
      renderSummary(summaryList, exportRes.data);
    } else {
      clearSkeleton(summaryList);
      exportErr.textContent = '개인정보 요약을 불러오지 못했습니다.';
      exportErr.hidden = false;
    }

    const reqErr = $('[data-requests-err]');
    reqErr.hidden = true;
    if (reqRes.ok) {
      renderRequests(requestList, reqRes.data?.items);
    } else {
      clearSkeleton(requestList);
      reqErr.textContent = '개인정보 요청 목록을 불러오지 못했습니다.';
      reqErr.hidden = false;
    }
  }

  signinForm.addEventListener('submit', async event => {
    event.preventDefault();
    clearFormErrors(signinForm);
    const btn = $('button[type="submit"]', signinForm);
    setBusy(btn, true, '확인 중…');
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

  async function enterManage(email, { focus = true } = {}) {
    currentEmail = email;
    $('[data-signed-in-email]').textContent = maskEmail(currentEmail);
    showView('manage', { focus });
    await refreshPrivacyState();
  }

  $('#privacy-signout-btn').addEventListener('click', async () => {
    await auth.signOut();
    currentEmail = '';
    cachedExport = null;
    pendingIdempotencyKey = '';
    showView('signin');
  });

  $('#export-btn').addEventListener('click', async () => {
    const btn = $('#export-btn');
    setBusy(btn, true, '준비 중…');
    const res = cachedExport ? { ok: true, data: cachedExport } : await accountApi.exportMyData();
    setBusy(btn, false);
    if (!res.ok) {
      const err = $('[data-export-err]');
      err.textContent = '데이터 내보내기에 실패했습니다. 잠시 후 다시 시도하세요.';
      err.hidden = false;
      return;
    }
    cachedExport = res.data;
    downloadJson(res.data);
  });

  deleteForm.addEventListener('submit', async event => {
    event.preventDefault();
    clearFormErrors(deleteForm);
    const btn = $('button[type="submit"]', deleteForm);
    setBusy(btn, true, '요청 중…');
    const result = await submitPrivacyDeletionFlow({
      auth,
      accountApi,
      config,
      input: {
        email: currentEmail,
        password: deleteForm.elements.namedItem('password').value,
        confirmText: deleteForm.elements.namedItem('confirmText').value,
        acknowledge: deleteForm.elements.namedItem('acknowledge').checked,
        idempotencyKey: pendingIdempotencyKey || undefined,
      },
    });
    setBusy(btn, false);
    if (!result.ok) {
      if (result.idempotencyKey) pendingIdempotencyKey = result.idempotencyKey;
      if (result.fieldErrors) showFieldErrors(deleteForm, result.fieldErrors);
      else if (result.error) showFormAlert(deleteForm, result.error.message);
      return;
    }
    pendingIdempotencyKey = '';
    deleteForm.reset();
    $('[data-received-status]').textContent = STATUS_KO[result.request?.status] || result.request?.status || '접수됨';
    showView('received');
  });

  // Loading view first; the sign-in form appears only when there is no website session (no flash).
  const resumed = await auth.getSessionInfo?.();
  if (resumed?.signedIn) await enterManage(resumed.email, { focus: false });
  else showView('signin', { focus: false });
}

main();

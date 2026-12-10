// Phase 5B: Online Publication, 6-Digit Join Code, Enrollment & Visibility/Deadline Management UI.
import { api, el, action, clear, createDialog, closeDialog, confirmAction, toast } from './dom.mjs';
import { svgIcon } from './icons.mjs';
import { formatDateTime } from './cloud-workspace-client.mjs';
import {
  describeEnrollmentStatus,
  describePublishError,
  describePublishStatus
} from './cloud-publish-client.mjs';

const ENROLLMENT_FILTERS = Object.freeze([
  ['', '전체'],
  ['pending', '승인 대기'],
  ['active', '수강 중'],
  ['rejected', '거절됨'],
  ['blocked', '차단됨']
]);

function createStatusPill(text, tone = '', iconName = '') {
  const pill = el('span', `pill cloud-ws-pill${tone ? ` ${tone}` : ''}`);
  if (tone) pill.setAttribute('data-tone', tone);
  if (iconName) pill.append(svgIcon(iconName, 'cloud-ws-pill-icon'));
  pill.append(el('span', '', text));
  return pill;
}

function toLocalDateTimeValue(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function toIsoOrNull(localValue) {
  const trimmed = String(localValue || '').trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

function collectProblems(workspace) {
  const list = [];
  const lessons = Array.isArray(workspace?.lessons) ? workspace.lessons : [];
  for (const lesson of lessons) {
    const lessonTitle = lesson?.title || '수업';
    for (const problem of (Array.isArray(lesson?.problems) ? lesson.problems : [])) {
      if (!problem?.id) continue;
      list.push({
        id: problem.id,
        title: problem.title || '이름 없는 문제',
        lessonTitle
      });
    }
  }
  return list;
}

export function createPublishStatusBadge(publication, { onClick } = {}) {
  const meta = describePublishStatus(publication);
  const button = action(meta.shortLabel, onClick || (() => {}), 'button subtle compact cloud-publish-badge', meta.icon);
  button.setAttribute('data-tone', meta.tone || 'neutral');
  button.setAttribute('data-publish-status', meta.code);
  button.title = meta.detail;
  return button;
}

export async function openCloudPublishDialog({
  client,
  cloudWorkspaceId,
  workspace = null,
  initialTab = 'publish',
  onUpdated = () => {},
  clipboardWrite = text => api.invoke?.('clipboard:write-text', text)
} = {}) {
  return new Promise(resolve => {
    const previous = document.activeElement;
    const dialog = createDialog('app-settings-dialog cloud-publish-dialog', { labelledBy: 'cloud-publish-title' });
    const shell = el('div', 'lesson-settings-form cloud-publish-shell');

    const header = el('header', 'add-problem-head');
    const title = el('h2', '', '온라인 게시 및 수강생 관리');
    title.id = 'cloud-publish-title';
    const subtitle = el('p', 'small-muted', workspace?.title ? `「${workspace.title}」` : '클라우드 워크스페이스');
    header.append(title, subtitle);

    const errorBanner = el('div', 'test-card field-warning cloud-publish-error-banner');
    errorBanner.setAttribute('role', 'alert');
    errorBanner.hidden = true;

    const tabsNav = el('div', 'row-buttons cloud-publish-tabs');
    tabsNav.setAttribute('role', 'tablist');
    const body = el('div', 'lesson-settings-body cloud-publish-body');
    const footer = el('footer', 'lesson-settings-foot');
    const closeBtn = action('닫기', () => finish(state.publication), 'button subtle');
    const footerButtons = el('div', 'row-buttons');
    footerButtons.append(closeBtn);
    footer.append(footerButtons);

    shell.append(header, errorBanner, tabsNav, body, footer);
    dialog.append(shell);

    const state = {
      activeTab: initialTab,
      busy: false,
      publication: null,
      validation: null,
      selection: null,
      selectionError: null,
      selectionLoading: false,
      selectedLessonIds: new Set(),
      oneTimeJoinCode: null, // Shown once immediately after issuance, cleared on close.
      enrollments: [],
      enrollmentFilter: '',
      expandedVisibilityId: null,
      visibilityMap: new Map(), // `${enrollmentId}:${problemId}` -> boolean
      snapshots: [],
      deadlineValues: new Map() // problemId -> iso string | null
    };

    const problems = collectProblems(workspace);
    const lessons = Array.isArray(workspace?.lessons) ? workspace.lessons.filter(l => typeof l?.id === 'string' && l.id) : [];
    let closed = false;

    function clearError() {
      clear(errorBanner);
      errorBanner.hidden = true;
    }

    function showPublishError(err) {
      const info = describePublishError(err);
      clear(errorBanner);
      errorBanner.append(
        el('strong', '', info.title),
        el('p', 'small-muted', info.message)
      );
      errorBanner.hidden = false;
      toast(info.message, info.isPlanLimit ? 'warning' : 'error');
    }

    function finish(result) {
      if (closed || state.busy) return;
      closed = true;
      state.oneTimeJoinCode = null;
      closeDialog(dialog, previous);
      resolve(result);
    }

    function renderTabs() {
      clear(tabsNav);
      const pendingCount = state.publication?.pendingStudents || 0;
      const tabDefs = [
        ['publish', '게시 및 설정'],
        ['join-code', '입장 코드'],
        ['enrollments', pendingCount > 0 ? `수강생 관리 (${pendingCount} 대기)` : '수강생 관리'],
        ['schedule-history', '마감 · 이력']
      ];
      for (const [id, label] of tabDefs) {
        const btn = action(label, () => {
          if (state.busy) return;
          state.activeTab = id;
          if (id !== 'join-code') state.oneTimeJoinCode = null;
          renderTabs();
          renderBody();
          if (id === 'enrollments') loadEnrollments();
          if (id === 'schedule-history') loadSnapshots();
        }, state.activeTab === id ? 'button primary compact' : 'button subtle compact');
        btn.disabled = state.busy;
        btn.setAttribute('role', 'tab');
        btn.setAttribute('aria-selected', state.activeTab === id ? 'true' : 'false');
        tabsNav.append(btn);
      }
    }

    async function loadSelection() {
      state.selection = null;
      state.selectionError = null;
      state.selectedLessonIds = new Set();
      state.selectionLoading = true;
      if (!closed && state.activeTab === 'publish') renderBody();
      try {
        const res = await client.getLessonSelection(cloudWorkspaceId);
        if (closed) return;
        if (!res?.ok || !res.selection) {
          state.selectionError = res?.error || { code: 'invalid_response' };
          return;
        }
        const selection = res.selection;
        const localIds = new Set(lessons.map(l => l.id));
        if (selection.workspaceId !== cloudWorkspaceId || !Array.isArray(selection.localIds)
          || !Array.isArray(selection.missingCloudIds) || !Number.isSafeInteger(selection.draftRevision)
          || !Number.isSafeInteger(selection.localRevision) || !Number.isSafeInteger(selection.settingsRevision)
          || selection.draftRevision < 1 || selection.localRevision < 1 || selection.settingsRevision < 1
          || new Set(selection.localIds).size !== selection.localIds.length
          || selection.localIds.some(id => !localIds.has(id))) {
          state.selectionError = { code: 'revision_conflict' };
          return;
        }
        state.selection = selection;
        state.selectedLessonIds = new Set(selection.localIds);
      } catch (error) {
        state.selectionError = error;
      } finally {
        state.selectionLoading = false;
        if (!closed && state.activeTab === 'publish') renderBody();
      }
    }

    function renderLessonSelection() {
      const card = el('section', 'test-card cloud-publish-validation-card');
      const head = el('div', 'row-buttons');
      const refresh = action('게시 목록 새로고침', async () => {
        if (state.busy || state.selectionLoading) return;
        if (state.selection && !await confirmAction('게시 목록을 다시 불러올까요?', '새로고침', {
          detail: '현재 선택 변경 사항은 사라지고 서버의 게시 목록으로 돌아갑니다.'
        })) return;
        clearError();
        await loadSelection();
      }, 'button subtle compact', 'refresh');
      refresh.disabled = state.busy || state.selectionLoading;
      head.append(el('strong', '', '게시할 수업 선택'), refresh);
      card.append(head);
      if (state.selectionLoading) {
        card.append(el('p', 'small-muted', '서버의 게시 수업 목록을 확인하는 중…'));
        return card;
      }
      const selection = state.selection;
      if (!selection) {
        const msg = state.selectionError?.code === 'precondition_failed'
          ? '저장 및 클라우드 동기화를 완료한 뒤 게시 관리 화면을 다시 열어 주세요.'
          : state.selectionError ? describePublishError(state.selectionError).message : '게시 목록을 불러오지 못했습니다.';
        card.append(el('p', 'field-warning', msg), el('p', 'small-muted', '목록 확인 전에는 게시하지 않습니다.'));
        return card;
      }
      const complete = selection.complete === true && selection.missingCloudIds.length === 0;
      const scheduled = state.publication?.status === 'scheduled' || !!state.publication?.scheduledStartAt || !!state.publication?.scheduledEndAt;
      const blocked = state.busy || !complete || scheduled;
      if (!complete) card.append(el('p', 'field-warning', `현재 초안에서 기존 게시 수업 ${selection.missingCloudIds.length}개를 찾지 못했습니다. 누락 수업을 복원하기 전에는 게시할 수 없습니다.`));
      if (scheduled) card.append(el('p', 'field-warning', '예약 게시 설정을 먼저 정리해 주세요.'));
      const selected = state.selectedLessonIds;
      const published = new Set(selection.localIds);
      const row = el('div', 'row-buttons');
      const all = action('전체 선택', () => {
        if (blocked || state.busy) return;
        state.selectedLessonIds = new Set(lessons.map(l => l.id));
        renderBody();
      }, 'button subtle compact');
      const none = action('선택 해제', () => {
        if (blocked || state.busy) return;
        state.selectedLessonIds = new Set();
        renderBody();
      }, 'button subtle compact');
      all.disabled = none.disabled = blocked;
      row.append(all, none);
      card.append(row);
      for (const lesson of lessons) {
        const label = el('label', 'field checkbox-field');
        const check = el('input');
        check.type = 'checkbox';
        check.checked = selected.has(lesson.id);
        check.disabled = blocked;
        check.setAttribute('data-publish-lesson-id', lesson.id);
        check.addEventListener('change', () => {
          if (blocked || state.busy) return;
          if (check.checked) selected.add(lesson.id); else selected.delete(lesson.id);
          renderBody();
          // Preserve keyboard focus when the panel is reconstructed.
          Array.from(body.querySelectorAll?.('[data-publish-lesson-id]') || []).find(node => node.getAttribute('data-publish-lesson-id') === lesson.id)?.focus();
        });
        label.append(check, el('span', '', `${lesson.title || '이름 없는 수업'} · 문제 ${lesson.problems?.length || 0}개`),
          createStatusPill(published.has(lesson.id) ? '현재 게시본 포함' : '미게시', published.has(lesson.id) ? 'ok' : ''));
        card.append(label);
      }
      const removed = selection.localIds.filter(id => !selected.has(id));
      const count = lessons.filter(l => selected.has(l.id)).reduce((n,l) => n + (l.problems?.length || 0), 0);
      const summary = el('p', 'small-muted', `선택 ${selected.size}/${lessons.length}개 수업 · 문제 ${count}개`);
      summary.setAttribute('role', 'status');
      card.append(summary);
      if (removed.length) card.append(el('p', 'field-warning', `기존 게시 수업 ${removed.length}개가 새 게시본에서 제외됩니다. 기존 학습 기록을 삭제하는 작업은 아닙니다.`));
      const publishBtn = action('선택 수업 게시', async () => {
        if (state.busy || blocked || !selected.size || state.selection !== selection) return;
        const ids = lessons.filter(l => selected.has(l.id)).map(l => l.id);
        if (!ids.length || ids.length !== selected.size) return;
        state.busy = true;
        clearError();
        renderTabs(); renderBody();
        try {
          const detail = removed.length
            ? `기존 게시 수업 ${removed.length}개가 새 게시본에서 제외됩니다. 선택한 ${ids.length}개 수업만 게시할까요?`
            : `선택한 ${ids.length}개 수업만 새 게시본에 포함합니다.`;
          if (!await confirmAction('선택한 수업을 게시할까요?', '게시', { detail, warning: removed.length > 0 })) return;
          if (closed) return;
          const res = await client.publishLocalSelection({ cloudWorkspaceId, localLessonIds: ids,
            expectedDraftRevision: selection.draftRevision, expectedLocalRevision: selection.localRevision,
            expectedSettingsRevision: selection.settingsRevision });
          // Never retry an uncertain or failed write using a newer revision.
          state.selection = null;
          state.selectedLessonIds = new Set();
          if (!res?.ok) {
            state.selectionError = res?.error || { code: 'invalid_response' };
            showPublishError(state.selectionError);
            return;
          }
          state.publication = res.publication;
          onUpdated(state.publication);
          toast('선택한 수업을 온라인으로 게시했습니다.', 'success');
          await loadSelection();
        } catch (error) {
          state.selection = null;
          state.selectionError = error;
          showPublishError(error);
        } finally {
          state.busy = false;
          if (!closed) { renderTabs(); renderBody(); }
        }
      }, 'button primary', 'export');
      publishBtn.disabled = blocked || !selected.size || selected.size > 500;
      card.append(publishBtn);
      return card;
    }

    function renderPublishTab() {
      const pub = state.publication;
      const statusMeta = describePublishStatus(pub);

      const statusCard = el('section', 'test-card cloud-publish-status-card');
      const statusRow = el('div', 'row-buttons');
      statusRow.append(
        createStatusPill(statusMeta.label, statusMeta.tone, statusMeta.icon),
        el('span', 'small-muted', pub?.publishedDraftRevision != null
          ? `게시 스냅샷 초안 v${pub.publishedDraftRevision}`
          : '게시된 스냅샷 없음'),
        el('span', 'small-muted', pub?.currentDraftRevision != null
          ? `현재 초안 v${pub.currentDraftRevision}`
          : '')
      );
      statusCard.append(statusRow, el('p', 'small-muted', statusMeta.detail));

      if (statusMeta.hasUnpublishedChanges) {
        const notice = el('p', 'field-warning', '초안이 마지막 게시 이후 변경되었습니다. 최신 초안으로 재게시하면 학생에게 반영됩니다.');
        notice.setAttribute('role', 'status');
        statusCard.append(notice);
      }

      const actionsRow = el('div', 'row-buttons');
      if (pub?.isLive || pub?.status === 'scheduled') {
        const stopBtn = action('게시 중지', async () => {
          if (state.busy) return;
          if (!await confirmAction('온라인 게시를 중지할까요?', '게시 중지', {
            detail: '중지하면 새 학생이 입장 코드로 참여할 수 없으며, 언제든 다시 게시할 수 있습니다.'
          })) return;
          clearError();
          state.busy = true;
          renderBody();
          try {
            const res = await client.unpublish(cloudWorkspaceId);
            if (!res?.ok) { showPublishError(res?.error); return; }
            state.publication = res.publication;
            onUpdated(state.publication);
            toast('온라인 게시를 중지했습니다.', 'info');
            await loadSelection();
          } finally {
            state.busy = false;
            if (!closed) { renderTabs(); renderBody(); }
          }
        }, 'button danger');
        stopBtn.disabled = state.busy;
        actionsRow.append(stopBtn);
      }

      statusCard.append(actionsRow);
      body.append(statusCard, renderLessonSelection());

      // Pre-publish validation section
      const valCard = el('section', 'test-card cloud-publish-validation-card');
      const valHead = el('div', 'row-buttons');
      valHead.append(
        el('strong', '', '전체 초안 유효성 검사 (참고)'),
        action('다시 검사', async () => {
          clearError();
          const res = await client.validate(cloudWorkspaceId);
          if (res?.ok) { state.validation = res; renderBody(); }
          else showPublishError(res?.error);
        }, 'button subtle compact', 'refresh')
      );
      valCard.append(valHead, el('p', 'small-muted', '전체 초안 검사 결과입니다. 선택 게시 요청은 선택한 수업만 별도로 검사합니다.'));
      if (!state.validation) {
        valCard.append(el('p', 'small-muted', '유효성을 확인하는 중…'));
      } else {
        const { valid, issues = [], summary = {} } = state.validation;
        valCard.append(el('p', 'small-muted',
          `수업 ${summary.lessonsCount ?? 0}개 · 문제 ${summary.problemsCount ?? 0}개 · 비공개 공식 테스트 ${summary.hiddenTestsCount ?? 0}개`));
        if (!issues.length) {
          valCard.append(createStatusPill('게시 가능 · 문제 없음', 'ok', 'checkCircle'));
        } else {
          valCard.append(createStatusPill(valid ? '경고 있음 (게시 가능)' : '오류 수정 필요', valid ? 'warn' : 'err', 'warning'));
          const ul = el('ul', 'cloud-publish-issue-list');
          for (const issue of issues) {
            const li = el('li', issue.level === 'error' ? 'field-warning' : 'small-muted',
              `${issue.level === 'error' ? '[오류] ' : '[경고] '}${issue.message}`);
            ul.append(li);
          }
          valCard.append(ul);
        }
      }
      body.append(valCard);

      // Publication settings section
      const settingsCard = el('section', 'test-card cloud-publish-settings-card');
      settingsCard.append(el('strong', '', '게시 설정'));

      const approvalLabel = el('label', 'field checkbox-field');
      const approvalCheck = el('input');
      approvalCheck.type = 'checkbox';
      approvalCheck.checked = true;
      approvalCheck.disabled = true;
      approvalLabel.append(approvalCheck, el('span', '', '교사 승인 필수 (승인 후 수강 시작)'));

      const joinLabel = el('label', 'field checkbox-field');
      const joinCheck = el('input');
      joinCheck.type = 'checkbox';
      joinCheck.checked = pub?.joinEnabled !== false;
      joinLabel.append(joinCheck, el('span', '', '입장 코드로 새 학생 참여 허용'));

      const startField = el('label', 'field');
      const startInput = el('input', 'field-input');
      startInput.type = 'datetime-local';
      startInput.value = toLocalDateTimeValue(pub?.scheduledStartAt);
      startField.append(el('span', 'field-label', '예약 게시 시작 시각 (선택 · Pro 이상)'), startInput);

      const endField = el('label', 'field');
      const endInput = el('input', 'field-input');
      endInput.type = 'datetime-local';
      endInput.value = toLocalDateTimeValue(pub?.scheduledEndAt);
      endField.append(el('span', 'field-label', '예약 게시 종료 시각 (선택 · Pro 이상)'), endInput);

      const saveSettingsBtn = action('설정 저장', async () => {
        if (state.busy) return;
        clearError();
        state.busy = true;
        try {
          const res = await client.updateSettings({
            cloudWorkspaceId,
            approvalRequired: true,
            joinEnabled: joinCheck.checked,
            scheduledStartAt: toIsoOrNull(startInput.value),
            scheduledEndAt: toIsoOrNull(endInput.value)
          });
          if (!res?.ok) { showPublishError(res?.error); return; }
          state.publication = res.publication;
          onUpdated(state.publication);
          toast('게시 설정을 저장했습니다.', 'success');
          await loadSelection();
        } finally {
          state.busy = false;
          if (!closed) { renderTabs(); renderBody(); }
        }
      }, 'button subtle');
      saveSettingsBtn.disabled = state.busy;

      const settingsActions = el('div', 'row-buttons');
      settingsActions.append(saveSettingsBtn);
      settingsCard.append(approvalLabel, joinLabel, startField, endField, settingsActions);
      body.append(settingsCard);
    }

    function renderJoinCodeTab() {
      const pub = state.publication;
      const meta = pub?.activeJoinCode;
      const card = el('section', 'test-card cloud-publish-joincode-card');
      card.append(el('strong', '', '6자리 입장 코드'));
      card.append(el('p', 'small-muted', '학생은 ClassTime Student 시작 화면에서 6자리 숫자 입장 코드를 입력해 이 수업에 참여할 수 있습니다.'));

      if (meta?.hasActiveCode) {
        const info = el('div', 'cloud-publish-joincode-meta');
        info.append(
          createStatusPill('활성 입장 코드 있음', 'ok', 'key'),
          el('p', 'small-muted', `발급 시각: ${formatDateTime(meta.createdAt)} · 만료: ${meta.expiresAt ? formatDateTime(meta.expiresAt) : '만료 없음'}`),
          el('p', 'small-muted', '보안을 위해 발급이 끝난 코드는 다시 조회할 수 없습니다. 새 코드를 발급하면 기존 코드는 폐기됩니다.')
        );
        card.append(info);
      } else {
        card.append(el('p', 'small-muted', '현재 활성화된 입장 코드가 없습니다.'));
      }

      if (state.oneTimeJoinCode?.code) {
        const onceBox = el('div', 'test-card cloud-publish-joincode-once');
        onceBox.setAttribute('role', 'status');
        const codeText = el('strong', 'cloud-publish-joincode-value', state.oneTimeJoinCode.code);
        const copyBtn = action('코드 복사', async () => {
          try {
            await clipboardWrite(state.oneTimeJoinCode.code);
            toast('6자리 입장 코드를 클립보드에 복사했습니다.', 'success');
          } catch {
            toast('클립보드에 복사하지 못했습니다.', 'error');
          }
        }, 'button primary compact');
        const codeRow = el('div', 'row-buttons');
        codeRow.append(codeText, copyBtn);
        onceBox.append(
          el('p', 'small-muted', '새 입장 코드가 발급되었습니다 (이 창을 닫으면 원문은 다시 볼 수 없습니다):'),
          codeRow
        );
        card.append(onceBox);
      }

      const actions = el('div', 'row-buttons');
      const issueLabel = meta?.hasActiveCode ? '새 입장 코드 재발급' : '6자리 입장 코드 발급';
      const issueBtn = action(issueLabel, async () => {
        if (state.busy) return;
        clearError();
        state.busy = true;
        renderBody();
        try {
          const res = await client.issueJoinCode({
            cloudWorkspaceId,
            revokeExisting: Boolean(meta?.hasActiveCode)
          });
          if (!res?.ok) { showPublishError(res?.error); return; }
          state.oneTimeJoinCode = res.joinCode;
          const refreshed = await client.getStatus(cloudWorkspaceId);
          if (refreshed?.ok) {
            state.publication = refreshed.publication;
            onUpdated(state.publication);
          }
          toast('6자리 입장 코드를 발급했습니다.', 'success');
        } finally {
          state.busy = false;
          if (!closed) { renderTabs(); renderBody(); }
        }
      }, 'button primary', 'key');
      issueBtn.disabled = state.busy;
      actions.append(issueBtn);

      if (meta?.hasActiveCode && meta.joinCodeId) {
        const revokeBtn = action('입장 코드 폐기', async () => {
          if (state.busy) return;
          if (!await confirmAction('현재 입장 코드를 즉시 폐기할까요?', '코드 폐기', {
            detail: '폐기된 코드로는 더 이상 새 학생이 입장할 수 없습니다.'
          })) return;
          clearError();
          state.busy = true;
          renderBody();
          try {
            const res = await client.revokeJoinCode({ cloudWorkspaceId, joinCodeId: meta.joinCodeId });
            if (!res?.ok) { showPublishError(res?.error); return; }
            state.oneTimeJoinCode = null;
            const refreshed = await client.getStatus(cloudWorkspaceId);
            if (refreshed?.ok) {
              state.publication = refreshed.publication;
              onUpdated(state.publication);
            }
            toast('입장 코드를 폐기했습니다.', 'info');
          } finally {
            state.busy = false;
            if (!closed) { renderTabs(); renderBody(); }
          }
        }, 'button danger');
        revokeBtn.disabled = state.busy;
        actions.append(revokeBtn);
      }

      card.append(actions);
      body.append(card);
    }

    async function loadEnrollments() {
      const res = await client.listEnrollments({
        cloudWorkspaceId,
        ...(state.enrollmentFilter ? { status: state.enrollmentFilter } : {})
      });
      if (!res?.ok) { showPublishError(res?.error); return; }
      state.enrollments = res.items || [];
      if (!closed && state.activeTab === 'enrollments') renderBody();
    }

    async function handleEnrollmentStatus(enrollmentId, status) {
      if (state.busy) return;
      clearError();
      state.busy = true;
      renderBody();
      try {
        const res = await client.updateEnrollment({ cloudWorkspaceId, enrollmentId, status });
        if (!res?.ok) { showPublishError(res?.error); return; }
        const refreshed = await client.getStatus(cloudWorkspaceId);
        if (refreshed?.ok) {
          state.publication = refreshed.publication;
          onUpdated(state.publication);
        }
        await loadEnrollments();
        toast('수강생 상태를 변경했습니다.', 'success');
      } finally {
        state.busy = false;
        if (!closed) { renderTabs(); renderBody(); }
      }
    }

    function renderEnrollmentsTab() {
      const pub = state.publication;
      const limitText = pub?.studentLimit != null
        ? `${pub.activeStudents ?? 0} / ${pub.studentLimit}명`
        : `${pub?.activeStudents ?? 0}명`;
      const summary = el('div', 'row-buttons cloud-publish-enrollment-summary');
      summary.append(
        el('span', 'small-muted', `활성 수강생: ${limitText}`),
        el('span', 'small-muted', `승인 대기: ${pub?.pendingStudents ?? 0}명`)
      );
      body.append(summary);

      const filterBar = el('div', 'row-buttons cloud-publish-filter-bar');
      for (const [value, label] of ENROLLMENT_FILTERS) {
        const btn = action(label, () => {
          state.enrollmentFilter = value;
          loadEnrollments();
        }, state.enrollmentFilter === value ? 'button primary compact' : 'button subtle compact');
        filterBar.append(btn);
      }
      filterBar.append(action('새로 고침', loadEnrollments, 'button subtle compact', 'refresh'));
      body.append(filterBar);

      if (!state.enrollments.length) {
        body.append(el('p', 'empty-message small-muted', '해당 조건의 수강생이 없습니다.'));
        return;
      }

      for (const enrollment of state.enrollments) {
        const row = el('section', 'test-card cloud-publish-enrollment-row');
        const statusInfo = describeEnrollmentStatus(enrollment.status);
        const top = el('div', 'row-buttons');
        top.append(
          el('strong', '', enrollment.displayName),
          createStatusPill(statusInfo.label, statusInfo.tone),
          el('span', 'small-muted', `요청: ${formatDateTime(enrollment.requestedAt)}`)
        );

        const rowActions = el('div', 'row-buttons');
        if (enrollment.status !== 'active') {
          const approveBtn = action('승인', () => handleEnrollmentStatus(enrollment.id, 'active'), 'button primary compact');
          approveBtn.disabled = state.busy;
          rowActions.append(approveBtn);
        }
        if (enrollment.status === 'pending') {
          const rejectBtn = action('거절', () => handleEnrollmentStatus(enrollment.id, 'rejected'), 'button subtle compact');
          rejectBtn.disabled = state.busy;
          rowActions.append(rejectBtn);
        }
        if (enrollment.status !== 'blocked') {
          const blockBtn = action('차단', () => handleEnrollmentStatus(enrollment.id, 'blocked'), 'button danger compact');
          blockBtn.disabled = state.busy;
          rowActions.append(blockBtn);
        }
        if (problems.length) {
          const visOpen = state.expandedVisibilityId === enrollment.id;
          rowActions.append(action(visOpen ? '문제 공개 닫기' : '문제별 공개 설정', () => {
            state.expandedVisibilityId = visOpen ? null : enrollment.id;
            renderBody();
          }, 'button subtle compact'));
        }

        row.append(top, rowActions);

        if (state.expandedVisibilityId === enrollment.id && problems.length) {
          const visBox = el('div', 'cloud-publish-visibility-box');
          visBox.append(el('p', 'small-muted', '이 학생에게 개별 문제를 공개하거나 숨길 수 있습니다:'));
          for (const problem of problems) {
            const key = `${enrollment.id}:${problem.id}`;
            const currentVisible = state.visibilityMap.has(key) ? state.visibilityMap.get(key) : true;
            const item = el('div', 'row-buttons');
            item.append(el('span', 'small-muted', `${problem.lessonTitle} · ${problem.title}`));
            const toggleBtn = action(currentVisible ? '공개 중 (숨기기)' : '숨김 (공개하기)', async () => {
              clearError();
              const nextVisible = !currentVisible;
              const res = await client.setProblemVisibility({
                cloudWorkspaceId,
                enrollmentId: enrollment.id,
                problemId: problem.id,
                visible: nextVisible
              });
              if (!res?.ok) { showPublishError(res?.error); return; }
              state.visibilityMap.set(key, nextVisible);
              toast(`${problem.title} 문제를 ${nextVisible ? '공개' : '숨김'} 처리했습니다.`, 'info');
              renderBody();
            }, currentVisible ? 'button subtle compact' : 'button primary compact');
            item.append(toggleBtn);
            visBox.append(item);
          }
          row.append(visBox);
        }

        body.append(row);
      }
    }

    async function loadSnapshots() {
      const res = await client.listSnapshots({ cloudWorkspaceId });
      if (!res?.ok) { showPublishError(res?.error); return; }
      state.snapshots = res.items || [];
      if (!closed && state.activeTab === 'schedule-history') renderBody();
    }

    function renderScheduleHistoryTab() {
      const deadlineCard = el('section', 'test-card cloud-publish-deadlines-card');
      deadlineCard.append(el('strong', '', '문제별 마감 시각'));
      if (!problems.length) {
        deadlineCard.append(el('p', 'small-muted', '마감 시각을 설정할 문제가 없습니다.'));
      } else {
        for (const problem of problems) {
          const row = el('div', 'row-buttons cloud-publish-deadline-row');
          const input = el('input', 'field-input');
          input.type = 'datetime-local';
          input.value = toLocalDateTimeValue(state.deadlineValues.get(problem.id));
          input.setAttribute('aria-label', `${problem.title} 마감 시각`);
          const saveBtn = action('마감 저장', async () => {
            clearError();
            const dueAt = toIsoOrNull(input.value);
            const res = await client.setProblemDeadline({
              cloudWorkspaceId,
              problemId: problem.id,
              dueAt
            });
            if (!res?.ok) { showPublishError(res?.error); return; }
            state.deadlineValues.set(problem.id, res.deadline?.dueAt ?? null);
            toast(`${problem.title} 마감 시각을 저장했습니다.`, 'success');
          }, 'button subtle compact');
          const clearBtn = action('해제', async () => {
            clearError();
            input.value = '';
            const res = await client.setProblemDeadline({
              cloudWorkspaceId,
              problemId: problem.id,
              dueAt: null
            });
            if (!res?.ok) { showPublishError(res?.error); return; }
            state.deadlineValues.set(problem.id, null);
            toast(`${problem.title} 마감 시각을 해제했습니다.`, 'info');
          }, 'button subtle compact');
          row.append(el('span', 'small-muted', `${problem.lessonTitle} · ${problem.title}`), input, saveBtn, clearBtn);
          deadlineCard.append(row);
        }
      }
      body.append(deadlineCard);

      const historyCard = el('section', 'test-card cloud-publish-snapshots-card');
      historyCard.append(el('strong', '', '게시 스냅샷 이력'));
      if (!state.snapshots.length) {
        historyCard.append(el('p', 'small-muted', '생성된 게시 스냅샷이 없습니다.'));
      } else {
        for (const snap of state.snapshots) {
          const item = el('div', 'row-buttons');
          item.append(
            createStatusPill(`v${snap.versionNumber ?? '?'}`, '', 'history'),
            el('span', 'small-muted', `초안 r${snap.sourceDraftRevision ?? '?'}`),
            el('span', 'small-muted', `봉인: ${formatDateTime(snap.sealedAt || snap.createdAt)}`)
          );
          historyCard.append(item);
        }
      }
      body.append(historyCard);
    }

    function renderBody() {
      clear(body);
      if (state.activeTab === 'publish') renderPublishTab();
      else if (state.activeTab === 'join-code') renderJoinCodeTab();
      else if (state.activeTab === 'enrollments') renderEnrollmentsTab();
      else renderScheduleHistoryTab();
    }

    dialog.addEventListener('cancel', event => { event.preventDefault(); finish(state.publication); });
    dialog.addEventListener('close', () => finish(state.publication));
    document.body.append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.open = true;

    renderTabs();
    renderBody();

    Promise.all([
      client.getStatus(cloudWorkspaceId),
      client.validate(cloudWorkspaceId)
    ]).then(([pubRes, valRes]) => {
      if (closed) return;
      if (pubRes?.ok) state.publication = pubRes.publication;
      else if (pubRes?.error) showPublishError(pubRes.error);
      if (valRes?.ok) state.validation = valRes;
      renderTabs();
      renderBody();
      void loadSelection();
      if (state.activeTab === 'enrollments') loadEnrollments();
      if (state.activeTab === 'schedule-history') loadSnapshots();
    }).catch(err => {
      if (!closed) showPublishError(err);
    });
  });
}

// 게시·학생 관리: what is published, the join code, the students and the deadlines of one online lecture.
import { api, el, action, clear, closeDialog, confirmAction, toast } from './dom.mjs';
import { svgIcon } from './icons.mjs';
import { formatDateTime } from './cloud-workspace-client.mjs';
import { createOnlineDialog, emptyState, field, loadingState, moreMenu, pill, section, segmented, select } from './online-ui.mjs';
import {
  describeEnrollmentStatus,
  describePublishError,
  describePublishStatus
} from './cloud-publish-client.mjs';

const ENROLLMENT_FILTERS = Object.freeze([
  ['', '전체'],
  ['pending', '승인 대기'],
  ['active', '참여 중'],
  ['rejected', '거절됨'],
  ['blocked', '차단됨']
]);
const ENROLLMENT_ORDER = { pending: 0, active: 1, rejected: 2, blocked: 3, withdrawn: 4 };
const SUBTITLES = {
  publish: '학생에게 보일 수업을 고르고 게시합니다.',
  'join-code': '학생이 이 강의에 들어올 때 쓰는 숫자 6자리입니다.',
  enrollments: '참여 신청을 승인하고 학생별로 볼 수 있는 문제를 정합니다.',
  deadlines: '문제마다 제출 마감 시각을 정합니다.'
};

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

function dateTimeInput(value, label) {
  const input = el('input', 'field-input');
  input.type = 'datetime-local';
  input.value = value || '';
  input.setAttribute('aria-label', label);
  return input;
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
  settleSync = null,
  clipboardWrite = text => api.invoke?.('clipboard:write-text', text),
  // Page mode (강의 운영): drawn into host, limited to some tabs; a link to another tab asks onNavigate.
  host = null,
  tabs: allowedTabs = null,
  title: pageTitle = '',
  onNavigate = null,
  onController = null
} = {}) {
  return new Promise(resolve => {
    const previous = document.activeElement;
    const ui = createOnlineDialog({ id: `cloud-publish-title-${allowedTabs ? allowedTabs.join('-') : 'all'}`, title: pageTitle || '게시·학생 관리', subtitle: SUBTITLES.publish, className: 'cloud-publish-dialog', host });
    const { dialog, body } = ui;
    const tabAllowed = id => !allowedTabs || allowedTabs.includes(id);
    const firstTab = SUBTITLES[initialTab] && tabAllowed(initialTab) ? initialTab : (allowedTabs?.[0] || 'publish');

    const state = {
      tab: firstTab,
      busy: false,
      busyText: '',
      publication: null,
      statusError: '',
      validation: null,
      validationError: '',
      selection: null,
      selectionError: null,
      selectionLoading: true,
      selectedLessonIds: new Set(),
      oneTimeJoinCode: null, // Shown once immediately after issuance, cleared on tab change and close.
      enrollments: null,
      enrollmentsError: '',
      enrollmentCursor: null,
      enrollmentFilter: '',
      enrollmentQuery: '',
      visibilityFor: null,
      visibilityMap: new Map(), // `${enrollmentId}:${problemId}` -> boolean, only what was set in this window
      snapshots: null,
      snapshotsError: '',
      deadlineSaved: new Map(), // problemId -> iso string | null, only what was saved in this window
      deadlineDrafts: new Map(),
      bulkScope: '',
      bulkValue: '',
      // What the teacher typed in 예약 게시 but did not save: the panel is redrawn after every change
      // (a finished load, a page shown again) and used to wipe these inputs.
      scheduleDraft: null
    };

    const lessons = Array.isArray(workspace?.lessons) ? workspace.lessons.filter(l => typeof l?.id === 'string' && l.id) : [];
    const problemsOf = lesson => (Array.isArray(lesson?.problems) ? lesson.problems : []).filter(p => p?.id);
    const problemCount = lessons.reduce((n, lesson) => n + problemsOf(lesson).length, 0);
    let closed = false;
    let enrollmentToken = 0;

    function showPublishError(err) {
      const info = describePublishError(err);
      ui.showError(info.title, info.message);
    }

    function finish({ force = false } = {}) {
      if (closed || (state.busy && !force)) return;
      closed = true;
      state.oneTimeJoinCode = null;
      if (ui.embedded) dialog.remove();
      else closeDialog(dialog, previous);
      resolve(state.publication);
    }

    // One write at a time: every control is disabled while it runs and a thrown error is shown like a refused one.
    async function run(text, task) {
      if (state.busy) return;
      ui.clearError();
      state.busy = true;
      state.busyText = text;
      render();
      try {
        await task();
      } catch (error) {
        showPublishError(error);
      } finally {
        state.busy = false;
        state.busyText = '';
        render();
      }
    }

    function setPublication(publication) {
      state.publication = publication;
      onUpdated(publication);
    }

    async function refreshStatus() {
      const res = await client.getStatus(cloudWorkspaceId);
      if (res?.ok) { state.statusError = ''; setPublication(res.publication); }
      return res;
    }

    function selectTab(id) {
      if (state.busy) return;
      if (!tabAllowed(id)) { onNavigate?.(id); return; }
      state.tab = id;
      state.oneTimeJoinCode = null;
      state.visibilityFor = null;
      ui.clearError();
      body.scrollTop = 0;
      render();
      if (id === 'enrollments') void loadEnrollments();
    }

    // ---------- 게시 ----------

    async function loadSelection() {
      state.selection = null;
      state.selectionError = null;
      state.selectedLessonIds = new Set();
      state.selectionLoading = true;
      render();
      try {
        // The list is compared with the saved lecture: send the last edits first instead of refusing.
        await settleSync?.();
        if (closed) return;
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
        render();
      }
    }

    const hasSchedule = () => state.publication?.status === 'scheduled' || !!state.publication?.scheduledStartAt || !!state.publication?.scheduledEndAt;
    const selectionComplete = selection => selection.complete === true && selection.missingCloudIds.length === 0;
    const publishBlocked = () => state.busy || !state.selection || !selectionComplete(state.selection) || hasSchedule();

    function renderStatusStrip() {
      const pub = state.publication;
      if (!pub) return state.statusError
        ? emptyState('게시 상태를 확인하지 못했습니다', state.statusError, action('다시 시도', () => loadAll(), 'button compact', 'refresh'))
        : loadingState('게시 상태를 확인하는 중…', { rows: 1 });
      const meta = describePublishStatus(pub);
      const strip = el('div', `online-note cloud-publish-status${meta.tone === 'warn' ? ' is-warn' : ''}`);
      const text = el('div', 'online-row-main');
      const line = el('span', 'online-row-title');
      line.append(pill(meta.label, meta.tone, meta.icon));
      text.append(line, el('span', '', meta.detail));
      strip.append(text);
      if (pub.isLive && !pub.activeJoinCode?.hasActiveCode) {
        strip.append(action('입장 코드 만들기', () => selectTab('join-code'), 'button compact', 'key'));
      }
      return strip;
    }

    function renderLessonSelection() {
      const refresh = action('게시 목록 새로고침', async () => {
        if (state.busy || state.selectionLoading) return;
        const changed = state.selection && (state.selection.localIds.length !== state.selectedLessonIds.size
          || state.selection.localIds.some(id => !state.selectedLessonIds.has(id)));
        if (changed && !await confirmAction('게시 목록을 다시 불러올까요?', '새로고침', {
          detail: '지금 바꾼 선택은 사라지고 현재 게시된 목록으로 돌아갑니다.'
        })) return;
        ui.clearError();
        await loadSelection();
      }, 'button subtle compact', 'refresh');
      refresh.disabled = state.busy || state.selectionLoading;
      const selection = state.selection;
      const blocked = publishBlocked();
      const pick = ids => { if (publishBlocked()) return; state.selectedLessonIds = new Set(ids); render(); };
      const all = action('전체 선택', () => pick(lessons.map(l => l.id)), 'button subtle compact');
      const none = action('선택 해제', () => pick([]), 'button subtle compact');
      all.disabled = none.disabled = blocked;
      const block = section('게시할 수업', { detail: '선택한 수업만 학생에게 보입니다.', tools: [selection && all, selection && none, refresh] });
      if (state.selectionLoading) {
        block.append(loadingState('게시된 수업을 확인하는 중…'));
        return block;
      }
      if (!selection) {
        const message = state.selectionError?.code === 'precondition_failed'
          ? '강의 저장이 아직 끝나지 않았습니다. 저장이 끝난 뒤 다시 불러오세요.'
          : state.selectionError ? describePublishError(state.selectionError).message : '잠시 후 다시 시도하세요.';
        block.append(emptyState('게시 목록을 확인하지 못했습니다', `${message} 목록을 확인하기 전에는 게시하지 않습니다.`));
        return block;
      }
      if (!selectionComplete(selection)) block.append(el('p', 'online-note is-warn', `게시된 수업 ${selection.missingCloudIds.length}개가 지금 강의에 없습니다. 지운 수업을 되돌려야 게시할 수 있습니다.`));
      if (hasSchedule()) block.append(el('p', 'online-note is-warn', '예약이 걸려 있어 지금은 게시할 수 없습니다. 아래 [예약 게시]에서 예약을 지우세요.'));
      if (!lessons.length) {
        block.append(emptyState('게시할 수업이 없습니다', '강의에 수업과 문제를 먼저 추가하세요.'));
        return block;
      }
      const published = new Set(selection.localIds);
      const list = el('div', 'online-list');
      for (const lesson of lessons) {
        const row = el('label', 'online-row');
        const check = el('input');
        check.type = 'checkbox';
        check.checked = state.selectedLessonIds.has(lesson.id);
        check.disabled = blocked;
        check.setAttribute('data-publish-lesson-id', lesson.id);
        check.setAttribute('data-focus-key', `lesson:${lesson.id}`);
        check.addEventListener('change', () => {
          if (publishBlocked()) return;
          if (check.checked) state.selectedLessonIds.add(lesson.id); else state.selectedLessonIds.delete(lesson.id);
          render();
        });
        const main = el('span', 'online-row-main');
        main.append(el('span', 'online-row-title', lesson.title || '이름 없는 수업'), el('span', 'small-muted', `문제 ${problemsOf(lesson).length}개`));
        const on = state.selectedLessonIds.has(lesson.id), was = published.has(lesson.id);
        row.append(check, main, was && !on ? pill('게시에서 빠짐', 'warn') : was ? pill('게시 중', 'ok') : on ? pill('새로 게시', 'info') : pill('게시 안 함'));
        list.append(row);
      }
      block.append(list);
      return block;
    }

    function renderValidation() {
      const recheck = action('다시 점검', () => run('점검하는 중…', async () => {
        const res = await client.validate(cloudWorkspaceId);
        if (res?.ok) { state.validation = res; state.validationError = ''; } else showPublishError(res?.error);
      }), 'button subtle compact', 'refresh');
      recheck.disabled = state.busy;
      const block = section('게시 전 점검', { tools: [recheck] });
      if (!state.validation) {
        block.append(el('p', 'small-muted', state.validationError || '점검하는 중…'));
        return block;
      }
      const { valid, issues = [], summary = {} } = state.validation;
      const line = el('div', 'online-toolbar');
      line.append(
        !issues.length ? pill('게시 가능 · 문제 없음', 'ok', 'checkCircle')
          : pill(valid ? `확인할 점 ${issues.length}개 · 게시 가능` : '고쳐야 할 오류 있음', valid ? 'warn' : 'err', 'warning'),
        el('span', 'small-muted', `수업 ${summary.lessonsCount ?? 0}개 · 문제 ${summary.problemsCount ?? 0}개 · 학생에게 숨긴 채점 테스트 ${summary.hiddenTestsCount ?? 0}개`));
      block.append(line);
      if (issues.length) {
        const list = el('div', 'online-list');
        for (const issue of issues) {
          const row = el('div', 'online-row');
          row.append(pill(issue.level === 'error' ? '오류' : '확인', issue.level === 'error' ? 'err' : 'warn'), el('span', 'online-row-main', issue.message));
          list.append(row);
        }
        block.append(list);
      }
      return block;
    }

    function details(summaryText, note, open, onOpen) {
      const node = el('details', 'online-details');
      const summary = el('summary', '', summaryText);
      if (note) summary.append(el('span', 'small-muted', note));
      node.append(summary);
      node.open = Boolean(open);
      node.addEventListener('toggle', () => onOpen?.(node.open));
      return node;
    }

    function saveSettings(message, changes, onSaved = () => {}) {
      return run('설정을 저장하는 중…', async () => {
        const pub = state.publication;
        const res = await client.updateSettings({
          cloudWorkspaceId,
          approvalRequired: true,
          joinEnabled: pub?.joinEnabled !== false,
          scheduledStartAt: pub?.scheduledStartAt ?? null,
          scheduledEndAt: pub?.scheduledEndAt ?? null,
          ...changes
        });
        if (!res?.ok) { showPublishError(res?.error); return; }
        onSaved();
        setPublication(res.publication);
        toast(message, 'success');
        // The settings revision changed, so the next publish needs a fresh selection.
        await loadSelection();
      });
    }

    function renderSchedule() {
      const pub = state.publication;
      const scheduled = hasSchedule();
      const node = details('예약 게시', scheduled
        ? [pub.scheduledStartAt && `시작 ${formatDateTime(pub.scheduledStartAt)}`, pub.scheduledEndAt && `종료 ${formatDateTime(pub.scheduledEndAt)}`].filter(Boolean).join(' · ')
        : '정한 시각에 자동으로 시작하고 끝냅니다', scheduled || state.scheduleOpen, open => { state.scheduleOpen = open; });
      const form = el('div', 'online-form');
      const grid = el('div', 'online-form-grid');
      const draft = state.scheduleDraft;
      const startInput = dateTimeInput(draft ? draft.start : toLocalDateTimeValue(pub?.scheduledStartAt), '게시 시작 시각');
      const endInput = dateTimeInput(draft ? draft.end : toLocalDateTimeValue(pub?.scheduledEndAt), '게시 종료 시각');
      startInput.setAttribute('data-focus-key', 'schedule-start');
      endInput.setAttribute('data-focus-key', 'schedule-end');
      const keep = () => { state.scheduleDraft = { start: startInput.value, end: endInput.value }; };
      startInput.addEventListener('input', keep);
      endInput.addEventListener('input', keep);
      grid.append(field('시작 (비우면 예약 없음)', startInput), field('종료 (비우면 계속 게시)', endInput));
      const buttons = el('div', 'row-buttons');
      const save = action('예약 저장', () => saveSettings('예약을 저장했습니다.', { scheduledStartAt: toIsoOrNull(startInput.value), scheduledEndAt: toIsoOrNull(endInput.value) }, () => { state.scheduleDraft = null; }), 'button compact');
      const remove = action('예약 지우기', () => saveSettings('예약을 지웠습니다.', { scheduledStartAt: null, scheduledEndAt: null }, () => { state.scheduleDraft = null; }), 'button subtle compact');
      save.disabled = remove.disabled = startInput.disabled = endInput.disabled = state.busy || !pub;
      buttons.append(save);
      if (scheduled) buttons.append(remove);
      form.append(grid, buttons);
      node.append(form);
      return node;
    }

    async function loadSnapshots() {
      if (state.snapshots) return;
      const res = await client.listSnapshots({ cloudWorkspaceId });
      if (res?.ok) { state.snapshots = res.items || []; state.snapshotsError = ''; }
      else state.snapshotsError = describePublishError(res?.error).message;
      render();
    }

    function renderHistory() {
      const node = details('게시 기록', '', state.historyOpen, open => {
        if (state.historyOpen === open) return;
        state.historyOpen = open;
        if (open) void loadSnapshots();
      });
      if (state.snapshotsError) node.append(el('p', 'field-warning', state.snapshotsError));
      else if (!state.snapshots) node.append(loadingState('게시 기록을 불러오는 중…', { rows: 2 }));
      else if (!state.snapshots.length) node.append(el('p', 'small-muted', '아직 게시한 적이 없습니다.'));
      else {
        const list = el('div', 'online-list');
        state.snapshots.forEach((snap, index) => {
          const row = el('div', 'online-row');
          row.append(el('span', 'online-row-main', `${snap.versionNumber ?? '?'}번째 게시`), el('span', 'small-muted', formatDateTime(snap.sealedAt || snap.createdAt)));
          if (!index && state.publication?.isLive) row.append(pill('지금 게시 중', 'ok'));
          list.append(row);
        });
        node.append(list);
      }
      return node;
    }

    async function publishSelection() {
      const selection = state.selection, selected = state.selectedLessonIds;
      if (publishBlocked() || !selected.size) return;
      const ids = lessons.filter(l => selected.has(l.id)).map(l => l.id);
      if (!ids.length || ids.length !== selected.size) return;
      const removed = selection.localIds.filter(id => !selected.has(id));
      await run('게시하는 중…', async () => {
        const detail = removed.length
          ? `게시 중이던 수업 ${removed.length}개가 학생 화면에서 빠집니다. 학생이 제출한 기록은 지워지지 않습니다.`
          : `선택한 수업 ${ids.length}개를 최신 내용으로 학생에게 보여 줍니다.`;
        if (!await confirmAction(`수업 ${ids.length}개를 게시할까요?`, '게시', { detail, warning: removed.length > 0 })) return;
        if (closed) return;
        let res;
        try {
          res = await client.publishLocalSelection({ cloudWorkspaceId, localLessonIds: ids,
            expectedDraftRevision: selection.draftRevision, expectedLocalRevision: selection.localRevision,
            expectedSettingsRevision: selection.settingsRevision });
        } catch (error) {
          res = { ok: false, error };
        }
        // Never retry an uncertain or failed write using a newer revision.
        state.selection = null;
        state.selectedLessonIds = new Set();
        if (!res?.ok) {
          state.selectionError = res?.error || { code: 'invalid_response' };
          showPublishError(state.selectionError);
          return;
        }
        setPublication(res.publication);
        state.snapshots = null;
        if (state.historyOpen) void loadSnapshots();
        toast('선택한 수업을 게시했습니다.', 'success');
        await loadSelection();
      });
    }

    async function stopPublishing() {
      if (!await confirmAction('온라인 게시를 중지할까요?', '게시 중지', {
        detail: '새 학생이 참여할 수 없고, 학생이 최신 내용을 받을 수 없습니다. 제출 기록은 그대로 남으며 언제든 다시 게시할 수 있습니다.', warning: true
      })) return;
      await run('게시를 중지하는 중…', async () => {
        const res = await client.unpublish(cloudWorkspaceId);
        if (!res?.ok) { showPublishError(res?.error); return; }
        setPublication(res.publication);
        toast('온라인 게시를 중지했습니다.', 'info');
        await loadSelection();
      });
    }

    function renderPublishTab() {
      body.append(renderStatusStrip(), renderLessonSelection(), renderValidation(), renderSchedule(), renderHistory());
      const start = [], buttons = [];
      if (state.publication?.isLive || state.publication?.status === 'scheduled') {
        const stop = action('게시 중지', stopPublishing, 'button subtle danger', 'pause');
        stop.disabled = state.busy;
        start.push(stop);
      }
      let status = '';
      if (state.selection) {
        const selected = lessons.filter(l => state.selectedLessonIds.has(l.id));
        status = `선택 ${selected.length}/${lessons.length}개 수업 · 문제 ${selected.reduce((n, l) => n + problemsOf(l).length, 0)}개`;
        const publish = action('선택 수업 게시', publishSelection, 'button primary', 'export');
        publish.disabled = publishBlocked() || !selected.length || selected.length > 500;
        buttons.push(publish);
      }
      setFooter({ start, status, buttons });
    }

    // ---------- 입장 코드 ----------

    function renderJoinCodeTab() {
      const pub = state.publication;
      if (!pub) { body.append(renderStatusStrip()); setFooter(); return; }
      const meta = pub.activeJoinCode, hasCode = Boolean(meta?.hasActiveCode);
      if (!pub.isLive) {
        const note = el('div', 'online-note is-warn');
        note.append(el('span', '', '아직 게시하지 않은 강의입니다. 먼저 게시해야 학생이 입장 코드로 들어올 수 있습니다.'), action('게시하러 가기', () => selectTab('publish'), 'button compact'));
        body.append(note);
      }

      const code = state.oneTimeJoinCode?.code;
      const card = el('section', 'cloud-join-code');
      if (code) {
        const value = el('strong', 'cloud-publish-joincode-value', code);
        value.setAttribute('role', 'status');
        value.setAttribute('aria-label', `입장 코드 ${code.split('').join(' ')}`);
        const copy = action('코드 복사', async () => {
          try {
            await clipboardWrite(code);
            toast('입장 코드를 복사했습니다.', 'success');
          } catch {
            toast('복사하지 못했습니다. 숫자를 직접 적어 주세요.', 'error');
          }
        }, 'button primary', 'copy');
        card.append(value, copy, el('p', 'small-muted', '지금 학생에게 알려 주세요. 이 화면을 벗어나면 숫자를 다시 볼 수 없습니다.'));
      } else if (hasCode) {
        card.append(el('strong', 'cloud-join-code-hidden', '••••••'), pill('사용 중', 'ok'),
          el('p', 'small-muted', `${formatDateTime(meta.createdAt)}에 만든 코드${meta.expiresAt ? `이며 ${formatDateTime(meta.expiresAt)}에 만료됩니다` : '이며 만료되지 않습니다'}. 보안을 위해 숫자는 만들 때 한 번만 보여 줍니다. 잊었다면 새 코드를 만드세요.`));
      } else {
        card.append(el('strong', '', '아직 입장 코드가 없습니다'), el('p', 'small-muted', '코드를 만들어 학생에게 알려 주면 학생이 시작 화면에서 입력해 참여를 신청합니다.'));
      }
      const buttons = el('div', 'row-buttons');
      const issue = action(hasCode ? '새 코드로 바꾸기' : '입장 코드 만들기', async () => {
        if (hasCode && !await confirmAction('입장 코드를 새로 만들까요?', '새 코드 만들기', {
          detail: '지금 쓰는 코드는 바로 사용할 수 없게 됩니다. 이미 참여한 학생에게는 영향이 없습니다.', warning: true
        })) return;
        await run('입장 코드를 만드는 중…', async () => {
          const res = await client.issueJoinCode({ cloudWorkspaceId, revokeExisting: hasCode });
          if (!res?.ok) { showPublishError(res?.error); return; }
          state.oneTimeJoinCode = res.joinCode;
          await refreshStatus();
        });
      }, code || hasCode ? 'button' : 'button primary', 'key');
      issue.disabled = state.busy;
      buttons.append(issue);
      if (hasCode && meta.joinCodeId) {
        const revoke = action('코드 없애기', async () => {
          if (!await confirmAction('지금 입장 코드를 없앨까요?', '코드 없애기', {
            detail: '이 코드로는 더 이상 참여할 수 없습니다. 이미 참여한 학생에게는 영향이 없습니다.', warning: true
          })) return;
          await run('입장 코드를 없애는 중…', async () => {
            const res = await client.revokeJoinCode({ cloudWorkspaceId, joinCodeId: meta.joinCodeId });
            if (!res?.ok) { showPublishError(res?.error); return; }
            state.oneTimeJoinCode = null;
            await refreshStatus();
            toast('입장 코드를 없앴습니다.', 'info');
          });
        }, 'button subtle danger');
        revoke.disabled = state.busy;
        buttons.append(revoke);
      }
      card.append(buttons);

      const rules = section('참여 방식');
      const list = el('div', 'online-list');
      const joinRow = el('label', 'online-row');
      const joinCheck = el('input');
      joinCheck.type = 'checkbox';
      joinCheck.checked = pub.joinEnabled !== false;
      joinCheck.disabled = state.busy;
      joinCheck.setAttribute('data-focus-key', 'join-enabled');
      joinCheck.addEventListener('change', () => {
        const on = joinCheck.checked;
        void saveSettings(on ? '새 학생을 받습니다.' : '새 학생을 받지 않습니다.', { joinEnabled: on });
      });
      const joinText = el('span', 'online-row-main');
      joinText.append(el('span', 'online-row-title', '새 학생 받기'), el('span', 'small-muted', '끄면 입장 코드가 있어도 새로 참여할 수 없습니다. 바꾸면 바로 저장됩니다.'));
      joinRow.append(joinCheck, joinText);
      const approvalRow = el('div', 'online-row');
      const approvalText = el('div', 'online-row-main');
      approvalText.append(el('span', 'online-row-title', '교사 승인 필수'), el('span', 'small-muted', '코드를 입력한 학생은 [학생]에서 승인한 뒤에 강의를 열 수 있습니다.'));
      approvalRow.append(svgIcon('lock', 'online-row-icon'), approvalText);
      list.append(joinRow, approvalRow);
      rules.append(list);
      body.append(card, rules);
      setFooter();
    }

    // ---------- 학생 ----------

    async function loadEnrollments({ more = false } = {}) {
      const token = ++enrollmentToken;
      if (!more) { state.enrollmentCursor = null; state.enrollmentsError = ''; }
      const res = await client.listEnrollments({
        cloudWorkspaceId,
        ...(state.enrollmentFilter ? { status: state.enrollmentFilter } : {}),
        ...(more && state.enrollmentCursor ? { cursor: state.enrollmentCursor } : {})
      });
      if (closed || token !== enrollmentToken) return;
      if (res?.ok) {
        state.enrollments = more ? [...(state.enrollments || []), ...(res.items || [])] : res.items || [];
        state.enrollmentCursor = res.page?.nextCursor || null;
      } else if (state.enrollments) showPublishError(res?.error);
      else state.enrollmentsError = describePublishError(res?.error).message;
      render();
    }

    async function setEnrollmentStatus(enrollment, status, message) {
      await run('학생 상태를 바꾸는 중…', async () => {
        const res = await client.updateEnrollment({ cloudWorkspaceId, enrollmentId: enrollment.id, status });
        if (!res?.ok) { showPublishError(res?.error); return; }
        await refreshStatus();
        await loadEnrollments();
        toast(message, 'success');
      });
    }

    async function approveAll(count) {
      if (!await confirmAction(`승인을 기다리는 학생 ${count}명을 모두 승인할까요?`, '모두 승인', { detail: '승인한 학생은 바로 강의를 열 수 있습니다. 모르는 이름이 없는지 먼저 확인하세요.' })) return;
      await run('승인할 학생을 확인하는 중…', async () => {
        const waiting = [];
        let cursor = null;
        do {
          const res = await client.listEnrollments({ cloudWorkspaceId, status: 'pending', ...(cursor ? { cursor } : {}) });
          if (!res?.ok) { showPublishError(res?.error); return; }
          waiting.push(...(res.items || []));
          cursor = res.page?.nextCursor || null;
        } while (cursor && waiting.length < 1000);
        let done = 0, failure = null;
        for (const item of waiting) {
          state.busyText = `승인하는 중… ${done}/${waiting.length}`;
          renderFooterOnly();
          const res = await client.updateEnrollment({ cloudWorkspaceId, enrollmentId: item.id, status: 'active' });
          if (!res?.ok) { failure = res?.error || {}; break; }
          done += 1;
        }
        await refreshStatus();
        await loadEnrollments();
        if (failure) {
          const info = describePublishError(failure);
          ui.showError(`${waiting.length}명 중 ${done}명을 승인하고 멈췄습니다`, info.message);
        } else toast(`학생 ${done}명을 승인했습니다.`, 'success');
      });
    }

    function renderEnrollmentRow(enrollment) {
      const meta = describeEnrollmentStatus(enrollment.status);
      const name = enrollment.displayName || '이름 없음';
      const row = el('div', 'online-row');
      const main = el('div', 'online-row-main');
      const title = el('div', 'online-row-title');
      title.append(el('span', '', name), pill(meta.label, meta.tone));
      main.append(title, el('span', 'small-muted', `${formatDateTime(enrollment.requestedAt)} 신청`));
      const buttons = el('div', 'online-row-actions');
      const approve = label => action(label, () => setEnrollmentStatus(enrollment, 'active', `${name} 학생을 승인했습니다.`), 'button primary compact');
      const extras = [];
      if (enrollment.status === 'pending') {
        buttons.append(approve('승인'), action('거절', () => setEnrollmentStatus(enrollment, 'rejected', `${name} 학생의 신청을 거절했습니다.`), 'button subtle compact'));
      } else if (enrollment.status === 'blocked') {
        buttons.append(action('차단 해제', () => setEnrollmentStatus(enrollment, 'active', `${name} 학생의 차단을 풀었습니다.`), 'button compact'));
      } else if (enrollment.status !== 'active') {
        extras.push(action('승인하기', () => setEnrollmentStatus(enrollment, 'active', `${name} 학생을 승인했습니다.`), 'button subtle compact'));
      }
      if (problemCount) extras.push(action('문제별 공개 설정', () => { state.visibilityFor = enrollment; ui.clearError(); body.scrollTop = 0; render(); }, 'button subtle compact'));
      if (enrollment.status !== 'blocked') extras.push(action('차단', async () => {
        if (!await confirmAction(`${name} 학생을 차단할까요?`, '차단', { detail: '이 학생은 강의를 열거나 제출할 수 없습니다. 이미 제출한 기록은 남고, 나중에 차단을 풀 수 있습니다.', warning: true })) return;
        await setEnrollmentStatus(enrollment, 'blocked', `${name} 학생을 차단했습니다.`);
      }, 'button subtle compact danger'));
      for (const button of [...(buttons.children || []), ...extras]) button.disabled = state.busy;
      if (extras.length) buttons.append(moreMenu(`${name} 작업 더 보기`, extras));
      row.append(main, buttons);
      return row;
    }

    const visibleEnrollments = () => {
      const query = state.enrollmentQuery.trim().toLowerCase();
      return (state.enrollments || [])
        .filter(item => !query || String(item.displayName || '').toLowerCase().includes(query))
        .map((item, index) => [item, index])
        .sort(([a, i], [b, j]) => (ENROLLMENT_ORDER[a.status] ?? 9) - (ENROLLMENT_ORDER[b.status] ?? 9) || i - j)
        .map(([item]) => item);
    };

    function fillEnrollmentList(host) {
      clear(host);
      if (state.enrollmentsError) { host.append(emptyState('학생 목록을 불러오지 못했습니다', state.enrollmentsError, action('다시 시도', () => loadEnrollments(), 'button compact', 'refresh'))); return; }
      if (!state.enrollments) { host.append(loadingState('학생을 불러오는 중…')); return; }
      const rows = visibleEnrollments();
      if (!rows.length) {
        host.append(state.enrollmentQuery || state.enrollmentFilter
          ? emptyState('조건에 맞는 학생이 없습니다')
          : emptyState('아직 참여한 학생이 없습니다', '입장 코드를 학생에게 알려 주면 참여 신청이 여기에 표시됩니다.', action('입장 코드 보기', () => selectTab('join-code'), 'button compact', 'key')));
      } else {
        const list = el('div', 'online-list');
        for (const enrollment of rows) list.append(renderEnrollmentRow(enrollment));
        host.append(list);
      }
      if (state.enrollmentCursor) {
        const more = action('학생 더 불러오기', () => loadEnrollments({ more: true }), 'button subtle compact');
        more.disabled = state.busy;
        host.append(more);
      }
    }

    function renderEnrollmentsTab() {
      if (state.visibilityFor) { renderVisibility(state.visibilityFor); return; }
      const pub = state.publication, waiting = pub?.pendingStudents ?? 0;
      if (waiting > 0) {
        const note = el('div', 'online-note is-warn');
        const all = action('모두 승인', () => approveAll(waiting), 'button compact');
        all.disabled = state.busy;
        note.append(el('span', '', `학생 ${waiting}명이 승인을 기다리고 있습니다.`), all);
        body.append(note);
      }
      const tools = el('div', 'online-toolbar');
      const listHost = el('div', 'online-section');
      const search = el('input', 'field-input');
      search.type = 'search';
      search.placeholder = '학생 이름 찾기';
      search.value = state.enrollmentQuery;
      search.setAttribute('aria-label', '학생 이름 찾기');
      search.setAttribute('data-focus-key', 'student-search');
      search.addEventListener('input', () => { state.enrollmentQuery = search.value; fillEnrollmentList(listHost); });
      const filter = select(ENROLLMENT_FILTERS, state.enrollmentFilter, value => {
        state.enrollmentFilter = value;
        state.enrollments = null;
        render();
        void loadEnrollments();
      }, '학생 상태');
      filter.setAttribute('data-focus-key', 'student-filter');
      const refresh = action('새로 고침', () => Promise.all([refreshStatus(), loadEnrollments()]), 'button subtle compact', 'refresh');
      filter.disabled = refresh.disabled = state.busy;
      tools.append(search, filter, refresh);
      fillEnrollmentList(listHost);
      body.append(tools, listHost);
      setFooter({ status: pub ? `참여 중 ${pub.activeStudents ?? 0}${pub.studentLimit != null ? ` / ${pub.studentLimit}` : ''}명 · 승인 대기 ${waiting}명` : '' });
    }

    // One student's problems. The server does not return saved values, so nothing is pressed until it is set here.
    function renderVisibility(enrollment) {
      const name = enrollment.displayName || '이름 없음';
      const back = action('학생 목록', () => { state.visibilityFor = null; render(); }, 'button subtle compact', 'back');
      back.disabled = state.busy;
      body.append(section(`${name} · 문제별 공개`, { detail: '따로 정하지 않은 문제는 공개됩니다. 이전에 정한 값은 여기에 표시되지 않으며, 누르면 그 값으로 바로 저장됩니다.', tools: [back] }));
      for (const lesson of lessons) {
        const items = problemsOf(lesson);
        if (!items.length) continue;
        const block = section(lesson.title || '수업');
        const list = el('div', 'online-list');
        for (const problem of items) {
          const key = `${enrollment.id}:${problem.id}`;
          const title = problem.title || '이름 없는 문제';
          const row = el('div', 'online-row');
          row.append(el('span', 'online-row-main', title),
            segmented([[true, '공개'], [false, '숨김']], state.visibilityMap.has(key) ? state.visibilityMap.get(key) : null, visible => run('저장하는 중…', async () => {
              const res = await client.setProblemVisibility({ cloudWorkspaceId, enrollmentId: enrollment.id, problemId: problem.id, visible });
              if (!res?.ok) { showPublishError(res?.error); return; }
              state.visibilityMap.set(key, visible);
            }), `${title} 공개 여부`, { disabled: state.busy }));
          list.append(row);
        }
        block.append(list);
        body.append(block);
      }
      setFooter();
    }

    // ---------- 마감 ----------

    async function confirmPast(iso) {
      return !iso || Date.parse(iso) > Date.now()
        || confirmAction('이미 지난 시각입니다. 이대로 저장할까요?', '지난 시각으로 저장', { detail: '저장하면 학생이 바로 제출할 수 없게 됩니다.', warning: true });
    }

    async function writeDeadline(problem, dueAt) {
      const res = await client.setProblemDeadline({ cloudWorkspaceId, problemId: problem.id, dueAt });
      if (!res?.ok) return res?.error || {};
      state.deadlineSaved.set(problem.id, res.deadline?.dueAt ?? null);
      state.deadlineDrafts.delete(problem.id);
      return null;
    }

    async function applyDeadlineToMany() {
      const dueAt = toIsoOrNull(state.bulkValue);
      const targets = lessons.filter(l => !state.bulkScope || l.id === state.bulkScope).flatMap(problemsOf);
      if (!dueAt || !targets.length || !await confirmPast(dueAt)) return;
      if (!await confirmAction(`문제 ${targets.length}개의 마감을 ${formatDateTime(dueAt)}로 정할까요?`, '마감 정하기', { detail: '이미 정해 둔 마감이 있으면 이 시각으로 바뀝니다.' })) return;
      await run('마감을 저장하는 중…', async () => {
        let done = 0;
        for (const problem of targets) {
          state.busyText = `마감을 저장하는 중… ${done}/${targets.length}`;
          renderFooterOnly();
          const failure = await writeDeadline(problem, dueAt);
          if (failure) { ui.showError(`문제 ${targets.length}개 중 ${done}개를 저장하고 멈췄습니다`, describePublishError(failure).message); return; }
          done += 1;
        }
        toast(`문제 ${done}개의 마감을 저장했습니다.`, 'success');
      });
    }

    function renderDeadlinesTab() {
      setFooter();
      if (!problemCount) { body.append(emptyState('마감을 정할 문제가 없습니다', '강의에 문제를 먼저 추가하세요.')); return; }
      const bulk = section('한 번에 정하기', { detail: '여러 문제에 같은 마감을 정합니다.' });
      const bulkRow = el('div', 'online-toolbar');
      const bulkInput = dateTimeInput(state.bulkValue, '한 번에 정할 마감 시각');
      const bulkApply = action('마감 정하기', applyDeadlineToMany, 'button');
      const scope = select([['', `강의 전체 (${problemCount}문제)`], ...lessons.filter(l => problemsOf(l).length).map(l => [l.id, `${l.title || '수업'} (${problemsOf(l).length}문제)`])],
        state.bulkScope, value => { state.bulkScope = value; }, '마감을 정할 범위');
      bulkInput.addEventListener('input', () => { state.bulkValue = bulkInput.value; bulkApply.disabled = state.busy || !toIsoOrNull(bulkInput.value); });
      scope.disabled = bulkInput.disabled = state.busy;
      bulkApply.disabled = state.busy || !toIsoOrNull(state.bulkValue);
      bulkRow.append(scope, bulkInput, bulkApply);
      bulk.append(bulkRow);
      body.append(bulk, el('p', 'online-note', '전에 저장한 마감은 이 화면에 표시되지 않습니다. 빈칸이 마감 없음을 뜻하지는 않습니다.'));

      for (const lesson of lessons) {
        const items = problemsOf(lesson);
        if (!items.length) continue;
        const block = section(lesson.title || '수업');
        const list = el('div', 'online-list');
        for (const problem of items) {
          const title = problem.title || '이름 없는 문제';
          const known = state.deadlineSaved.has(problem.id), saved = state.deadlineSaved.get(problem.id) ?? null;
          const savedValue = toLocalDateTimeValue(saved);
          const row = el('div', 'online-row cloud-deadline-row');
          const main = el('div', 'online-row-main');
          main.append(el('span', 'online-row-title', title));
          if (known) main.append(el('span', 'small-muted', saved ? `저장됨 · ${formatDateTime(saved)}` : '저장됨 · 마감 없음'));
          const input = dateTimeInput(state.deadlineDrafts.get(problem.id) ?? savedValue, `${title} 마감 시각`);
          input.setAttribute('data-focus-key', `deadline:${problem.id}`);
          const changed = () => Boolean(toIsoOrNull(input.value)) && input.value !== savedValue;
          const save = action('저장', async () => {
            const dueAt = toIsoOrNull(input.value);
            if (!dueAt || !await confirmPast(dueAt)) return;
            await run('마감을 저장하는 중…', async () => {
              const failure = await writeDeadline(problem, dueAt);
              if (failure) showPublishError(failure); else toast(`「${title}」 마감을 저장했습니다.`, 'success');
            });
          }, 'button compact');
          const remove = action('마감 없애기', () => run('마감을 없애는 중…', async () => {
            const failure = await writeDeadline(problem, null);
            if (failure) showPublishError(failure); else toast(`「${title}」 마감을 없앴습니다.`, 'info');
          }), 'button subtle compact');
          input.addEventListener('input', () => { state.deadlineDrafts.set(problem.id, input.value); save.disabled = state.busy || !changed(); });
          input.disabled = state.busy;
          save.disabled = state.busy || !changed();
          remove.disabled = state.busy || (known && !saved);
          const controls = el('div', 'online-row-actions');
          controls.append(input, save, remove);
          row.append(main, controls);
          list.append(row);
        }
        block.append(list);
        body.append(block);
      }
    }

    // ---------- frame ----------

    let footerOptions = {};
    function setFooter(options = {}) { footerOptions = options; renderFooterOnly(); }
    function renderFooterOnly() {
      if (closed) return;
      const close = ui.embedded ? null : action('닫기', finish, footerOptions.buttons?.length ? 'button subtle' : 'button');
      if (close) close.disabled = state.busy;
      ui.setFooter({ start: footerOptions.start, status: state.busyText || footerOptions.status, buttons: [close, ...(footerOptions.buttons || [])] });
    }

    function render() {
      if (closed) return;
      const waiting = state.publication?.pendingStudents || 0;
      ui.lead.textContent = [workspace?.title ? `「${workspace.title}」` : '', SUBTITLES[state.tab]].filter(Boolean).join(' · ');
      const tabItems = [['publish', '게시'], ['join-code', '입장 코드'], ['enrollments', waiting ? `참여 학생 (${waiting}명 대기)` : '참여 학생'], ['deadlines', '마감']].filter(([id]) => tabAllowed(id))
        // A page lists its tabs in its own order: the one it opens on comes first.
        .sort((a, b) => (allowedTabs ? allowedTabs.indexOf(a[0]) - allowedTabs.indexOf(b[0]) : 0));
      if (tabItems.length > 1) ui.setTabs(tabItems, state.tab, selectTab, { disabled: state.busy });
      else ui.hideTabs();
      // The panel is rebuilt after every change: keep the scroll position and the focused control.
      const scroll = body.scrollTop, focusKey = document.activeElement?.getAttribute?.('data-focus-key');
      clear(body);
      body.setAttribute('aria-busy', String(state.busy));
      if (state.tab === 'publish') renderPublishTab();
      else if (state.tab === 'join-code') renderJoinCodeTab();
      else if (state.tab === 'enrollments') renderEnrollmentsTab();
      else renderDeadlinesTab();
      if (scroll) body.scrollTop = scroll;
      if (focusKey) Array.from(body.querySelectorAll?.('[data-focus-key]') || []).find(node => node.getAttribute('data-focus-key') === focusKey)?.focus();
    }

    async function loadAll() {
      state.statusError = state.validationError = '';
      render();
      const attempt = promise => promise.catch(error => ({ ok: false, error }));
      const [pubRes, valRes] = await Promise.all([attempt(client.getStatus(cloudWorkspaceId)), attempt(client.validate(cloudWorkspaceId))]);
      if (closed) return;
      // setPublication: the left-menu badges and the 배포 view follow what this page just read.
      if (pubRes?.ok) setPublication(pubRes.publication);
      else state.statusError = describePublishError(pubRes?.error).message;
      if (valRes?.ok) state.validation = valRes;
      else state.validationError = describePublishError(valRes?.error).message;
      void loadSelection();
      if (state.tab === 'enrollments') void loadEnrollments();
    }

    if (!ui.embedded) {
      dialog.addEventListener('cancel', event => { event.preventDefault(); finish(); });
      dialog.addEventListener('close', () => finish());
    }
    ui.open();
    onController?.({
      dispose: () => finish({ force: true }),
      hasUnsent: () => false,
      // Shown again after another page: the status may have changed meanwhile (another teacher, a student request).
      setVisible(visible) {
        if (closed) return;
        // The code was shown once "until you leave this screen": leaving the page counts too.
        if (!visible) { if (state.oneTimeJoinCode) { state.oneTimeJoinCode = null; if (!state.busy) render(); } return; }
        if (!state.busy) void loadAll();
      }
    });
    void loadAll();
  });
}

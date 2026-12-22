// 강의 운영: the online lecture's pages in the teacher's second mode (title bar [강의 운영]; an offline
// workspace keeps [성적 관리] with its own pages). Each page of the left menu is one job — 게시, 학생,
// 학습 현황, 제출·채점, 성적표, 공지 — drawn from the same publish/grading screens the dialogs used,
// so the online rules, permission checks and server calls stay in one place.
import { el, clear, showError } from './shared/dom.mjs';
import { openCloudPublishDialog } from './shared/cloud-publish-ui.mjs';
import { describePublishStatus } from './shared/cloud-publish-client.mjs';
import { openCloudGradingDialog } from './shared/cloud-grading-ui.mjs';

export const ONLINE_MANAGE_PAGES = Object.freeze(['online-publish', 'online-students', 'online-live', 'online-grading', 'online-gradebook', 'online-notices']);
export const ONLINE_MANAGE_LABELS = Object.freeze({
  'online-publish': '게시', 'online-students': '학생', 'online-live': '학습 현황',
  'online-grading': '제출·채점', 'online-gradebook': '성적표', 'online-notices': '공지'
});

const PAGES = {
  'online-publish': { kind: 'publish', tabs: ['publish', 'deadlines'], title: '게시' },
  'online-students': { kind: 'publish', tabs: ['enrollments', 'join-code'], title: '학생' },
  'online-live': { kind: 'grading', tabs: ['live'], title: '실시간 학습 현황' },
  'online-grading': { kind: 'grading', tabs: ['submissions'], title: '제출·채점' },
  'online-gradebook': { kind: 'grading', tabs: ['gradebook'], title: '온라인 성적표' },
  'online-notices': { kind: 'grading', tabs: ['announcements'], title: '공지' }
};
// A link inside one page to a tab another page owns (e.g. 게시 → 입장 코드 만들기).
const TAB_PAGE = { publish: 'online-publish', deadlines: 'online-publish', enrollments: 'online-students', 'join-code': 'online-students' };

export function onlineManagePageFor(tab) { return TAB_PAGE[tab] || null; }

/**
 * The lecture was closed while its second mode (강의 운영, or 성적 관리 for a file) was showing: another account
 * signed in, or co-manage access ended. Its pages would keep acting on a lecture that is no longer open,
 * so the teacher goes back to the workspace (start screen).
 */
export function leaveManageModeOnClose(mode, open) { return mode === 'gradebook' && !open; }

/**
 * Small counts on the left menu so the state is readable without opening a page:
 * 게시 shows the publish state, 학생 shows how many requests wait for approval.
 */
const SHORT_STATUS = { live: '게시 중', live_unpublished_changes: '반영 전', scheduled: '예약', unpublished: '미게시' };
export function onlineMenuBadges(publication) {
  if (!publication) return {};
  const meta = describePublishStatus(publication);
  const waiting = Number(publication.pendingStudents) || 0;
  return {
    'online-publish': { text: SHORT_STATUS[meta.code] || meta.shortLabel, tone: meta.tone || '', title: meta.detail },
    'online-students': waiting ? { text: String(waiting), tone: 'warn', title: `참여 승인 대기 ${waiting}명` } : null
  };
}

function setMenuBadge(ide, id, badge) {
  const button = ide?.activityBar?.querySelector?.(`[aria-controls="ide-view-${id}"]`);
  if (!button) return;
  button.querySelector?.('.ide-activity-badge')?.remove();
  if (!badge?.text) return;
  const node = el('span', 'ide-activity-badge', badge.text);
  if (badge.tone) node.setAttribute('data-tone', badge.tone);
  if (badge.title) node.title = badge.title;
  button.append(node);
}

/**
 * controller gets show(id), hasUnsent(), dispose(). Pages are built on first visit and kept while the mode
 * is open, so a half-written feedback survives a look at another page; a hidden page stops its live refresh.
 */
export function renderOnlineManage(host, { ide, controller, context, monaco = null, onPublication = () => {} }) {
  const pages = new Map();
  let disposed = false;
  const paintBadges = publication => {
    const badges = onlineMenuBadges(publication);
    for (const id of ONLINE_MANAGE_PAGES) setMenuBadge(ide, id, badges[id]);
  };
  const updated = publication => { if (disposed) return; paintBadges(publication); onPublication(publication); };
  paintBadges(context.publication);

  function mount(id) {
    const spec = PAGES[id];
    const node = el('div', 'online-manage-page');
    node.dataset.page = id;
    host.append(node);
    const entry = { node, ctl: null };
    pages.set(id, entry);
    const common = {
      host: node, tabs: spec.tabs, title: spec.title, initialTab: spec.tabs[0],
      cloudWorkspaceId: context.cloudWorkspaceId, workspace: context.workspace,
      onController: ctl => { entry.ctl = ctl; }
    };
    const done = spec.kind === 'publish'
      ? openCloudPublishDialog({ ...common, client: context.publishClient, settleSync: context.settleSync, onUpdated: updated,
        onNavigate: tab => { const target = onlineManagePageFor(tab); if (target) ide.showView(target); } })
      : openCloudGradingDialog({ ...common, client: context.gradingClient, monaco });
    Promise.resolve(done).catch(showError);
  }

  function show(id) {
    if (disposed || !PAGES[id]) return;
    for (const [other, entry] of pages) {
      if (other === id) continue;
      entry.node.hidden = true;
      entry.ctl?.setVisible?.(false);
    }
    const existing = pages.get(id);
    if (existing) { existing.node.hidden = false; existing.ctl?.setVisible?.(true); }
    else mount(id);
  }

  controller.show = show;
  controller.hasUnsent = () => [...pages.values()].some(entry => entry.ctl?.hasUnsent?.());
  controller.dispose = () => {
    if (disposed) return;
    disposed = true;
    for (const entry of pages.values()) entry.ctl?.dispose?.();
    pages.clear();
    clear(host);
  };
  const first = ONLINE_MANAGE_PAGES.includes(ide.settings?.activeView) ? ide.settings.activeView : ONLINE_MANAGE_PAGES[0];
  // The publish state for the menu badges, even before 게시 is opened. A 게시 or 학생 page reads it itself
  // and reports it through onUpdated, so opening on one of those asks the server only once.
  if (PAGES[first].kind !== 'publish') {
    Promise.resolve(context.publishClient?.getStatus?.(context.cloudWorkspaceId))
      .then(res => { if (res?.ok) updated(res.publication); }).catch(() => {});
  }
  show(first);
}

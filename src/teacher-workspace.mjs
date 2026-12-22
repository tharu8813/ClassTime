import { bindContextMenu, menuAction, buttonMenuAction, buttonMenuActions, copyMenuAction, textMenuActions, visibleText } from './shared/context-menu.mjs';
import { api, el, action, iconButton, clear, labeled, showError, toast, formatError, confirmAction, createDialog, closeDialog } from './shared/dom.mjs';
import { svgIcon } from './shared/icons.mjs';
import { languageBar } from './shared/language-bar.mjs';
import { createCodeWorkbench } from './shared/code-workbench.mjs';
import { readIdeSettings, writeIdeSettings } from './shared/ide-settings.mjs';
import { applySyntaxTheme, editorOptionsFor } from './shared/editor-style.mjs';
import { openAppSettings } from './shared/app-settings.mjs';
import { authoringPolicy, PROGRAM_DEFAULTS, flag as markField } from './shared/authoring-policy.mjs';
import { renderExternalIdeOptions, describeResult } from './shared/external-ide.mjs';
import { renderGuiScenarioEditor, renderRequiredControls, guiForms } from './shared/gui-scenario.mjs';
import { createProblemRunApi, createRunConsole, renderDiagnosticsList } from './shared/run-console.mjs';
import { describeCheck } from './shared/check-result.mjs';
import { isQuiz, newQuiz, renderQuizEditor, QUIZ_LABEL, problemFormat } from './shared/quiz.mjs';
import { updateTabs, bindTabKeys } from './shared/ide-shell.mjs';
import { mountSaveHistory } from './shared/save-history.mjs';
import { requestBackupPassword } from './shared/portable-backup-dialog.mjs';
import { chooseIncrementalSnapshot } from './shared/incremental-backup-dialog.mjs';
import { chooseLocalBackup } from './shared/workspace-recovery-dialog.mjs';
import { showTransferDialog, describeRecoveryStatus } from './shared/workspace-transfer-dialog.mjs';
import { formDialog } from './shared/student-auth.mjs';
import { renderAiAuthoring } from './shared/ai-authoring.mjs';
import { renderWorkflowSteps, openUsageGuide } from './shared/usage-guide.mjs';
import { mountMarkdownEditor } from './shared/markdown-editor.mjs';
import { chooseNugetPackage } from './shared/nuget-browser.mjs';
import { createProjectTree, classSource, canAddProjectPath, projectFilePermissions } from './shared/project-tree.mjs';
import { childPath, parentPath, collectProjectItems, planProjectTransfer } from './shared/project-path-actions.mjs';
import { planProjectRefactor, projectRefactorConfirmation } from './shared/project-refactor.mjs';
import { fileIcon } from './shared/file-types.mjs';
import { createListReorder, moveRelative } from './shared/list-reorder.mjs';
import { createCloudWorkspaceClient, describeSyncState, REMOVED_CODES } from './shared/cloud-workspace-client.mjs';
import { watchCloudSession } from './shared/cloud-session-guard.mjs';
import { openCloudAccountDialog } from './shared/cloud-account.mjs';
import { renderCloudWorkspaceManager, openCloudImportDialog, openSyncConflictDialog } from './shared/cloud-workspace-ui.mjs';
import { renderStartModeTabs } from './shared/start-mode-tabs.mjs';
import { createCloudPublishClient, describePublishStatus } from './shared/cloud-publish-client.mjs';
import { createPublishStatusBadge } from './shared/cloud-publish-ui.mjs';
import { createCloudGradingClient } from './shared/cloud-grading-client.mjs';
import { emptyState, loadingState } from './shared/online-ui.mjs';
import { openLoginScreen } from './shared/login-screen.mjs';

// This view owns the new local workspace format; legacy course editing stays independent.
let state = null, timer = null, queue = Promise.resolve(), generation = 0, historyToken = 0;
let refreshHistory = () => {};
let refreshReadiness = () => {}, pendingReadiness = () => {}, readinessEpoch = 0, savedReadinessEpoch = 0;
let rerenderWorkspace = () => {};
let revealWorkspaceItem = () => false;
let workspaceStateListener = null;
let cloudClient = null;
const getCloudClient = () => (cloudClient ||= createCloudWorkspaceClient());
let publishClient = null;
const getPublishClient = () => (publishClient ||= createCloudPublishClient());
let gradingClient = null;
const getGradingClient = () => (gradingClient ||= createCloudGradingClient());
let cloudMeta = null, publishMeta = null, syncState = 'saved', pendingSyncCount = 0, syncError = '', conflictInfo = null;
let connectivity = 'unknown', authExpired = false;
let startScreenView = 'home', disposeCloudManager = () => {}, ideRef = null;
// Online first: a signed-in teacher starts on the online lecture list; local files are the secondary view.
let preferOnline = false;
const defaultStartView = () => preferOnline ? 'cloud' : 'home';
export function setPreferOnline(value, { rerender = false } = {}) {
  preferOnline = Boolean(value);
  if (state) return;
  startScreenView = defaultStartView();
  if (rerender) rerenderWorkspace();
}
let cloudEventUnsub = null, publishEventUnsub = null, sessionWatchUnsub = null, removedNoticeFor = null;
let activeReviewAccess = null;
const invalidatedReviewAccess = new Set();
let refreshPublishBadge = () => {};
async function refreshPublishStatus() {
  const wsId = cloudMeta?.workspaceId;
  if (!wsId) { publishMeta = null; refreshPublishBadge(); return; }
  try {
    const res = await getPublishClient().getStatus(wsId);
    if (cloudMeta?.workspaceId === wsId && res?.ok) {
      publishMeta = res.publication || null;
      refreshPublishBadge();
    }
  } catch { /* offline or not ready: keep last known badge */ }
}
// The mode switch outside this module needs to know whether a workspace is open: the
// gradebook tab stays disabled until there is one.
export function hasOpenWorkspace() { return !!state; }
/** What 강의 운영 (teacher-online-manage.mjs) needs; null for an offline workspace, which keeps 성적 관리. */
export function onlineManageContext() {
  if (!state || !cloudMeta?.workspaceId) return null;
  return { cloudWorkspaceId: cloudMeta.workspaceId, workspace: state.workspace, publication: publishMeta,
    publishClient: getPublishClient(), gradingClient: getGradingClient(), settleSync };
}
/** 강의 운영 changed the publish state: the 배포 view shows the same state when the teacher comes back. */
export function notePublication(publication) {
  if (!cloudMeta?.workspaceId) return;
  publishMeta = publication || publishMeta;
  refreshPublishBadge();
}
const openManagePage = page => window.dispatchEvent(new CustomEvent('classtime:teacher-manage', { detail: { page } }));
export function setOpenedWorkspace(saved) {
  // A cancelled open carries no workspace; keep whatever is open now.
  if (!saved?.workspace) return false;
  if(saved?.reviewAccess?.id && invalidatedReviewAccess.has(saved.reviewAccess.id)) {
    toast('이미 종료된 공동 관리 편집 세션입니다. 강의를 다시 열어 주세요.','error');
    return false;
  }
  activeReviewAccess = saved?.reviewAccess || null;
  state = saved; generation++; savedReadinessEpoch = ++readinessEpoch;
  cloudMeta = saved?.cloud || (activeReviewAccess ? { workspaceId: activeReviewAccess.workspaceId } : saved?.workspace?.cloudWorkspaceId ? { workspaceId: saved.workspace.cloudWorkspaceId } : null);
  publishMeta = null;
  syncState = connectivity === 'offline' ? 'offline' : 'saved';
  pendingSyncCount = 0; syncError = ''; conflictInfo = null; startScreenView = defaultStartView();
  void refreshPublishStatus();
  const resume = readAuthoringResume(saved.workspace);
  activeProblem = resume?.problemId || null; authoringProblem = activeProblem;
  authoringSection = resume?.section || 'details'; authoringCategory = resume?.category || 'basic'; authoringDockMode = null;
  status(`저장본 ${state.revision} 열림`);
  // Edits that never reached the server (closed while offline, or right after an edit) continue now.
  if (cloudMeta && !activeReviewAccess) void settleSync();
}
export function onWorkspaceStateChange(listener) { workspaceStateListener = listener; }
// The status bar names the revision too; an autosave does not redraw the page, so it repaints only this text.
let paintRevision = () => {};
let saveStatus = '워크스페이스를 생성하거나 열어 주세요.', saveTone = '', statusNode = null, shellStatus = null;
let closing = false, switching = false, publicationInFlight = false, previewInFlight = false;
export async function withWorkspaceSwitch(change) {
  if (switching) return;
  switching = true;
  try { await flushWorkspace(); return await change(); }
  finally { switching = false; }
}
/**
 * Back to the start screen. Saves first like switching workspaces does; the file keeps this program's edit
 * lock until the program closes, as after a switch. Unsynced cloud changes stay queued and sync later.
 */
export async function closeWorkspace({ force = false } = {}) {
  if (!state || closing) return false;
  let closed = false;
  await withWorkspaceSwitch(async () => {
    if (!force) await settleSync(CLOSE_SYNC_WAIT_MS);
    if (!force && cloudMeta && (syncState === 'syncing' || pendingSyncCount > 0 || conflictInfo)) {
      const ok = await confirmAction('아직 온라인에 저장하지 않은 내용이 있습니다.', '그래도 닫기', {
        detail: '이 PC에는 저장되어 있습니다. 강의를 다시 열면 이어서 온라인에 저장합니다.', warning: true });
      if (!ok) return;
    }
    disposeWorkspaceEditor();
    state = null; generation++; activeReviewAccess = null;
    cloudMeta = null; publishMeta = null; conflictInfo = null; pendingSyncCount = 0; syncError = '';
    syncState = connectivity === 'offline' ? 'offline' : 'saved';
    activeProblem = authoringProblem = null; authoringDockMode = null;
    startScreenView = defaultStartView();
    closed = true;
  });
  if (!closed) return false;
  refreshPublishBadge();
  status('워크스페이스를 닫았습니다.');
  rerenderWorkspace();
  // Outside the workspace view the redraw above does not run; 강의 운영 must still learn the lecture is gone.
  workspaceStateListener?.(false);
  return true;
}
let activeProblem = null, workbench = null, referenceBench = null, teacherRun = null;
let releaseTestsSplit = () => {};
let authoringSection = 'details';
let authoringCategory = 'basic', authoringProblem = null, authoringDockMode = null;
const AUTHORING_RESUME_KEY = 'classtime.teacher.resume.';
const LESSON_COLLAPSE_KEY = 'classtime.teacher.collapsed-lessons.';
const collapsedByWorkspace = new Map();
function collapsedLessons(workspace) {
  if (!collapsedByWorkspace.has(workspace.id)) {
    let ids = [];
    try { const saved = JSON.parse(globalThis.localStorage?.getItem(LESSON_COLLAPSE_KEY + workspace.id) || '[]'); if (Array.isArray(saved)) ids = saved; } catch { /* optional storage */ }
    collapsedByWorkspace.set(workspace.id, new Set(ids.filter(id => typeof id === 'string')));
  }
  const collapsed = collapsedByWorkspace.get(workspace.id);
  const valid = new Set(workspace.lessons.map(lesson => lesson.id));
  for (const id of collapsed) if (!valid.has(id)) collapsed.delete(id);
  return collapsed;
}
function setLessonExpanded(workspace, id, expanded) {
  const collapsed = collapsedLessons(workspace);
  if (expanded) collapsed.delete(id); else collapsed.add(id);
  try { globalThis.localStorage?.setItem(LESSON_COLLAPSE_KEY + workspace.id, JSON.stringify([...collapsed])); } catch { /* optional storage */ }
}
export function readAuthoringResume(workspace, storage = globalThis.localStorage) {
  try {
    const saved = JSON.parse(storage?.getItem(AUTHORING_RESUME_KEY + workspace.id) || 'null');
    const problem = workspace.lessons.flatMap(lesson => lesson.problems).find(item => item.id === saved?.problemId);
    if (!problem) return null;
    const sections = problemAuthoringSections(problem).map(([id]) => id);
    return { problemId: problem.id, section: sections.includes(saved.section) ? saved.section : 'details', category: saved.category !== 'project' && problemAuthoringCategories(problem).some(([id]) => id === saved.category) ? saved.category : 'basic' };
  } catch { return null; }
}
function rememberAuthoring(workspace, problem) {
  if (!problem || state?.workspace !== workspace) return;
  try { localStorage.setItem(AUTHORING_RESUME_KEY + workspace.id, JSON.stringify({ problemId: problem.id, section: authoringSection, category: authoringCategory })); } catch { /* storage is optional */ }
}
// One capability model for tabs, resume and menu/command-palette entries.
export function problemAuthoringSections(problem) {
  if (!problem) return [];
  return [
    ['details', '문제 속성', 'book'],
    ...(!isQuiz(problem) ? [['code', '시작 코드', 'code']] : []),
    ...(problem.type !== 'theory' ? [['tests', isQuiz(problem) ? '정답 설정' : '채점 테스트', 'checkCircle']] : [])
  ];
}
// Keep problem-writing tabs in the teacher's workflow order, not the storage schema's order.
export function problemAuthoringCategories(problem) {
  const quiz = isQuiz(problem);
  return [
    ['basic', '기본 정보'],
    ...(!quiz ? [['project', '코드·프로젝트']] : []),
    ['grading', problem.type === 'theory' ? '완료·배점' : '채점 설정'],
    ['ai', '학습 지원'],
    ...(!quiz ? [['advanced', '고급 설정']] : [])
  ];
}
const starters = {
  java: { label: 'Java', path: 'Main.java', helper: 'Helper.java', content: 'public class Main {\n    public static void main(String[] args) {\n    }\n}\n' },
  python: { label: 'Python', path: 'main.py', helper: 'helper.py', content: 'def main():\n    pass\n\n\nif __name__ == "__main__":\n    main()\n' },
  csharp: { label: 'C#', path: 'Program.cs', helper: 'Helper.cs', content: 'public class Program\n{\n    public static void Main()\n    {\n    }\n}\n' },
  // R5: C/C++ (GCC) — console tests only.
  c: { label: 'C', path: 'main.c', helper: 'helper.c', content: '#include <stdio.h>\n\nint main(void) {\n    return 0;\n}\n' },
  cpp: { label: 'C++', path: 'main.cpp', helper: 'helper.cpp', content: '#include <iostream>\n\nint main() {\n    return 0;\n}\n' }
};
// Test cards the teacher opened (or just added) stay open across re-renders.
const openTests = new Set(), closedTests = new Set();
let referenceOutputRun = null;
const testIsOpen = (test, count) => openTests.has(test.id) || (count <= 2 && !closedTests.has(test.id));
const referenceFor = (problem, file) => Object.hasOwn(problem.referenceCode || {}, file.id) ? problem.referenceCode[file.id] : '';
// 완성 코드가 없으면 시작 코드를 그대로 보여 주고, 교사가 그 위에서 고친다.
const referenceSource = (problem, file) => Object.hasOwn(problem.referenceCode || {}, file.id) ? problem.referenceCode[file.id] : file.content;
function renewProblemIds(problem) {
  problem.id = crypto.randomUUID();
  const referenceCode = {};
  for (const file of problem.files) {
    const code = referenceFor(problem, file);
    file.id = crypto.randomUUID();
    if (code) referenceCode[file.id] = code;
  }
  if (problem.referenceCode) problem.referenceCode = referenceCode;
  for (const test of problem.tests || []) test.id = crypto.randomUUID();
}
const TEST_TYPE = { console: '콘솔', method: '함수·메서드', junit: 'JUnit', unittest: 'unittest', gui: '화면' };
const oneLine = text => String(text ?? '').replace(/\s+/g, ' ').trim();
const clip = (text, size = 28) => { const line = oneLine(text); return line.length > size ? `${line.slice(0, size)}…` : line; };
function describeTest(test, index) {
  const parts = [`${index + 1}. ${TEST_TYPE[test.type] || test.type}`, `${test.weight}점`];
  if (test.required) parts.push('필수');
  if (test.officialOnly) parts.push('비공개');
  if (test.type === 'console') {
    parts.push(`입력 ${test.input ? `「${clip(test.input, 18)}」` : '없음'} → ${test.compareOutput === false ? '콘솔 출력 비교 안 함' : test.expectedOutput ? `「${clip(test.expectedOutput, 18)}」` : '출력 미입력'}`);
    if (test.database?.query) parts.push('DB 검사');
  }
  else if (test.type === 'method') parts.push(`${test.className || '?'}.${test.methodName || '?'}`);
  else if (test.type === 'gui') { parts.push(`${test.steps?.length || 0}단계`); if (test.database?.query) parts.push('DB 검사'); }
  return parts.join(' · ');
}
// Monaco editors inside JUnit / unittest test cards; every re-render rebuilds the cards.
const testEditors = new Set();
function disposeTestEditors() { for (const editor of testEditors) editor.dispose?.(); testEditors.clear(); }
// Test code (JUnit, unittest) is edited with the same editor as the starter code: highlighting,
// indentation and completion. The editor grows with its content between 160px and 520px.
function testCodeEditor(monaco, value, language, onChange) {
  const settings = readIdeSettings(), host = el('div', 'test-code-editor');
  const look = editorOptionsFor(settings, language);
  const editor = monaco.editor.create(host, { value, language, theme: applySyntaxTheme(monaco, settings), automaticLayout: true,
    ...look, minimap: { enabled: false }, lineNumbers: 'on', insertSpaces: true, scrollBeyondLastLine: false, renderLineHighlight: 'line',
    scrollbar: { alwaysConsumeMouseWheel: false }, fixedOverflowWidgets: true });
  testEditors.add(editor);
  const fit = () => { if (host.style) host.style.height = `${Math.max(160, Math.min(520, (editor.getContentHeight?.() || 0) + 12))}px`; };
  editor.onDidContentSizeChange?.(fit); fit();
  editor.onDidChangeModelContent?.(() => onChange(editor.getValue()));
  return host;
}
// [문제 추가] popup: pick the format (code or 객관식·빈칸·단답형) and, for code, the language; name the
// problem, then add. Resolves { format, language, title } or null.
const FORMATS = [['code', '코드 작성', '시작 코드를 고쳐 채점 테스트로 확인'], ['choice', '객관식', '보기 중 정답 고르기 · 복수 정답 가능'],
  ['blank', '빈칸 채우기', '코드·문장 속 빈칸에 답 입력'], ['short', '단답형', '짧은 답 입력'],
  ['theory', '이론', '본문 끝까지 읽으면 자동으로 정답 처리']];
const LANGUAGE_HINTS = { java: '콘솔·메서드·JUnit 테스트', python: '콘솔·함수·unittest 테스트', csharp: '콘솔·메서드 테스트', c: '콘솔 테스트 (GCC)', cpp: '콘솔 테스트 (G++)' };
export function chooseNewProblem(lessonTitle, defaultLanguage = null) {
  return new Promise(resolve => {
    const previous = document.activeElement, dialog = createDialog('app-settings-dialog add-problem-dialog project-create-dialog', { label: '문제 추가' });
    const form = el('form', 'add-problem-form'); form.method = 'dialog';
    const head = el('header', 'add-problem-head');
    head.append(el('p', 'project-create-eyebrow', lessonTitle), el('h2', '', '새 문제 만들기'), el('p', 'small-muted', '문제 형식을 선택한 뒤 프로젝트와 이름을 설정하세요.'));
    const formats = el('div', 'add-problem-choices add-problem-formats'); formats.setAttribute('role', 'radiogroup'); formats.setAttribute('aria-label', '문제 형식');
    const choices = el('div', 'project-language-choices'); choices.setAttribute('role', 'radiogroup'); choices.setAttribute('aria-label', '언어');
    const templateList = el('div', 'project-template-list'); templateList.setAttribute('role', 'radiogroup'); templateList.setAttribute('aria-label', '프로젝트 유형');
    const languageSection = el('div', 'add-problem-languages');
    const framework = el('select', 'field-input');
    const frameworkField = el('label', 'field'); frameworkField.append(el('span', 'field-label', '.NET Framework 버전'), framework); frameworkField.hidden = true;
    for (const value of ['v4.7.2', 'v4.8', 'v4.8.1']) { const option = el('option', '', value.slice(1)); option.value = value; framework.append(option); }
    framework.value = 'v4.7.2';
    const templates = {
      java: [
        ['console', '일반 Java 프로젝트', 'ClassTime · 콘솔 및 메서드 테스트', ['src/Main.java'], 'terminal'],
        ['swing', 'Java 화면 앱 (Swing)', 'ClassTime에서 작성·실행 · Eclipse 선택 가능', ['src/app/Main.java', 'src/ui/MainFrame.java'], 'panel']
      ],
      csharp: [
        ['console', '콘솔 앱 (.NET SDK)', 'ClassTime · 기본 C# 실행 환경', ['Program.cs'], 'terminal'],
        ['framework-console', '콘솔 앱 (.NET Framework)', 'Visual Studio · MSBuild', ['Program.cs'], 'terminal'],
        ['windows-forms', 'Windows Forms 앱 (.NET Framework)', 'Visual Studio · 폼, 디자이너, 리소스', ['Program.cs', 'Form1.cs', 'Form1.Designer.cs', 'Form1.resx', 'App.config', 'Properties/AssemblyInfo.cs'], 'panel']
      ]
    };
    const languageFiles = { java: 'Main.java', csharp: 'Program.cs', python: 'main.py', c: 'main.c', cpp: 'main.cpp' };
    const name = labeled('문제 이름', '새 문제'); name.input.maxLength = 150;
    const preview = el('aside', 'project-create-preview');
    const summary = el('p', 'project-create-summary'), previewFiles = el('div', 'project-create-files');
    const settings = el('div', 'project-create-settings');
    const templateHeading = el('h3', 'add-problem-subhead', '프로젝트 유형');
    settings.append(el('h3', 'add-problem-subhead', '언어'), choices, templateHeading, templateList, frameworkField);
    preview.append(el('h3', '', '생성될 프로젝트'), summary, previewFiles);
    languageSection.append(settings, preview);
    const footer = el('footer', 'row-buttons add-problem-foot');
    const submit = el('button', 'button primary', '문제 만들기'); submit.type = 'submit'; submit.dataset.action = 'create-problem'; submit.disabled = true;
    const cancel = el('button', 'button subtle', '취소'); cancel.type = 'button';
    footer.append(cancel, submit);
    let language = null, format = 'code', projectType = null;
    const buttons = new Map(), formatButtons = new Map(), templateButtons = new Map();
    function options() {
      return templates[language] || (language ? [['console', starters[language].label + ' 프로젝트', LANGUAGE_HINTS[language] || '기본 실행 환경', [languageFiles[language]], 'terminal']] : []);
    }
    function paintPreview() {
      const choice = options().find(item => item[0] === projectType);
      frameworkField.hidden = language !== 'csharp' || !['framework-console', 'windows-forms'].includes(projectType);
      templateHeading.hidden = templateList.hidden = options().length <= 1;
      clear(previewFiles);
      summary.textContent = choice ? choice[1] + (frameworkField.hidden ? '' : ' · ' + framework.value.slice(1)) : '먼저 언어를 선택하세요.';
      for (const path of choice?.[3] || []) {
        const row = el('div', 'project-preview-file');
        row.append(fileIcon(path, { form: path === 'Form1.cs' }), el('span', '', path));
        previewFiles.append(row);
      }
      for (const [key, button] of templateButtons) { button.classList.toggle('selected', key === projectType); button.setAttribute('aria-checked', String(key === projectType)); }
    }
    framework.addEventListener('change', paintPreview);
    const pickFormat = value => {
      format = value; languageSection.hidden = value !== 'code'; submit.disabled = value === 'code' && !language;
      for (const [key, button] of formatButtons) { button.classList.toggle('selected', key === value); button.setAttribute('aria-checked', String(key === value)); }
    };
    const formatIcons = { code: 'code', choice: 'quizChoice', blank: 'quizBlank', short: 'quizShort', theory: 'book' };
    for (const [key, label, hint] of FORMATS) {
      const button = el('button', 'add-problem-choice'); button.type = 'button'; button.dataset.format = key; button.setAttribute('role', 'radio'); button.setAttribute('aria-label', label); button.title = hint;
      const heading = el('span', 'project-format-title'); heading.append(svgIcon(formatIcons[key]), el('strong', '', label));
      button.append(heading, el('span', 'small-muted', hint));
      button.addEventListener('click', () => pickFormat(key));
      formatButtons.set(key, button); formats.append(button);
    }
    const pick = value => {
      language = value; submit.disabled = false;
      clear(templateList); templateButtons.clear(); projectType = options()[0]?.[0] || null;
      for (const [key, label, hint, , icon] of options()) {
        const button = el('button', 'project-template-choice'); button.type = 'button'; button.dataset.projectType = key; button.setAttribute('role', 'radio'); button.setAttribute('aria-label', label);
        const copy = el('span', 'project-template-copy'); copy.append(el('strong', '', label), el('span', 'small-muted', hint));
        button.append(svgIcon(icon), copy, el('span', 'project-template-radio'));
        button.addEventListener('click', () => { projectType = key; paintPreview(); });
        templateButtons.set(key, button); templateList.append(button);
      }
      for (const [key, button] of buttons) { button.classList.toggle('selected', key === value); button.setAttribute('aria-checked', String(key === value)); }
      paintPreview();
    };
    for (const [key, { label }] of Object.entries(starters)) {
      const button = el('button', 'project-language-choice'); button.type = 'button'; button.dataset.language = key; button.setAttribute('role', 'radio'); button.setAttribute('aria-label', label); button.setAttribute('aria-checked', 'false');
      button.append(fileIcon(languageFiles[key] || 'main.txt'), el('span', '', label));
      button.addEventListener('click', () => pick(key));
      buttons.set(key, button); choices.append(button);
    }
    const body = el('div', 'project-create-body');
    body.append(el('h3', 'add-problem-subhead', '문제 형식'), formats, name.wrap, languageSection);
    form.append(head, body, footer);
    pickFormat('code');
    if (starters[defaultLanguage]) pick(defaultLanguage); else paintPreview();
    dialog.append(form);
    let done = false;
    const close = result => {
      if (done) return; done = true;
      closeDialog(dialog, previous);
      resolve(result);
    };
    const finish = () => { if (format === 'code' && !language) return; close({ format, language: format === 'code' ? language : null, projectType: format === 'code' && templates[language] ? projectType : null, framework: framework.value, title: name.input.value.trim() || '새 문제' }); };
    form.addEventListener('submit', event => { event.preventDefault(); finish(); });
    cancel.addEventListener('click', () => close(null));
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(null); });
    dialog.addEventListener('close', () => close(null));
    document.body.append(dialog); dialog.showModal();
    if (language) { name.input.focus?.(); name.input.select?.(); }
    else formatButtons.values().next().value?.focus?.();
  });
}
// Lesson popup for [수업 추가] (mode 'add') and [수업 설정] (mode 'edit'). It edits a copy and resolves
// { title, settings } on submit, or null when cancelled. Policy fields stay visible; empty ones inherit the workspace.
function lessonDialog({ mode, lesson, inherited = {}, manage = null }) {
  return new Promise(resolve => {
    const adding = mode === 'add';
    const draft = { title: lesson.title, settings: structuredClone(lesson.settings || {}) };
    const previous = document.activeElement, dialog = createDialog('app-settings-dialog lesson-settings-dialog', { label: adding ? '수업 추가' : '수업 설정' });
    const form = el('form', 'lesson-settings-form'); form.method = 'dialog';
    const head = el('header', 'add-problem-head');
    head.append(el('h2', '', adding ? '수업 추가' : '수업 설정'),
      el('p', 'small-muted', adding
        ? '빈 수업이 만들어집니다. 문제는 추가한 뒤에 넣습니다.'
        : '이 수업의 모든 문제에 적용됩니다. 채점 정책의 빈 칸은 워크스페이스 설정을 따릅니다.'));
    const body = el('div', 'lesson-settings-body');
    const basics = el('section', 'lesson-settings-basics');
    const name = labeled('수업 이름', draft.title); name.input.maxLength = 150;
    name.input.placeholder = '예: 3교시 · 배열';
    name.input.autocomplete = 'off';
    name.wrap.classList.add('lesson-name-field');
    const error = el('p', 'field-warning'); error.hidden = true; error.id = 'lesson-name-error';
    name.input.addEventListener('input', () => {
      draft.title = name.input.value;
      if (error.hidden) return;
      error.hidden = true;
      name.input.removeAttribute?.('aria-invalid');
      name.input.removeAttribute?.('aria-describedby');
      name.wrap.classList.remove?.('has-conflict');
    });
    basics.append(name.wrap, el('p', 'small-muted lesson-field-hint', '학생 화면의 수업 목록에 이 이름이 표시됩니다.'), error);
    lessonProgression(basics, draft, inherited.progression || 'free');
    const policy = el('section', 'lesson-settings-policy');
    const summary = el('header', 'lesson-policy-head');
    summary.append(el('h3', 'lesson-policy-title', '채점·실행 정책'), el('p', 'small-muted', '비워 두면 워크스페이스 설정을 따릅니다.'));
    policy.append(summary);
    const policyGrid = el('div', 'lesson-policy-grid'); policy.append(policyGrid);
    authoringPolicy(policyGrid, draft, inherited, () => {});
    if (adding) {
      const optionalPolicy = el('details', 'phase3-optional-policy');
      optionalPolicy.append(el('summary', '', '채점·실행 정책 (선택)'), policy);
      body.append(basics, optionalPolicy);
    } else body.append(basics, policy);
    let done = false;
    const close = (result = null) => {
      if (done) return; done = true;
      closeDialog(dialog, previous);
      resolve(result);
    };
    const footer = el('footer', 'lesson-settings-foot'), left = el('div', 'row-buttons'), buttons = el('div', 'row-buttons');
    if (manage) left.append(...manage(() => close(null)));
    const submit = el('button', 'button primary', adding ? '추가' : '저장'); submit.type = 'submit';
    const cancel = el('button', 'button subtle', '취소'); cancel.type = 'button';
    cancel.addEventListener('click', () => close(null));
    buttons.append(cancel, submit); footer.append(left, buttons);
    form.append(head, body, footer);
    form.addEventListener('submit', event => {
      event.preventDefault();
      const title = draft.title.trim();
      if (!title) {
        error.textContent = '수업 이름을 입력하세요.'; error.hidden = false;
        name.input.setAttribute('aria-invalid', 'true'); name.input.setAttribute('aria-describedby', error.id);
        name.wrap.classList.add('has-conflict');
        name.input.focus?.();
        dialog.classList.remove?.('shake'); void dialog.offsetWidth; dialog.classList.add('shake');
        return;
      }
      close({ title, settings: draft.settings });
    });
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(null); });
    dialog.addEventListener('close', () => close(null));
    dialog.append(form); document.body.append(dialog); dialog.showModal();
    name.input.focus?.(); name.input.select?.();
  });
}
// Review the saved revision without mutating or publishing it.
export function reviewPublication(workspace, { revision, lessonCount, problemCount, referenceCheck }) {
  return new Promise(resolve => {
    const previous = document.activeElement;
    const dialog = createDialog('app-settings-dialog phase3-publication-dialog', { label: '학생용 수업 파일 배포 전 검토' });
    const title = el('header', 'phase3-publication-head');
    title.append(el('h2', '', '학생용 수업 파일 배포 전 검토'), el('p', 'small-muted', `「${workspace.title}」 · 저장본 v${revision}`));
    const body = el('div', 'phase3-publication-body');
    const problems = workspace.lessons.flatMap(lesson => lesson.problems);
    const metrics = el('div', 'phase3-publication-metrics');
    for (const [label, count] of [['수업', lessonCount], ['문제', problemCount], ['추후 채점', problems.filter(p => p.deferredGrading).length], ['평가 전용', problems.filter(p => p.assessmentMode === 'assessment').length]]) {
      const item = el('div', 'phase3-publication-metric'); item.append(el('strong', '', String(count)), el('span', 'small-muted', label)); metrics.append(item);
    }
    body.append(metrics, el('p', '', '현재 저장본의 필수 배포 항목을 확인했습니다. 파일을 저장한 뒤 학생에게 직접 공유하세요.'));
    const missing = problems.filter(problem => !String(problem.description || '').trim()).length;
    const blankOutput = problems.filter(problem => !problem.deferredGrading && (problem.tests || []).some(test =>
      test.type === 'console' && test.compareOutput !== false && !String(test.expectedOutput ?? '').trim())).map(problem => problem.title);
    if (blankOutput.length) body.append(el('p', 'warning-note', `예상 출력이 빈 콘솔 테스트가 있습니다: ${blankOutput.slice(0, 5).join(', ')}${blankOutput.length > 5 ? ` 외 ${blankOutput.length - 5}문제` : ''}. 아무것도 출력하지 않은 코드가 정답이 됩니다. 의도한 설정인지 확인하세요.`));
    // In a sequential lesson a student who runs out of checks cannot go on unless the teacher allowed it.
    const deadEnds = workspace.lessons.filter(lesson => lesson.problems.slice(0, -1).some(problem => {
      const value = key => problem.settings?.[key] ?? lesson.settings?.[key] ?? workspace.settings?.[key] ?? PROGRAM_DEFAULTS[key];
      return value('progression') === 'sequential' && !value('unlockOnExhaustion') && problem.type !== 'theory' && !problem.deferredGrading && problem.assessmentMode !== 'assessment';
    })).map(lesson => lesson.title);
    if (deadEnds.length) body.append(el('p', 'warning-note', `순서대로 푸는 수업에서 정답 확인 기회를 모두 쓴 학생은 다음 문제로 넘어갈 수 없습니다: ${deadEnds.slice(0, 5).join(', ')}${deadEnds.length > 5 ? ` 외 ${deadEnds.length - 5}개` : ''}. 넘어가게 하려면 수업 설정의 [소진 시 다음 문제 해제]를 켜세요.`));
    if (missing) body.append(el('p', 'small-muted', `권장 사항: 문제 설명 미작성 ${missing}개 (배포를 막지 않습니다.)`));
    if (referenceCheck) {
      const skipped = referenceCheck.skipped || [];
      const checks = el('section', 'phase3-publication-checks');
      checks.append(el('h3', '', '배포 시 검증 예정'),
        el('p', '', `완성 코드 자동 검증 ${referenceCheck.automatic}개 (2회 반복)`),
        el('p', '', `DB 구조·초기 데이터 임시 복원 검증 ${referenceCheck.databaseChecks || 0}개`),
        el('p', '', `완성 코드 자동 실행 제외 ${skipped.length}개`));
      if (skipped.length) {
        const details = el('details', 'phase3-publication-skipped');
        details.append(el('summary', '', '별도 확인이 필요한 문제 보기'), el('p', 'small-muted', '제외된 문제는 교사가 별도로 확인해야 합니다.'));
        for (const item of skipped) details.append(el('p', '', `${item.label} · ${item.reason}`));
        checks.append(details);
      }
      body.append(checks);
    }
    body.append(el('p', 'small-muted', '학생용 파일에는 기존 배포 정책에 따라 허용된 내용만 포함됩니다. 작업 원본은 교사용으로 보관하세요.'));
    let done = false;
    const finish = result => { if (done) return; done = true; closeDialog(dialog, previous); resolve(result); };
    const footer = el('footer', 'row-buttons phase3-publication-footer');
    footer.append(action('취소', () => finish(false), 'button subtle'), action('저장 위치 선택', () => finish(true), 'button primary'));
    dialog.append(title, body, footer);
    dialog.addEventListener('cancel', event => { event.preventDefault(); finish(false); });
    dialog.addEventListener('close', () => finish(false));
    document.body.append(dialog); dialog.showModal();
  });
}
// Shown once the save location is chosen: the reference checks run next and can take minutes, so the
// teacher sees what is happening and can stop it. It opens on the first progress report and closes
// when publishing ends either way.
function publishProgressDialog() {
  let dialog = null, previous = null, bar, count, current, stop;
  const open = () => {
    if (dialog) return;
    previous = document.activeElement;
    dialog = createDialog('app-settings-dialog phase3-publication-dialog publish-progress-dialog', { label: '학생용 수업 파일 만드는 중' });
    const head = el('header', 'phase3-publication-head');
    head.append(el('h2', '', '학생용 수업 파일 만드는 중'),
      el('p', 'small-muted', '교사 완성 코드를 문제마다 두 번 채점해 배포 기준을 확인합니다. 문제 수가 많으면 몇 분 걸릴 수 있습니다. 끝나면 파일이 저장되고 이 창이 닫힙니다.'));
    const body = el('div', 'phase3-publication-body');
    bar = el('progress', 'publish-progress-bar'); bar.max = 1; bar.value = 0;
    count = el('p', 'publish-progress-count', '검증 준비 중…');
    current = el('p', 'small-muted publish-progress-current', '');
    for (const node of [count, current]) node.setAttribute('role', 'status');
    body.append(bar, count, current);
    const footer = el('footer', 'row-buttons phase3-publication-footer');
    stop = action('중단', async () => {
      stop.disabled = true; count.textContent = '중단하는 중…';
      try { await api.invoke('workspace:stop'); } catch { stop.disabled = false; }
    }, 'button subtle');
    footer.append(stop);
    dialog.append(head, body, footer);
    // Esc must not hide the window while the work goes on; the [중단] button stops it.
    dialog.addEventListener('cancel', event => event.preventDefault());
    document.body.append(dialog); dialog.showModal();
  };
  return {
    update({ done = 0, total = 0, label = null } = {}) {
      if (!total && !dialog) return;
      open();
      bar.max = Math.max(1, total); bar.value = Math.min(done, total);
      if (label) { count.textContent = `완성 코드 검증 ${done + 1}/${total}`; current.textContent = label; }
      else { bar.removeAttribute('value'); count.textContent = '실행 환경을 기록하고 파일을 저장하는 중…'; current.textContent = ''; }
    },
    close() { if (dialog) closeDialog(dialog, previous); dialog = null; }
  };
}
function validRelativePath(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 240 && !/[\\:\x00-\x1f<>"|?*]/.test(value) &&
    value.split('/').every(part => part && part !== '.' && part !== '..' && !/[. ]$/.test(part) &&
      !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part));
}
function askSourcePath(title, initial) {
  return new Promise(resolve => {
    const previous = document.activeElement, dialog = createDialog('app-settings-dialog add-problem-dialog', { label: title });
    const form = el('form', 'add-problem-form'); form.method = 'dialog';
    const field = labeled('상대 경로', initial || '');
    field.input.maxLength = 240; field.input.spellcheck = false; field.input.autocomplete = 'off';
    const error = el('p', 'field-warning auth-error'); error.setAttribute('role', 'alert');
    const footer = el('footer', 'row-buttons add-problem-foot');
    const submit = el('button', 'button primary', '확인'); submit.type = 'submit';
    const cancel = el('button', 'button subtle', '취소'); cancel.type = 'button';
    footer.append(cancel, submit);
    form.append(el('h2', '', title), el('p', 'small-muted', '수업 폴더 안의 상대 경로입니다. 예: Helper.java, src/Util.java'), field.wrap, error, footer);
    dialog.append(form);
    let done = false;
    const close = result => {
      if (done) return; done = true;
      closeDialog(dialog, previous);
      resolve(result);
    };
    form.addEventListener('submit', event => {
      event.preventDefault();
      const name = field.input.value.trim();
      if (!validRelativePath(name)) { error.textContent = '사용할 수 없는 경로입니다. 슬래시로 구분한 상대 경로를 입력하세요.'; field.input.focus?.(); return; }
      close(name);
    });
    cancel.addEventListener('click', () => close(null));
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(null); });
    dialog.addEventListener('close', () => close(null));
    document.body.append(dialog); dialog.showModal();
    field.input.focus?.(); field.input.select?.();
  });
}
/** AI 도우미 (src/shared/ai-assistant.mjs): the open workspace and the problem on screen, or null. */
export function aiWorkspaceContext() { return state ? { workspace: structuredClone(state.workspace), activeProblemId: activeProblem, generation } : null; }
// Lessons and problems the AI created stay highlighted in the explorer until the teacher opens them.
// The marks are kept per workspace on this PC, so they survive a restart.
const AI_MARKS_KEY = 'classtime.workspace.aiCreated.';
let aiMarks = null;
// Rows the last AI change created or edited: they play a one-off arrival animation on the next render.
const aiArrivals = new Map();
function aiMarksFor(workspaceId) {
  if (aiMarks?.workspaceId === workspaceId) return aiMarks;
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(AI_MARKS_KEY + workspaceId)); } catch { /* start empty */ }
  aiMarks = { workspaceId,
    lessons: new Set(Array.isArray(saved?.lessons) ? saved.lessons : []),
    problems: new Set(Array.isArray(saved?.problems) ? saved.problems : []) };
  return aiMarks;
}
function saveAiMarks(marks) {
  try {
    const key = AI_MARKS_KEY + marks.workspaceId;
    if (!marks.lessons.size && !marks.problems.size) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify({ lessons: [...marks.lessons], problems: [...marks.problems] }));
  } catch { /* the highlight is a convenience; keep it for this session only */ }
}
/** Turns off the AI highlight of one lesson or problem. Returns true when it was highlighted. */
function clearAiMark(kind, id) {
  if (!state) return false;
  const marks = aiMarksFor(state.workspace.id);
  if (!(kind === 'lesson' ? marks.lessons : marks.problems).delete(id)) return false;
  saveAiMarks(marks);
  return true;
}
/** Paints an explorer row: a lasting AI mark for items the AI created, a one-off arrival animation for fresh changes. */
function markAiRow(row, kind, id, after) {
  const marks = aiMarksFor(state.workspace.id);
  if ((kind === 'lesson' ? marks.lessons : marks.problems).has(id)) {
    row.classList.add('is-ai-created');
    const badge = el('span', 'ai-created-badge');
    badge.append(svgIcon('sparkle'), el('span', '', 'AI'));
    badge.title = `AI가 만든 ${kind === 'lesson' ? '수업' : '문제'}입니다. 선택하면 표시가 사라져요.`;
    after.after ? after.after(badge) : row.append(badge);
  }
  const arrival = aiArrivals.get(id);
  if (arrival) row.classList.add(arrival === 'new' ? 'ai-arrive-new' : 'ai-arrive-edited');
}
function unmarkAiRow(row) {
  if (!row) return;
  row.classList.remove('is-ai-created');
  row.querySelector?.('.ai-created-badge')?.remove();
}
/** Compares the workspace before and after an AI change: new items get a lasting mark, edited ones a short flash. */
function noteAiChanges(before, after) {
  const marks = aiMarksFor(after.id);
  const oldLessons = new Map(before.lessons.map(lesson => [lesson.id, lesson]));
  const oldProblems = new Map(before.lessons.flatMap(lesson => lesson.problems.map(problem => [problem.id, problem])));
  const lessonShape = ({ problems, ...rest }) => JSON.stringify({ ...rest, order: problems.map(problem => problem.id) });
  aiArrivals.clear();
  for (const lesson of after.lessons) {
    const old = oldLessons.get(lesson.id);
    if (!old) { marks.lessons.add(lesson.id); aiArrivals.set(lesson.id, 'new'); }
    else if (lessonShape(old) !== lessonShape(lesson)) aiArrivals.set(lesson.id, 'edited');
    for (const problem of lesson.problems) {
      const previous = oldProblems.get(problem.id);
      if (!previous) { marks.problems.add(problem.id); aiArrivals.set(problem.id, 'new'); }
      else if (JSON.stringify(previous) !== JSON.stringify(problem)) aiArrivals.set(problem.id, 'edited');
    }
  }
  // An undo or a deletion removes items: drop their marks too.
  const lessonIds = new Set(after.lessons.map(lesson => lesson.id));
  const problemIds = new Set(after.lessons.flatMap(lesson => lesson.problems.map(problem => problem.id)));
  for (const id of marks.lessons) if (!lessonIds.has(id)) marks.lessons.delete(id);
  for (const id of marks.problems) if (!problemIds.has(id)) marks.problems.delete(id);
  saveAiMarks(marks);
}
/** Takes over a workspace the AI changed (the same workspace only) and saves it like the teacher's own edits. */
export function applyAiWorkspace(document) {
  if (!state || !document || document.id !== state.workspace.id) return false;
  noteAiChanges(state.workspace, document);
  state.workspace = structuredClone(document);
  if (activeProblem && !document.lessons.some(lesson => lesson.problems.some(problem => problem.id === activeProblem))) activeProblem = null;
  changed(); rerenderWorkspace();
  return true;
}
export function revealAiWorkspaceTarget({ workspaceId, kind, id, testId }) {
  if (state?.workspace.id !== workspaceId) return false;
  const exists = kind === 'problem' ? state.workspace.lessons.some(lesson => lesson.problems.some(problem => problem.id === id))
    : kind === 'lesson' && state.workspace.lessons.some(lesson => lesson.id === id);
  return exists && revealWorkspaceItem(kind, id, testId);
}
export async function saveAiWorkspace(workspaceId, reason = 'autosave') {
  if (state?.workspace.id !== workspaceId) throw new Error('대상 워크스페이스를 먼저 열어 주세요.');
  await flushWorkspace(reason);
  if (state?.workspace.id !== workspaceId) throw new Error('저장하는 동안 워크스페이스가 바뀌었습니다.');
  return state.revision;
}
export async function restoreAiWorkspace(workspaceId, checkpoint, label = '') {
  if (state?.workspace.id !== workspaceId) throw new Error('이 변경의 워크스페이스를 먼저 열어 주세요.');
  if (!await confirmAction('AI 작업 직전으로 돌아갈까요?', '저장본 복원', {
    detail: `${label ? label + '\n' : ''}저장본 ${checkpoint}로 워크스페이스 전체를 복원합니다. 이후의 AI 작업과 직접 편집도 되돌아갑니다. 현재 상태는 저장 이력에 보관합니다.`, warning: true
  })) return false;
  return (await withWorkspaceSwitch(async () => {
    if (state?.workspace.id !== workspaceId) throw new Error('복원 전에 워크스페이스가 바뀌었습니다.');
    const revision = state.revision;
    state = await api.invoke('workspace:restore', { targetRevision: checkpoint, revision, workspaceId });
    generation++; savedReadinessEpoch = ++readinessEpoch; status(`저장본 ${state.revision}로 복원됨`); rerenderWorkspace();
    return true;
  })) === true;
}
export async function checkAiWorkspaceTarget({ workspaceId, id }) {
  if (state?.workspace.id !== workspaceId) throw new Error('이 문제의 워크스페이스를 먼저 열어 주세요.');
  const lesson = state.workspace.lessons.find(item => item.problems.some(problem => problem.id === id));
  const problem = lesson?.problems.find(item => item.id === id);
  if (!problem) throw new Error('문제가 이동되었거나 삭제되었습니다.');
  if (isQuiz(problem)) return { summary: '퀴즈 정답은 학생 화면 미리보기에서 확인하세요.' };
  if (!problem.tests?.length) return { summary: '등록된 채점 테스트가 없습니다.' };
  const external = problem.externalIde?.enabled;
  if (!external && !Object.values(problem.referenceCode || {}).some(code => code.trim())) return { summary: '채점할 테스트 기준 코드가 없습니다.' };
  const revision = await saveAiWorkspace(workspaceId);
  const result = await api.invoke('workspace:execute', { workspaceId, revision, lessonId: lesson.id, problemId: id, mode: external && !Object.values(problem.referenceCode || {}).some(code => code.trim()) ? 'check' : 'check-reference' });
  const detail = external ? describeResult(result, { teacher: true }) : describeCheck(result, problem.tests, { teacher: true });
  const cases = result.details || [];
  const failed = cases.find(item => !item.passed && problem.tests.some(test => test.id === item.id));
  return { summary: result.infrastructure ? '채점 환경 오류' : cases.length
    ? `${cases.filter(item => item.passed).length}/${cases.length}개 통과`
    : result.passed ? '통과' : '미통과', detail, testId: failed?.id };
}
export function disposeWorkspaceEditor() {
  refreshReadiness = pendingReadiness = () => {};
  releaseTestsSplit(); releaseTestsSplit = () => {};
  disposeTestEditors(); teacherRun?.dispose(); teacherRun = null;
  workbench?.dispose(); workbench = null;
  referenceBench?.dispose(); referenceBench = null;
}
// The grading-test list sits to the right of the solution editor. Width survives re-renders.
function testsSplit(host) {
  const handle = el('div', 'ide-splitter ide-splitter-vertical reference-split');
  handle.setAttribute('role', 'separator');
  handle.setAttribute('aria-orientation', 'vertical');
  handle.setAttribute('aria-label', '오른쪽 패널 너비 조절');
  handle.tabIndex = 0;
  let width = readIdeSettings().testsPaneWidth;
  const apply = value => {
    width = Math.max(280, Math.min(720, Math.round(value)));
    host.style?.setProperty?.('--tests-pane-width', `${width}px`);
    handle.setAttribute('aria-valuenow', String(width));
    handle.setAttribute('aria-valuemin', '280');
    handle.setAttribute('aria-valuemax', '720');
    referenceBench?.editor?.layout?.();
    workbench?.editor?.layout?.();
  };
  apply(width);
  let active = false;
  const move = event => {
    if (!active && event.keyStep === undefined) return;
    const right = host.getBoundingClientRect?.().right;
    const next = event.keyStep !== undefined ? width - event.keyStep : (right ?? 0) - event.clientX;
    if (!Number.isFinite(next)) return;
    apply(next);
    event.preventDefault?.();
  };
  const save = () => {
    const settings = readIdeSettings();
    settings.testsPaneWidth = width;
    writeIdeSettings(settings);
  };
  const stop = () => { if (!active) return; active = false; document.body.classList?.remove('ide-dragging'); save(); };
  handle.addEventListener('mousedown', event => { active = true; document.body.classList?.add('ide-dragging'); event.preventDefault?.(); });
  globalThis.window?.addEventListener?.('mousemove', move);
  globalThis.window?.addEventListener?.('mouseup', stop);
  handle.addEventListener('keydown', event => {
    const step = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -16 : event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 16 : 0;
    if (!step) return;
    event.preventDefault?.();
    move({ keyStep: step });
    save();
  });
  releaseTestsSplit = () => {
    globalThis.window?.removeEventListener?.('mousemove', move);
    globalThis.window?.removeEventListener?.('mouseup', stop);
  };
  return handle;
}
window.addEventListener('beforeunload', event => {
  if (!state || closing) return;
  event.preventDefault(); event.returnValue = false;
  flushWorkspace().then(async () => {
    await settleSync(CLOSE_SYNC_WAIT_MS);
    if (cloudMeta && (syncState === 'syncing' || pendingSyncCount > 0 || conflictInfo)) {
      const ok = await confirmAction('아직 온라인에 저장하지 않은 내용이 있습니다.', '그래도 종료', {
        detail: '이 PC에는 저장되어 있습니다. 강의를 다시 열면 이어서 온라인에 저장합니다.', warning: true
      });
      if (!ok) return;
    }
    closing = true; window.close();
  }).catch(async error => {
    // A pending app update is cancelled by the main process (electron/main.cjs before-quit).
    await api.invoke('settings:reset-cancel');
    showError(error);
    if (await confirmAction('워크스페이스를 저장할 수 없습니다.', '저장하지 않고 종료', {
      detail: '저장하지 못한 변경 내용은 종료하면 사라집니다.', warning: true })) {
      closing = true; window.close();
    }
  }).catch(showError);
});
function updateSyncStatusBar() {
  if (!ideRef) return;
  if (!state) { ideRef.setStatus('sync', ''); return; }
  const effective = syncState === 'removed' ? 'removed'
    : conflictInfo || syncState === 'conflict' ? 'conflict'
    : authExpired ? 'auth_expired'
    : connectivity === 'offline' ? 'offline'
    : syncState;
  const shouldShow = Boolean(cloudMeta) || ['offline', 'auth_expired', 'conflict', 'failed', 'pending', 'syncing', 'removed'].includes(effective);
  if (!shouldShow) { ideRef.setStatus('sync', ''); return; }
  const info = describeSyncState(effective, { isCloud: !!cloudMeta, pendingCount: pendingSyncCount, lastError: syncError });
  let run;
  if (effective === 'removed') run = () => noticeRemovedWorkspace({ force: true });
  else if (effective === 'conflict') run = () => openConflictResolution();
  else if (effective === 'failed' || effective === 'pending') run = () => syncWorkspaceNow();
  else if (effective === 'auth_expired') run = () => openLoginScreen({ role: 'teacher' });
  else if (effective === 'offline') run = () => toast(info.detail, 'info');
  ideRef.setStatus('sync', info.label, { side: 'right', tone: info.tone, title: info.detail, icon: info.icon, run });
}
async function openConflictResolution() {
  if (!state) return;
  const wsId = cloudMeta?.workspaceId || state.workspace.id;
  const opened = generation, reviewAccess = activeReviewAccess?.id;
  const isCurrent = () => opened === generation && reviewAccess === activeReviewAccess?.id;
  let detail = conflictInfo;
  if (!detail?.local || !detail?.cloud) {
    const res = await getCloudClient().getConflictDetail({ workspaceId: wsId });
    if (!isCurrent()) return;
    if (res?.ok === false) { toast(res.error?.message || '온라인 내용을 불러오지 못했습니다.', 'error'); return; }
    detail = res?.conflict || res?.data || res || detail || { workspaceId: wsId };
  }
  await openSyncConflictDialog({ ...detail, workspaceId: wsId }, {
    client: getCloudClient(),
    canSaveCopy: !reviewAccess,
    isCurrent,
    onResolved: ({ result }) => {
      if (result?.workspace) { setOpenedWorkspace(result); rerenderWorkspace(); }
      else { conflictInfo = null; syncState = 'saved'; pendingSyncCount = 0; updateSyncStatusBar(); }
    }
  });
}
// The lecture was deleted on another PC (or access to it was removed): saving online cannot succeed again.
// Asked once per open lecture; the status bar item asks again on click. The local copy is never touched.
async function noticeRemovedWorkspace({ force = false } = {}) {
  if (!state || !cloudMeta) return;
  const opened = generation;
  if (!force && removedNoticeFor === opened) return;
  removedNoticeFor = opened;
  const save = await confirmAction('이 온라인 강의를 더 이상 찾을 수 없습니다.', '백업 저장 후 닫기', {
    detail: '다른 PC나 다른 창에서 강의를 삭제했거나 공동 관리 권한이 해제되었을 수 있습니다. 지금까지의 내용은 이 PC에 남아 있으며, 온라인에는 더 저장하지 않습니다. 휴지통에서 강의를 되돌린 뒤 다시 열면 이어서 저장할 수 있습니다.',
    warning: true
  }).catch(() => false);
  if (!save || opened !== generation || !state) return;
  try {
    await flushWorkspace();
    const destination = await api.invoke('workspace:backup');
    if (!destination || opened !== generation) return;
    toast(`백업 완료: ${destination}`, 'success');
    await closeWorkspace({ force: true });
  } catch (error) { showError(error); }
}
const CLOSE_SYNC_WAIT_MS = 10_000;
// Codes after which the engine tries again by itself; the edit is waiting, not lost.
const SYNC_RETRY_CODES = ['network_unavailable', 'network_timeout', 'rate_limited', 'upstream_unavailable', 'upstream_timeout'];
function applySyncError(error) {
  const code = error?.code;
  if (code === 'unauthorized' || code === 'session_expired' || code === 'session_revoked') {
    authExpired = true; syncState = 'auth_expired';
  } else if (REMOVED_CODES.includes(code)) {
    syncState = 'removed'; syncError = error?.message || '';
    void noticeRemovedWorkspace();
  } else {
    syncState = 'failed';
    syncError = error?.message || (code === 'account_mismatch' ? '다른 계정의 온라인 강의입니다.' : '온라인에 저장하지 못했습니다.');
  }
}
/**
 * Show what really reached the server. A finished save on this PC says nothing about that: only the sync engine
 * knows whether this file differs from the last synced copy.
 */
async function refreshSyncState() {
  if (!state || !cloudMeta) return;
  const session = generation;
  const res = await getCloudClient().getSyncStatus({ workspaceId: cloudMeta.workspaceId });
  if (session !== generation || !state || !cloudMeta) return;
  const info = res?.status, unsent = info?.hasLocalChanges === true;
  if (info?.hasConflict && !conflictInfo) conflictInfo = info.conflict || { workspaceId: cloudMeta.workspaceId };
  pendingSyncCount = unsent ? Math.max(1, pendingSyncCount) : 0;
  if (syncState !== 'removed') {
    syncState = connectivity === 'offline' ? 'offline' : authExpired ? 'auth_expired' : conflictInfo ? 'conflict'
      : !unsent ? 'saved' : ['failed', 'syncing'].includes(syncState) ? syncState : 'pending';
  }
  updateSyncStatusBar();
}
/** Send edits that are still only on this PC now, instead of waiting for the automatic save. */
async function settleSync(maxWaitMs = 0) {
  if (!state || !cloudMeta) return;
  const session = generation;
  await refreshSyncState();
  if (session !== generation || !['pending', 'failed'].includes(syncState)) return;
  const sent = syncWorkspaceNow().catch(() => {});
  if (!maxWaitMs) { await sent; return; }
  let limit;
  await Promise.race([sent, new Promise(resolve => { limit = setTimeout(resolve, maxWaitMs); })]);
  clearTimeout(limit);
}
async function syncWorkspaceNow() {
  if (!state || !cloudMeta) return;
  if (syncState === 'removed') { void noticeRemovedWorkspace({ force: true }); return; }
  if (connectivity === 'offline') {
    syncState = 'pending';
    pendingSyncCount = Math.max(1, pendingSyncCount);
    updateSyncStatusBar();
    return;
  }
  const session = generation, epoch = readinessEpoch;
  syncState = 'syncing'; syncError = ''; updateSyncStatusBar();
  const res = await getCloudClient().syncNow({
    workspaceId: cloudMeta.workspaceId,
    workspace: structuredClone(state.workspace),
    revision: state.revision
  });
  if (session !== generation || epoch !== readinessEpoch) return;
  if (res?.status === 'conflict' || res?.error?.code === 'revision_conflict') {
    syncState = 'conflict';
    conflictInfo = res.conflict || { workspaceId: cloudMeta.workspaceId };
  } else if (res?.ok === false) {
    applySyncError(res.error);
  } else {
    syncState = 'saved'; pendingSyncCount = 0; syncError = ''; conflictInfo = null;
    if (res?.cloud) cloudMeta = res.cloud;
  }
  updateSyncStatusBar();
  if (res?.status === 'remote_newer') void offerNewerCopy();
}
let newerCopyAsked = false;
/** Another PC changed the lecture and nothing here is unsent: load that copy only when the teacher agrees. */
async function offerNewerCopy() {
  if (newerCopyAsked) return;
  newerCopyAsked = true;
  const session = generation, workspaceId = cloudMeta?.workspaceId;
  try {
    const load = await confirmAction('다른 PC에서 고친 새 내용이 온라인에 있습니다.', '새 내용 불러오기', {
      detail: '지금 열린 내용은 이 PC에 백업한 뒤 바꿉니다. 불러오지 않고 계속 고치면 나중에 어느 쪽을 남길지 골라야 합니다.'
    });
    if (!load || session !== generation || !state) return;
    await withWorkspaceSwitch(async () => {
      const loaded = await getCloudClient().openWorkspace({ workspaceId });
      if (session !== generation) return;
      if (loaded?.ok === false) { toast(loaded.error?.message || '새 내용을 불러오지 못했습니다.', 'error'); return; }
      if (loaded?.workspace) { setOpenedWorkspace(loaded); rerenderWorkspace(); toast('온라인의 새 내용을 불러왔습니다.', 'success'); }
    });
  } catch (error) { showError(error); }
  finally { newerCopyAsked = false; }
}
function status(message, tone = '') {
  saveStatus = message; saveTone = tone;
  if (statusNode?.isConnected) { statusNode.textContent = message; statusNode.setAttribute('data-tone', tone); }
  shellStatus?.(message, tone);
}
function persist(reason = 'autosave') {
  if (!state) return queue;
  const document = structuredClone(state.workspace), session = generation, epoch = readinessEpoch, reviewAccessId = activeReviewAccess?.id;
  queue = queue.catch(() => {}).then(async () => {
    if (session !== generation) return;
    status('저장 중…', 'info');
    if (cloudMeta) { syncState = 'saving'; updateSyncStatusBar(); }
    try {
      const saved = await api.invoke('workspace:save', { workspace: document, revision: state.revision, reason, ...(reviewAccessId?{reviewAccessId}:{}) });
      if (session !== generation) return saved; // Never update the newly opened workspace with an old save response.
      state.revision = saved.revision;
      paintRevision();
      if (epoch === readinessEpoch) status(saved.warning || `${reason === 'manual' ? '저장됨' : '자동 저장됨'} · 저장본 ${saved.revision}`, saved.warning ? 'warn' : '');
      else status('변경됨 · 자동 저장 대기', 'info');
      if (cloudMeta) await refreshSyncState();
      refreshHistory();
      if (session === generation) { savedReadinessEpoch = epoch; if (epoch === readinessEpoch) refreshReadiness(); }
      return saved;
    } catch (error) {
      if (session === generation) {
        status('저장 실패 · 변경 내용이 아직 저장되지 않았습니다.', 'err');
        if (cloudMeta) { syncState = 'failed'; syncError = '로컬 저장 실패'; updateSyncStatusBar(); }
      }
      throw error;
    }
  });
  return queue;
}
function changed() {
  if(!state)return;
  readinessEpoch++;
  pendingReadiness();
  status('변경됨 · 자동 저장 대기', 'info');
  if (cloudMeta && connectivity === 'offline') {
    pendingSyncCount = Math.max(1, pendingSyncCount);
    updateSyncStatusBar();
  }
  clearTimeout(timer);
  timer = setTimeout(() => { timer = null; persist().catch(showError); }, 500);
}
export async function flushWorkspace(reason = 'autosave') {
  clearTimeout(timer); timer = null;
  return persist(reason);
}
window.__classtimeFlush = async (close = true) => { await flushWorkspace(); if (close) closing = true; };
// Same limits as the test checks in core/workspace.cjs normalizeWorkspace.
const QUALIFIED_NAME = /^(?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$][\w$]*$/;
export function testFieldIssue(key, value) {
  if (key === 'input' || key === 'expectedOutput') return value.length > 10000 ? `10,000자 이하로 입력하세요(현재 ${value.length.toLocaleString('ko-KR')}자).` : null;
  if (key === 'className') return value.length <= 200 && QUALIFIED_NAME.test(value) ? null : '패키지를 포함한 이름을 입력하세요(예: Main, app.Solution).';
  if (key === 'methodName') return value.length <= 100 && /^[A-Za-z_$][\w$]*$/.test(value) ? null : '메서드·함수 이름을 영문·숫자·_로 입력하세요.';
  return null;
}
function edit(host, title, value, change) {
  const field = labeled(title, value);
  field.input.maxLength = 150;
  bindTitle(field.input, () => value, next => { value = next; change(next); changed(); });
  host.append(field.wrap);
}
/**
 * A name field. The workspace refuses an empty name, and with it every autosave, so a cleared field is not
 * applied while the teacher types; leaving it empty puts the last name back.
 */
function bindTitle(input, current, apply) {
  input.addEventListener('input', () => { if (input.value.trim()) apply(input.value); });
  input.addEventListener('change', () => {
    if (input.value.trim()) return;
    input.value = current();
    toast('이름은 비워 둘 수 없습니다. 이전 이름으로 되돌렸습니다.', 'warning');
  });
}
// Lesson popup: the same progression values as the workspace select, shown as explained choices.
// The native select stays in the form so existing tests and keyboard submit keep one source of truth.
function lessonProgression(host, target, inherited) {
  const inheritedMode = inherited === 'sequential' ? 'sequential' : 'free';
  const modes = [
    ['', '워크스페이스와 같게', inheritedMode === 'sequential'
      ? '지금 워크스페이스는 순차형입니다. 나중에 바꾸면 이 수업도 따라갑니다.'
      : '지금 워크스페이스는 자유형입니다. 나중에 바꾸면 이 수업도 따라갑니다.'],
    ['free', '자유형', '학생이 이 수업의 문제를 원하는 순서대로 풉니다.'],
    ['sequential', '순차형', '앞 문제를 통과해야 다음 문제가 열립니다.']
  ];
  const block = el('div', 'lesson-progression');
  const heading = el('span', 'field-label', '문제 진행 방식'); heading.id = 'lesson-progression-label';
  block.append(heading);
  const label = el('label', 'field lesson-progression-native');
  label.setAttribute('aria-hidden', 'true');
  label.append(el('span', 'field-label', '문제 진행 방식'));
  const select = el('select', 'field-input'); select.tabIndex = -1;
  for (const [value, title] of modes) {
    const item = el('option', '', value ? title : `상속 (${inheritedMode === 'sequential' ? '순차형' : '자유형'})`);
    item.value = value; select.append(item);
  }
  select.value = target.settings.progression || '';
  label.append(select);
  const choices = el('div', 'add-problem-choices lesson-progression-choices');
  choices.setAttribute('role', 'radiogroup'); choices.setAttribute('aria-labelledby', heading.id);
  const buttons = new Map();
  const paint = () => {
    for (const [value, button] of buttons) {
      const on = value === select.value;
      button.classList.toggle('selected', on);
      button.tabIndex = on ? 0 : -1;
      button.setAttribute('aria-checked', on ? 'true' : 'false');
    }
  };
  const apply = value => { select.value = value; select.dispatchEvent(new Event('change')); buttons.get(value)?.focus?.(); };
  for (const [value, title, hint] of modes) {
    const button = el('button', 'add-problem-choice'); button.type = 'button'; button.setAttribute('role', 'radio');
    button.append(el('strong', '', title), el('span', 'small-muted', hint));
    button.addEventListener('click', () => apply(value));
    buttons.set(value, button); choices.append(button);
  }
  select.addEventListener('change', () => {
    if (select.value) target.settings.progression = select.value; else delete target.settings.progression;
    paint();
  });
  choices.addEventListener('keydown', event => {
    const order = modes.map(([value]) => value);
    const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const index = order.indexOf(select.value);
    apply(order[(index + step + order.length) % order.length]);
  });
  paint();
  block.append(choices, label);
  host.append(block);
}
function progression(host, target, inherited, refresh, { silent = false } = {}) {
  const wrap = el('label', 'field'); wrap.append(el('span', 'field-label', '문제 진행 방식'));
  const select = el('select', 'field-input');
  for (const [value, label] of [['', `상속 (${inherited === 'sequential' ? '순차형' : '자유형'})`], ['free', '자유형'], ['sequential', '순차형']]) {
    const item = el('option', '', label); item.value = value; select.append(item);
  }
  select.value = target.settings.progression || '';
  select.addEventListener('change', () => {
    if (select.value) target.settings.progression = select.value; else delete target.settings.progression;
    if (!silent) changed(); refresh();
  });
  wrap.append(select); host.append(wrap);
}
function workspaceLanguage(host, target, onChange) {
  const field = el('label', 'field');
  const select = el('select', 'field-input');
  for (const [id, { label }] of Object.entries(starters)) {
    const option = el('option', '', label); option.value = id; select.append(option);
  }
  select.value = target.settings.language || 'java';
  select.addEventListener('change', () => { target.settings.language = select.value; onChange(); });
  field.append(el('span', 'field-label', '기본 언어'), select); host.append(field);
}

export function createWorkspaceDialog(currentSettings, { defaultStorage = 'local' } = {}) {
  return new Promise(resolve => {
    const draft = { settings: {} };
    let pending = false, closed = false, storageMode = defaultStorage === 'cloud' ? 'cloud' : 'local';
    let cloudAuth = null, cloudAuthChecked = false;
    const previous = document.activeElement;
    const dialog = createDialog('app-settings-dialog lesson-settings-dialog workspace-create-dialog', { labelledBy: 'workspace-create-title' });
    const form = el('form', 'lesson-settings-form');
    const header = el('header', 'add-problem-head');
    const heading = el('h2', '', '새 워크스페이스'); heading.id = 'workspace-create-title';
    header.append(heading);
    const body = el('div', 'lesson-settings-body');
    const name = labeled('워크스페이스 이름', '새 워크스페이스');
    name.input.required = true; name.input.maxLength = 150; name.input.autocomplete = 'off';
    const description = labeled('설명 (선택)', '', true);
    description.input.maxLength = 500;
    description.input.rows = 2;
    description.input.placeholder = '수업 대상, 주차 등 간단한 설명을 입력하세요.';

    const storageSection = el('div', 'workspace-create-storage');
    storageSection.append(el('span', 'field-label', '저장 방식'));
    const storageGroup = el('div', 'add-problem-choices workspace-storage-choices');
    storageGroup.setAttribute('role', 'radiogroup');
    storageGroup.setAttribute('aria-label', '저장 방식');
    const localBtn = el('button', 'add-problem-choice'); localBtn.type = 'button'; localBtn.dataset.storage = 'local'; localBtn.setAttribute('role', 'radio');
    localBtn.append(el('strong', '', '이 PC의 파일'), el('span', 'small-muted', '로그인 없이 쓰고, 수업 파일을 만들어 학생에게 나눠 줍니다.'));
    const cloudBtn = el('button', 'add-problem-choice'); cloudBtn.type = 'button'; cloudBtn.dataset.storage = 'cloud'; cloudBtn.setAttribute('role', 'radio');
    cloudBtn.append(el('strong', '', '온라인 강의'), el('span', 'small-muted', '계정에 저장하고, 학생은 입장 코드로 들어옵니다.'));
    storageGroup.append(...(storageMode === 'cloud' ? [cloudBtn, localBtn] : [localBtn, cloudBtn]));
    storageSection.append(storageGroup);

    const cloudStatusBox = el('div', 'workspace-create-cloud-status');
    const cloudAuthWarning = el('p', 'warning-note'); cloudAuthWarning.hidden = true;
    const cloudLoginBtn = action('ClassTime 계정 로그인', () => openCloudAccountDialog({ role: 'teacher' }), 'button subtle compact', 'user');
    cloudLoginBtn.hidden = true;
    cloudStatusBox.append(cloudAuthWarning, cloudLoginBtn);

    const location = labeled('저장 경로', '');
    location.input.readOnly = true; location.input.placeholder = '.classworkspace 파일 선택';
    const pathRow = el('div', 'workspace-create-path');
    const policies = el('section', 'lesson-settings-policy');
    const basics = el('div', 'lesson-policy-grid');
    const settings = el('div', 'lesson-policy-grid');
    const paintSettings = () => {
      basics.replaceChildren(); settings.replaceChildren();
      workspaceLanguage(basics, draft, () => {});
      progression(basics, draft, 'free', () => {}, { silent: true });
      authoringPolicy(settings, draft, {}, () => {}, undefined, { live: true });
    };
    const browse = action('찾아보기', () => perform(async () => {
      const selected = await api.invoke('workspace:create-path', { title: name.input.value.trim() });
      if (selected) location.input.value = selected;
    }), 'button subtle', 'folderOpen');
    pathRow.append(location.wrap, browse);
    const policyHead = el('div', 'workspace-create-policy-head');
    policyHead.append(el('h3', 'lesson-policy-title', '기본 채점·실행 설정'));
    if (currentSettings) policyHead.append(action('열린 작업 설정 가져오기', () => {
      draft.settings = structuredClone(currentSettings); paintSettings();
    }, 'button subtle compact'));
    policies.append(policyHead, settings);
    body.append(name.wrap, description.wrap, storageSection, cloudStatusBox, pathRow, basics, policies);
    paintSettings();
    const footer = el('footer', 'lesson-settings-foot workspace-create-footer');
    const notice = el('p', 'field-warning workspace-create-error');
    notice.setAttribute('role', 'alert'); notice.hidden = true;
    const buttons = el('div', 'row-buttons');
    const cancel = action('취소', () => finish(null), 'button subtle');
    const submit = el('button', 'button primary', '만들기'); submit.type = 'submit';
    buttons.append(cancel, submit);
    footer.append(notice, buttons);
    form.append(header, body, footer);

    const paintStorageMode = () => {
      const isCloud = storageMode === 'cloud';
      localBtn.classList.toggle('selected', !isCloud);
      localBtn.setAttribute('aria-checked', String(!isCloud));
      cloudBtn.classList.toggle('selected', isCloud);
      cloudBtn.setAttribute('aria-checked', String(isCloud));
      pathRow.hidden = isCloud;
      cloudStatusBox.hidden = !isCloud || (cloudAuthChecked && Boolean(cloudAuth?.signedIn)) || !cloudAuthChecked;
      heading.textContent = isCloud ? '새 온라인 강의' : '새 워크스페이스';
      name.wrap.children[0].textContent = isCloud ? '강의 이름' : '워크스페이스 이름';
      if (['새 워크스페이스', '새 강의'].includes(name.input.value)) name.input.value = isCloud ? '새 강의' : '새 워크스페이스';
      if (!isCloud) {
        cloudAuthWarning.hidden = true;
        cloudLoginBtn.hidden = true;
        if (!pending) submit.disabled = false;
      } else {
        if (!cloudAuthChecked) {
          cloudAuthWarning.hidden = true;
          cloudLoginBtn.hidden = true;
          void refreshCloudAuth();
        } else if (!cloudAuth?.configured) {
          cloudAuthWarning.textContent = '이 버전에서는 온라인 강의를 만들 수 없습니다. 이 PC의 파일을 선택하세요.';
          cloudAuthWarning.hidden = false;
          cloudLoginBtn.hidden = true;
          if (!pending) submit.disabled = true;
        } else if (!cloudAuth?.signedIn) {
          cloudAuthWarning.textContent = '온라인 강의를 만들려면 로그인해야 합니다.';
          cloudAuthWarning.hidden = false;
          cloudLoginBtn.hidden = false;
          if (!pending) submit.disabled = true;
        } else {
          cloudAuthWarning.hidden = true;
          cloudLoginBtn.hidden = true;
          if (!pending) submit.disabled = false;
        }
      }
    };
    async function refreshCloudAuth() {
      cloudAuth = await getCloudClient().getAuthState().catch(() => ({ configured: false, signedIn: false }));
      cloudAuthChecked = true;
      if (!closed) paintStorageMode();
    }
    localBtn.addEventListener('click', () => { storageMode = 'local'; notice.hidden = true; paintStorageMode(); });
    cloudBtn.addEventListener('click', () => { storageMode = 'cloud'; notice.hidden = true; paintStorageMode(); });
    paintStorageMode();

    function finish(result) {
      if (closed) return;
      closed = true;
      closeDialog(dialog, previous);
      resolve(result);
    }
    function showProblem(message) { notice.textContent = message; notice.hidden = false; }
    async function perform(operation) {
      if (pending) return;
      const previousControl = document.activeElement;
      pending = true; body.inert = true; cancel.disabled = submit.disabled = true; notice.hidden = true;
      try { await operation(); }
      catch (error) {
        const message = String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
        showProblem(error?.code === 'EEXIST' || /\bEEXIST\b/.test(message)
          ? '이 이름의 파일이 이미 있습니다. 다른 저장 경로를 선택하세요.' : message);
      } finally {
        pending = false; body.inert = false; cancel.disabled = submit.disabled = false;
        paintStorageMode();
        if (dialog.open && previousControl?.isConnected) previousControl.focus?.();
      }
    }
    form.addEventListener('submit', event => {
      event.preventDefault();
      const title = name.input.value.trim(), desc = description.input.value.trim(), path = location.input.value;
      if (!title) { showProblem('이름을 입력하세요.'); name.input.focus(); return; }
      if (storageMode === 'cloud') {
        perform(async () => {
          const res = await getCloudClient().createWorkspace({ title, description: desc, settings: draft.settings });
          if (!res || res.ok === false) {
            showProblem(res?.error?.message || '온라인 강의를 만들지 못했습니다. 잠시 후 다시 시도하세요.');
            return;
          }
          const loaded = res.workspace ? res : { workspace: res.data || res, revision: res.revision || 1, cloud: res.cloud || { workspaceId: res.id || res.data?.id } };
          finish(loaded);
        });
        return;
      }
      if (!path) { showProblem('저장 경로를 선택하세요.'); browse.focus(); return; }
      perform(async () => {
        const saved = await api.invoke('workspace:create', { title, ...(desc ? { description: desc } : {}), path, settings: draft.settings });
        if (saved) finish(saved);
      });
    });
    dialog.addEventListener('cancel', event => { event.preventDefault(); if (!pending) finish(null); });
    dialog.addEventListener('close', () => finish(null));
    dialog.append(form); document.body.append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.open = true;
    name.input.focus?.(); name.input.select?.();
  });
}
// `outer` is either an IDE shell (src/shared/ide-shell.mjs) or a plain host element.
// The plain-host path keeps the headless save-boundary tests working without the IDE chrome.
export function renderTeacherWorkspace(outer, monaco, javaLsp = null, csharpLsp = null) {
  const ide = typeof outer?.view === 'function' ? outer : null;
  ideRef = ide;
  shellStatus = ide ? (message, tone = '') => ide.setStatus('save', message, { side: 'right', tone }) : null;
  cloudEventUnsub?.();
  publishEventUnsub?.();
  publishEventUnsub = getPublishClient().subscribe(event => {
    if (!state || !cloudMeta?.workspaceId) return;
    if (event?.cloudWorkspaceId && event.cloudWorkspaceId !== cloudMeta.workspaceId) return;
    void refreshPublishStatus();
  });
  sessionWatchUnsub?.();
  sessionWatchUnsub = watchCloudSession({
    role: 'teacher',
    isWorking: () => Boolean(state && cloudMeta),
    onSwitched: () => {
      // The open online lecture belongs to the account that just left. Save it on this PC and close it.
      if (!state || !cloudMeta) return;
      void closeWorkspace({ force: true }).then(closed => {
        if (closed) toast('다른 계정으로 로그인해 열려 있던 온라인 강의를 닫았습니다. 작업 내용은 이 PC에 저장되어 있습니다.', 'warn');
      }).catch(showError);
    }
  });
  cloudEventUnsub = getCloudClient().subscribe(event => {
    if (event?.type === 'cloud') {
      const nextConn = event.payload?.status?.connectivity;
      const prevConn = connectivity;
      if (nextConn) connectivity = nextConn;
      if (nextConn === 'offline' && state && cloudMeta && syncState !== 'conflict') syncState = 'offline';
      const account = event.payload?.account;
      let resumeAfterSignIn = false;
      if (account && !account.signedIn && account.reason?.code) {
        // Ended on another device, password changed or expired: keep editing and saving on this PC.
        authExpired = true;
        if (state) void flushWorkspace('autosave').catch(() => {});
      } else if (account?.signedIn) {
        // A conflict or a removed lecture still needs the teacher's choice: no automatic upload then.
        resumeAfterSignIn = authExpired && Boolean(state && cloudMeta) && !conflictInfo && !['conflict', 'removed'].includes(syncState);
        authExpired = false;
        if (syncState === 'auth_expired') syncState = 'pending';
      }
      if (resumeAfterSignIn) {
        // Signed in again (same account; another account closes the lecture in watchCloudSession below).
        queueMicrotask(() => { if (state && cloudMeta && !authExpired) void syncWorkspaceNow(); });
        updateSyncStatusBar();
      } else if (prevConn === 'offline' && connectivity === 'online' && state && cloudMeta && (pendingSyncCount > 0 || syncState === 'offline')) {
        void syncWorkspaceNow();
      } else {
        updateSyncStatusBar();
      }
    } else if (event?.type === 'workspace') {
      const p = event.payload || {};
      if(p.reviewAccessInvalidated?.reviewAccessId){
        const id=p.reviewAccessInvalidated.reviewAccessId;
        invalidatedReviewAccess.add(id);
        if(activeReviewAccess?.id===id){
          clearTimeout(timer);timer=null;
          generation++;historyToken++;readinessEpoch++;
          state=null;activeReviewAccess=null;cloudMeta=null;publishMeta=null;conflictInfo=null;
          activeProblem=null;authoringProblem=null;pendingSyncCount=0;syncError='';syncState='saved';startScreenView=defaultStartView();
          disposeWorkspaceEditor();
          status('공동 관리 접근이 종료되었습니다. 마지막 저장본은 로컬에 남아 있습니다.','warn');
          workspaceStateListener?.(false);
          rerenderWorkspace();
          toast('권한 또는 연결이 변경되어 강의를 닫았습니다. 저장되지 않은 변경 사항은 반영되지 않을 수 있습니다.','warn');
        }
        return;
      }
      const eventWorkspaceId = p.cloudWorkspaceId ?? p.workspaceId;
      if (!state || (eventWorkspaceId && eventWorkspaceId !== cloudMeta?.workspaceId)) return;
      const nextSyncState = p.type === 'conflict_detected' ? 'conflict' : p.syncState;
      if (nextSyncState && syncState !== 'removed') syncState = nextSyncState;
      if (typeof p.pendingCount === 'number') pendingSyncCount = p.pendingCount;
      if (nextSyncState === 'conflict') conflictInfo = p.conflict || { workspaceId: cloudMeta?.workspaceId };
      if (p.lastError !== undefined) syncError = p.lastError || '';
      if (p.type === 'sync_error' && eventWorkspaceId && p.code !== 'sync_cancelled') {
        if (SYNC_RETRY_CODES.includes(p.code)) syncState = 'pending'; else applySyncError(p);
      }
      updateSyncStatusBar();
      if (p.type === 'synced' || p.type === 'queue_updated') void refreshSyncState();
    }
  });
  const page = el('main', ide ? 'ide-toolbar-wrap' : 'results-page');
  if (!ide) page.classList.add('workspace-page');
  (ide ? ide.editorArea : outer).append(page);
  let painted = false;
  const lessonRows = new Map(), problemRows = new Map(), testRows = new Map(), lessonVisibility = new Map();
  let lastVisibleProblem = null;
  let publicationNotice = null, paintPublicationNotice = () => {};
  const projectFolderState = new Map();
  let projectClipboard = null;
  // Scroll offsets belong to a problem and a logical panel, never to a transient DOM node.
  const authoringScroll = new Map();
  let scrollWorkspaceId = null;
  let captureAuthoringScroll = () => {}, restoreAuthoringScroll = () => {};
  rerenderWorkspace = () => { if (page.isConnected) render(); };
  revealWorkspaceItem = (kind, id, testId) => {
    if (!page.isConnected) return false;
    const unmarked = clearAiMark(kind, id);
    if (kind === 'problem') {
      const owner = state?.workspace.lessons.find(lesson => lesson.problems.some(problem => problem.id === id));
      if (!owner) return false;
      setLessonExpanded(state.workspace, owner.id, true);
      activeProblem = id; authoringProblem = null;
      authoringSection = testId ? 'tests' : 'details';
      render();
    }
    if (kind === 'lesson') lessonVisibility.get(id)?.(true);
    const test = testId && testRows.get(testId);
    if (test) test.open = true;
    const row = test?.firstChild || (kind === 'problem' ? problemRows : lessonRows).get(id);
    if (!row) return false;
    if (unmarked) unmarkAiRow((kind === 'problem' ? problemRows : lessonRows).get(id));
    ide?.showView?.('explorer');
    row.scrollIntoView?.({ block: 'nearest' });
    row.focus?.({ preventScroll: true });
    return true;
  };
  function render() {
    const workspaceId = state?.workspace.id ?? null;
    if (scrollWorkspaceId === workspaceId) captureAuthoringScroll();
    else { authoringScroll.clear(); scrollWorkspaceId = workspaceId; }
    captureAuthoringScroll = restoreAuthoringScroll = () => {};
    workspaceStateListener?.(!!state);
    refreshHistory = () => {};
    refreshReadiness = pendingReadiness = () => {};
    if (painted) ide?.element.classList.add('ide-instant');
    painted = true;
    lessonRows.clear(); problemRows.clear(); testRows.clear(); lessonVisibility.clear();
    disposeWorkspaceEditor();
    disposeCloudManager(); disposeCloudManager = () => {};
    clear(page);
    // The editor area also holds the welcome screen and the Monaco workbench, so clear
    // everything except this view's toolbar before drawing the next state.
    if (ide) {
      ide.setWorkAreaVisible?.(!!state);
      clear(ide.editorArea);
      ide.editorArea.append(page);
      ide.element.dataset.authoringSection = 'details';
      ide.element.dataset.authoringQuiz = '';
      ide.tabStrip.hidden = ide.breadcrumb.hidden = true;
    }
    const runners = {};
    let showSection = () => {};
    const recoverLocal = () => withWorkspaceSwitch(async () => {
      const listing = await api.invoke('workspace:recovery-list');
      const id = await chooseLocalBackup(listing);
      if (!id) return;
      const result = await api.invoke('workspace:recovery-restore', { token: listing.token, id });
      if (result?.workspace) { setOpenedWorkspace(result.workspace); render(); toast('백업을 새 워크스페이스로 복원했습니다.', 'success'); }
      else if (result?.path) toast('복원 파일을 만들었습니다. 파일 메뉴에서 다시 열 수 있습니다: ' + result.path);
    });
    const recoverLocked = () => withWorkspaceSwitch(async () => {
      const result = await api.invoke('workspace:recover-locked');
      if (result?.workspace) {
        setOpenedWorkspace(result.workspace); render();
        toast('복구 사본을 열었습니다. 이후에는 이 사본만 사용하세요.', 'success');
      } else if (result?.path) toast('복구 사본을 만들었습니다: ' + result.path);
    });
    const manageScratch = async () => {
      const listing = await api.invoke('workspace:scratch-list');
      const current = listing.entries.filter(item => !item.legacy).length;
      const legacy = listing.entries.filter(item => item.legacy).length;
      const detail = '앱 전용 임시 폴더: ' + listing.root + '\n확인된 임시 폴더: ' + current + '개 (이전 버전 위치 ' + legacy + '개)' +
        (listing.omitted || listing.skipped ? '\n일부 목록이 생략되었거나 확인할 수 없습니다.' : '') +
        '\n\n임시 폴더에는 암호화되지 않은 수업·학생·성적 사본이 남을 수 있습니다. 다른 ClassTime 창에서 작업 중인 파일일 수도 있습니다. 원본 및 정상 백업을 확인하고 모든 교사 프로그램을 닫기 전에는 삭제하지 마세요. 프로그램은 이 목록의 파일을 자동 삭제하지 않습니다. 외부 저장장치의 임시 파일은 이 목록에 포함되지 않습니다.';
      if (!await confirmAction('백업 임시 파일 보관 위치', '임시 폴더 열기', { detail, warning: true })) return;
      await api.invoke('workspace:scratch-open', { legacy: false });
      if (legacy && await confirmAction('이전 버전의 임시 파일 위치도 열까요?', '이전 위치 열기', { detail: listing.legacyRoot })) await api.invoke('workspace:scratch-open', { legacy: true });
    };
    const inspectEncrypted = async () => {
      const password = await requestBackupPassword(true, true);
      if (password === null) return;
      const result = await api.invoke('workspace:inspect-encrypted', { password });
      if (result) await showTransferDialog(result, true);
    };
    const restoreEncrypted = () => withWorkspaceSwitch(async () => {
      const password = await requestBackupPassword(true);
      if (password === null) return;
      const result = await api.invoke('workspace:restore-encrypted', { password });
      if (result?.workspace) {
        setOpenedWorkspace(result.workspace); render();
        toast('암호화 백업을 복원했습니다. ' + describeRecoveryStatus(result.recovery), 'success');
      } else if (result?.path) toast('복원 파일을 만들었습니다. 파일 메뉴에서 다시 열 수 있습니다: ' + result.path);
    });
    const restoreIncremental = () => withWorkspaceSwitch(async () => {
      if (!await confirmAction('증분 백업을 새 파일로 복원할까요?', '백업 폴더 선택', {
        detail: '이 백업은 평문이며 기존 복구 키는 원래 PC의 보호 저장소에 묶여 있을 수 있습니다. 다른 PC로 키를 옮기려면 암호화 백업을 사용하세요.'
      })) return;
      const listing = await api.invoke('workspace:incremental-list');
      if (!listing) return;
      const snapshot = await chooseIncrementalSnapshot(listing);
      if (!snapshot) return;
      const loaded = await api.invoke('workspace:restore-incremental', { token: listing.token, snapshot });
      if (loaded) { setOpenedWorkspace(loaded); render(); toast('선택한 증분 백업을 복원했습니다.', 'success'); }
    });
    const baseMenus = () => ([
      { label: '파일', items: [
        { label: '새 워크스페이스', icon: 'plus', run: () => controls.children[0].dispatchEvent(new Event('click')) },
        { label: '워크스페이스 열기', icon: 'folderOpen', run: () => controls.children[1].dispatchEvent(new Event('click')) },
        { label: '온라인 강의…', icon: 'cloud', run: () => { startScreenView = 'cloud'; render(); } },
        { label: 'PC 파일을 온라인 강의로 올리기…', icon: 'import', run: () => openCloudImportDialog({ client: getCloudClient(), onImported: () => { startScreenView = 'cloud'; render(); } }) },
        { label: '온라인 강의 휴지통…', icon: 'trash', run: () => { startScreenView = 'trash'; render(); } },
        { separator: true },
        { label: '백업 및 복구', icon: 'history', items: [
          { label: '자동 백업 및 복구…', icon: 'history', run: recoverLocal },
          { label: '암호화 백업 복원', icon: 'import', run: restoreEncrypted }
        ] },
        { label: '고급 관리', icon: 'settings', items: [
          { label: '편집 잠금 파일 복구…', icon: 'lock', run: recoverLocked },
          { label: '백업 임시 파일 관리…', icon: 'folder', run: manageScratch },
          { label: '암호화 백업 검사…', icon: 'checkCircle', run: inspectEncrypted },
          { label: '증분 백업 복원', icon: 'import', run: restoreIncremental }
        ] }
      ] },
      { label: '보기', items: [
        { label: '명령 팔레트', shortcutKey: 'palette', shortcut: 'Ctrl+Shift+P', run: () => ide.openPalette() },
        { label: '실행 환경 관리', run: () => openAppSettings({ role: 'teacher', focus: 'runtime' }) }
      ] }
    ]);
    const navigation = ide ? ide.clearView('explorer') : el('aside', 'workspace-navigation');
    const projectView = ide?.clearView('project');
    if (projectView) projectView.append(el('p', 'small-muted', '수업에서 코드 문제를 선택하세요.'));
    const canvas = el('section', 'workspace-authoring');
    const controls = el('div', ide ? 'ide-toolbar' : 'row-buttons');
    const historyHost = el('section', 'save-history-host');
    // Less frequent file commands stay in the menu bar when the IDE is present.
    if (!ide) page.append(el('h2', '', '워크스페이스'), controls);
    else ide.sidebarHeading(state ? '수업과 문제' : '워크스페이스');
    // A visible way back to the start screen while authoring (the file menu has the same command).
    if (ide?.sidebarTools) {
      clear(ide.sidebarTools);
      if (state) {
        const home = action('메인 화면', () => void closeWorkspace().catch(showError), 'button subtle compact teacher-close-workspace', 'back');
        home.title = '워크스페이스를 닫고 메인 화면으로 돌아갑니다';
        ide.sidebarTools.append(home);
      }
    }
    for (const [channel, label] of [['workspace:create', '새 워크스페이스'], ['workspace:open', '워크스페이스 열기']]) {
      controls.append(action(label, () => withWorkspaceSwitch(async () => {
        const loaded = channel === 'workspace:create' ? await createWorkspaceDialog(state?.workspace.settings, { defaultStorage: preferOnline ? 'cloud' : 'local' }) : await api.invoke(channel);
        if (loaded) { setOpenedWorkspace(loaded); render(); }
      }), 'button primary', channel === 'workspace:create' ? 'plus' : 'folderOpen'));
    }
    controls.append(action('자동 백업 및 복구', recoverLocal, 'button subtle'), action('암호화 백업 복원', restoreEncrypted, 'button subtle'));
    controls.append(action('실행 환경 관리 (Java·Python·.NET)', () => openAppSettings({ role: 'teacher', focus: 'runtime' }), 'button subtle'));
    statusNode = el('p', 'small-muted', saveStatus); statusNode.setAttribute('role', 'status');
    statusNode.setAttribute('data-tone', saveTone);
    if (!ide) page.append(statusNode); else shellStatus(saveStatus, saveTone);
    if (!state) {
      const recent = el('section', ide ? 'start-recent' : 'result-cards workspace-recent');
      recent.append(el(ide ? 'h2' : 'h3', '', '최근 워크스페이스'));
      if (ide) {
        const welcome = el('main', 'results-page start-page teacher-start-page');
        // Tabs under the title split the online menus (account lectures, publishing, trash) from the
        // offline ones (.classworkspace files on this PC). A signed-in teacher starts online (preferOnline).
        const onlineView = startScreenView === 'cloud' || startScreenView === 'trash';
        const heading = el('header', 'start-heading teacher-start-hero');
        const heroCopy = el('div', 'teacher-start-hero-copy');
        heroCopy.append(el('span', 'teacher-start-eyebrow', '교사용 · 수업 제작과 채점'), el('h1', '', onlineView ? '온라인 강의' : '내 워크스페이스'),
          el('p', 'teacher-start-lead', onlineView
            ? '계정에 저장된 강의를 만들고 학생에게 게시합니다. 고친 내용은 자동으로 온라인에 저장됩니다.'
            : '이 PC의 .classworkspace 파일에서 수업과 문제, 채점 테스트를 만들고 관리합니다.'));
        heading.append(svgIcon('folderOpen', 'start-heading-icon'), heroCopy);
        const modeTabs = renderStartModeTabs({ value: onlineView ? 'online' : 'offline', label: '시작 방법',
          onChange: next => { startScreenView = next === 'online' ? 'cloud' : 'home'; render(); } });
        if (onlineView) {
          const shell = el('section', 'start-card teacher-start-shell view-enter');
          const managerHost = el('div', 'teacher-start-online');
          shell.append(heading, modeTabs, managerHost);
          // Wait for the main-process capability, never enable review from a
          // renderer query, localStorage or a failed capability request.
          let managerDisposed=false, manager=null;
          disposeCloudManager=()=>{managerDisposed=true;manager?.dispose();};
          managerHost.append(loadingState('온라인 강의를 불러오는 중…'));
          void (async()=>{
            const info=await api.invoke('app:info');
            if(managerDisposed)return;
            manager=renderCloudWorkspaceManager(managerHost,{
            client: getCloudClient(),
            showTitle: false,
            collaborationReview: info?.role==='teacher' && info?.packaged===false && info?.collaborationReview===true
              ? {enabled:true,invoke:(channel,payload)=>api.invoke(channel,payload)} : null,
            initialTab: startScreenView === 'trash' ? 'trash' : 'active',
            // No back button: the offline view is the other tab above.
            onOpenWorkspace: loaded => withWorkspaceSwitch(async () => {
              // A cancelled password or edit lock question answers without a workspace.
              if (loaded?.workspace) { setOpenedWorkspace(loaded); render(); }
            }),
            onCreateNew: () => withWorkspaceSwitch(async () => {
              const loaded = await createWorkspaceDialog(state?.workspace.settings, { defaultStorage: 'cloud' });
              if (loaded) { setOpenedWorkspace(loaded); render(); }
            }),
            onOpenAccount: () => openLoginScreen({ role: 'teacher' }),
            onImportLocal: () => openCloudImportDialog({
              client: getCloudClient(),
              onImported: () => { startScreenView = 'cloud'; render(); }
            })
            });
          })().catch(()=>{
            if(managerDisposed)return;
            clear(managerHost);
            managerHost.append(emptyState('온라인 강의 목록을 열지 못했습니다.','',action('다시 시도',render,'button','refresh')));
          });
          welcome.append(shell);
          ide.editorArea.append(welcome);
          ide.setMenus(baseMenus());
          ide.setStatus('workspace', '열린 워크스페이스 없음');
          ide.setStatus('counts', '');
          updateSyncStatusBar();
          return;
        }
        const card = el('section', 'start-card learning-home teacher-start-shell view-enter');
        const columns = el('div', 'start-columns');
        const start = el('section', 'start-actions');
        const primaryActions = el('div', 'teacher-start-primary');
        // Each tile is one large button; the description sits beside it and the button's
        // hit area stretches over the whole tile, so the button label stays exact.
        const tile = (label, detail, run, className, icon) => {
          const node = el('div', `teacher-start-tile${className.includes('primary') ? ' is-primary' : ''}`);
          node.append(action(label, run, className, icon), el('p', 'teacher-start-tile-detail', detail));
          return node;
        };
        primaryActions.append(
          // Online lectures, cloud import and the cloud trash are in the online tab.
          tile('새 워크스페이스', '이 PC에 새 수업 워크스페이스 파일을 만듭니다.', () => withWorkspaceSwitch(async () => {
            const loaded = await createWorkspaceDialog(state?.workspace.settings, { defaultStorage: 'local' });
            if (loaded) { setOpenedWorkspace(loaded); render(); }
          }), 'button primary', 'plus'),
          tile('워크스페이스 열기', '컴퓨터에 저장된 .classworkspace 파일을 엽니다.', () => controls.children[1].dispatchEvent(new Event('click')), 'button', 'folderOpen'));
        const recovery = el('details', 'teacher-start-recovery');
        const recoveryActions = el('div', 'teacher-start-recovery-actions');
        recoveryActions.append(
          action('자동 백업 및 복구', recoverLocal, 'button subtle', 'history'),
          action('편집 잠금 파일 복구', recoverLocked, 'button subtle', 'lock'),
          action('암호화 백업 복원', restoreEncrypted, 'button subtle', 'import'),
          action('암호화 백업 검사', inspectEncrypted, 'button subtle', 'checkCircle'));
        recovery.append(el('summary', '', '백업 및 복구'), recoveryActions);
        const management = el('section', 'teacher-start-management');
        const quickLinks = el('div', 'row-buttons teacher-start-quick-links');
        quickLinks.append(
          action('실행 환경 관리', () => openAppSettings({ role: 'teacher', focus: 'runtime' }), 'button subtle', 'settings'));
        management.append(el('h3', '', '관리 도구'), recovery, quickLinks);
        start.append(el('h2', '', '워크스페이스 시작'),
          primaryActions,
          el('p', 'small-muted teacher-start-drop-hint', '.classworkspace 또는 .classresult 파일을 이 창에 끌어다 놓을 수도 있습니다.'),
          management);
        // Opening work comes first; the four-step overview is reference material below it.
        columns.append(start, recent); card.append(heading, modeTabs, columns, renderWorkflowSteps('teacher', { onHelp: () => openUsageGuide('teacher') })); welcome.append(card); ide.editorArea.append(welcome);
        ide.setMenus(baseMenus());
        ide.setStatus('workspace', '열린 워크스페이스 없음');
        ide.setStatus('counts', '');
        updateSyncStatusBar();
      } else page.append(recent);
      api.invoke('workspace:recent').then(all => {
        // The offline start tab lists files on this PC; cloud workspaces are in the online tab.
        const records = ide ? all.filter(record => !(record.source === 'cloud' || record.cloudWorkspaceId)) : all;
        if (!records.length) {
          const empty = el('div', 'empty-message start-empty');
          empty.append(el('strong', '', '아직 연 워크스페이스가 없습니다'),
            el('p', 'small-muted', '[새 워크스페이스]로 첫 수업을 만들어 보세요. 한 번 연 워크스페이스는 여기에서 바로 다시 열 수 있습니다.'));
          recent.append(empty);
        }
        for (const record of records) {
          const isCloudRecord = record.source === 'cloud' || Boolean(record.cloudWorkspaceId);
          const open = action(record.title || record.path, () => withWorkspaceSwitch(async () => {
            const loaded = isCloudRecord
              ? await getCloudClient().openWorkspace({ workspaceId: record.cloudWorkspaceId || record.id })
              : await api.invoke('workspace:open-recent', { id: record.id });
            if (loaded?.ok === false) { toast(loaded.error?.message || '워크스페이스를 열지 못했습니다.', 'error'); return; }
            if (loaded?.workspace) { setOpenedWorkspace(loaded); render(); }
          }), 'button subtle full', isCloudRecord ? 'cloud' : 'history');
          open.title = isCloudRecord ? `온라인 강의 · ${record.title || ''}` : record.path;
          if (ide) {
            const row = el('div', 'start-recent-row teacher-recent-row');
            const meta = el('span', 'small-muted start-recent-meta', isCloudRecord ? '온라인 강의' : record.path);
            meta.title = record.path || record.title || '';
            row.append(open, meta);
            const languages = languageBar(record.languages);
            if (languages) row.append(languages);
            recent.append(row);
            bindContextMenu(row, () => [
              buttonMenuAction(open, '워크스페이스 열기'),
              ...(record.path ? [copyMenuAction('파일 경로 복사', record.path)] : [])
            ]);
          } else recent.append(open);
        }
      }).catch(showError);
      if (!ide) page.append(navigation, canvas);
      return;
    }
    const w = state.workspace;
    if (monaco && !w.lessons.some(l => l.problems.some(p => p.id === activeProblem))) { activeProblem = w.lessons.flatMap(l => l.problems)[0]?.id || null; authoringProblem = null; authoringSection = 'details'; authoringCategory = 'basic'; }
    const saveNow = async () => {
      const saved = await flushWorkspace('manual');
      if (saved?.warning) toast(saved.warning, 'warning');
      else if (saved) toast('워크스페이스를 저장했습니다.', 'success');
    };
    const backup = async () => {
      if (!await confirmAction('일반 백업을 저장할까요?', '저장 폴더 선택', { detail: '일반 백업은 암호화되지 않으며 학생 정보와 성적을 포함합니다. 개인 폴더에 보관하고 다른 사람과 공유하지 마세요. 다른 PC로 복구 키까지 옮길 때는 암호화 백업을 사용하세요.' })) return;
      await flushWorkspace();
      const destination = await api.invoke('workspace:backup');
      if (destination) toast(`백업 완료: ${destination}`, 'success');
    };
    const backupEncrypted = async () => {
      await flushWorkspace();
      const password = await requestBackupPassword();
      if (password === null) return;
      const destination = await api.invoke('workspace:backup-encrypted', { password });
      if (destination) toast(`암호화 백업 완료: ${destination}`, 'success');
    };
    const prepareTransfer = async () => {
      await flushWorkspace();
      const status = await api.invoke('workspace:transfer-status');
      if (await showTransferDialog(status) === 'backup') await backupEncrypted();
    };
    const backupIncremental = async () => {
      if (!await confirmAction('증분 백업을 만들까요?', '백업 폴더 선택', {
        detail: '같은 폴더를 선택하면 변경된 블록만 추가합니다. 암호화되지 않은 백업이며 수업·학생·성적 데이터가 포함됩니다. 개인 저장소에만 보관하세요. PC 이전에는 암호화 백업을 사용하세요.', warning: true
      })) return;
      await flushWorkspace();
      const result = await api.invoke('workspace:backup-incremental');
      if (result) toast(`증분 백업 완료 · 재사용 ${result.reusedBlocks}/${result.blocks} 블록 · 추가 ${Math.ceil(result.newBytes / 1024)}KiB`, 'success');
    };
    const changePassword = async (remove = false) => {
      await flushWorkspace();
      const workspaceId = state.workspace.id;
      const { enabled } = await api.invoke('workspace:password-status');
      if (remove && !enabled) { toast('현재 교사 비밀번호 보호가 설정되어 있지 않습니다.'); return; }
      const field = (key, label, autocomplete) => ({ key, label, autocomplete, type: 'password', maxLength: 128 });
      const groups = [];
      if (enabled) groups.push([field('currentPassword', '현재 교사 비밀번호', 'current-password')]);
      if (!remove) groups.push([field('nextPassword', '새 교사 비밀번호 (12~128자)', 'new-password')], [field('confirm', '비밀번호 확인', 'new-password')]);
      const result = await formDialog({
        title: remove ? '교사 비밀번호 보호 해제' : '교사 비밀번호 설정·변경',
        lead: '호환 ClassTime Editor에서 다시 열 때 비밀번호를 요구합니다. 원본 DB·일반 백업은 암호화되지 않으므로 Windows 계정과 저장 폴더도 보호하세요.',
        notes: ['기존 백업은 이전 보호 설정을 유지합니다. 비밀번호를 잊으면 앱에서 열 수 없습니다.'],
        groups, submitLabel: remove ? '보호 해제' : '비밀번호 저장',
        validate: values => remove ? null : values.nextPassword.length < 12 ? { field: 'nextPassword', message: '12자 이상으로 설정하세요.' } : values.confirm !== values.nextPassword ? { field: 'confirm', message: '비밀번호가 일치하지 않습니다.' } : null,
        submit: ({ currentPassword, nextPassword }) => api.invoke('workspace:password-change', { workspaceId, currentPassword, nextPassword, remove })
      });
      if (result) toast(result.enabled ? '교사 비밀번호 보호를 설정했습니다.' : '교사 비밀번호 보호를 해제했습니다.', 'success');
    };
    const cloneCurrent = () => withWorkspaceSwitch(async () => {
      if (!state) return;
      if (!await confirmAction('현재 수업을 새 워크스페이스로 복제할까요?', '복제 파일 저장 위치 선택', {
        detail: '수업·문제·정답·테스트·라이브러리를 복제합니다. 학생 명단·제출·성적·배포 이력·복구 키와 이전 저장 이력은 제외합니다. 문제 설명과 교사 메모 등 직접 입력한 내용에 개인정보가 없는지 확인하세요.'
      })) return;
      const cloned = await api.invoke('workspace:clone', { workspaceId: state.workspace.id, revision: state.revision });
      if (cloned) { setOpenedWorkspace(cloned); render(); toast('새 워크스페이스로 복제했습니다.', 'success'); }
    });
    const importLegacy = async () => {
      await flushWorkspace();
      const imported = await api.invoke('workspace:import-legacy');
      if (imported) { state = imported; activeProblem = null; generation++; savedReadinessEpoch = ++readinessEpoch; render(); }
    };
    const publication = el('section', 'test-card publication-issues');
    const readyBadges = new Map();
    const readinessSummary = el('p', 'phase3-readiness', '배포 준비 상태 확인 중…');
    readinessSummary.setAttribute('role', 'status');
    // Explorer header: the open workspace at a glance (name, size, how much is ready to publish).
    const problemTotal = w.lessons.reduce((sum, lesson) => sum + lesson.problems.length, 0);
    const explorerSummary = el('section', 'teacher-explorer-summary');
    let readinessChip = null;
    const explorerProgress = el('progress', 'teacher-explorer-progress');
    const explorerProgressLabel = el('span', 'teacher-explorer-progress-label', '확인 중');
    const explorerTitle = el('strong', 'teacher-explorer-title', w.title || '이름 없는 워크스페이스');
    explorerTitle.title = w.title || '';
    const explorerMeta = el('div', 'teacher-explorer-meta');
    explorerMeta.append(el('span', '', `수업 ${w.lessons.length} · 문제 ${problemTotal}`), explorerProgressLabel);
    explorerSummary.append(explorerTitle, explorerMeta, explorerProgress);
    let readinessRequest = 0;
    const openIssue = issue => {
      if (!issue.problemId) { ide?.showView?.('explorer'); lessonVisibility.get(issue.lessonId)?.(true); (lessonActions.get(issue.lessonId) || addLesson)?.focus?.(); return; }
      const problem = w.lessons.flatMap(lesson => lesson.problems).find(item => item.id === issue.problemId);
      if (!problem) return;
      setLessonExpanded(w, w.lessons.find(lesson => lesson.problems.includes(problem)).id, true);
      activeProblem = problem.id; authoringProblem = problem.id;
      authoringSection = problemAuthoringSections(problem).some(([id]) => id === issue.section) ? issue.section : 'details';
      authoringCategory = issue.section === 'details' && !isQuiz(problem) ? 'basic' : 'grading'; authoringDockMode = null; render();
    };
    const paintReadiness = (issues, message) => {
      const known = Array.isArray(issues);
      const blocked = new Set((issues || []).map(issue => issue.problemId).filter(Boolean));
      let count = 0, ready = 0;
      for (const lesson of w.lessons) {
        for (const problem of lesson.problems) {
          count++; const ok = known && !blocked.has(problem.id); if (ok) ready++;
          const node = readyBadges.get(problem.id);
          if (node) {
            node.hidden = !known || ok;
            const reasons = (issues || []).filter(issue => issue.problemId === problem.id).map(issue => `· ${issue.message}`);
            node.title = reasons.length ? ['배포 전에 고쳐야 할 항목', ...reasons].join('\n') : '배포 전 필수 항목을 확인하세요.';
          }
        }
      }
      readinessSummary.textContent = known ? `배포 준비 ${ready}/${count}개 · 수정 항목 ${issues.length}개` : message || '배포 준비 상태 확인 중…';
      const tone = !known ? 'pending' : issues.length ? 'warn' : 'ok';
      readinessSummary.setAttribute('data-tone', tone);
      readinessChip?.setAttribute('data-tone', tone);
      explorerSummary.setAttribute('data-tone', tone);
      explorerProgress.max = Math.max(1, count); explorerProgress.value = known ? ready : 0;
      explorerProgressLabel.textContent = known ? `${ready}/${count} 준비됨` : '확인 중';
      explorerProgress.setAttribute('aria-label', known ? `문제 ${count}개 중 ${ready}개 배포 준비됨` : '배포 준비 상태 확인 중');
    };
    const updateReadiness = async () => {
      const request = ++readinessRequest, epoch = readinessEpoch, revision = state.revision, session = generation;
      const current = () => refreshReadiness === updateReadiness && request === readinessRequest && epoch === readinessEpoch && session === generation && state?.workspace === w && state.revision === revision;
      try {
        const result = await api.invoke('workspace:publish-check');
        if (!current()) return;
        if (!Array.isArray(result?.issues) || result.revision !== revision) { paintReadiness(null, '배포 준비 상태를 확인하지 못했습니다. 저장 후 다시 확인하세요.'); return; }
        paintReadiness(result.issues);
      } catch { if (current()) paintReadiness(null, '배포 준비 상태를 확인하지 못했습니다. 저장 후 다시 확인하세요.'); }
    };
    refreshReadiness = updateReadiness;
    pendingReadiness = () => {
      readinessRequest++;
      // An edit answers a failed publish: do not keep the old failure on screen next to the corrected problem.
      if (publicationNotice?.tone === 'error') { publicationNotice = null; clear(publication); publication.hidden = true; }
      paintReadiness(null, '변경 사항 저장 후 배포 준비 상태를 확인합니다.');
    };
    publication.hidden = true;
    paintPublicationNotice = () => {
      if (!publicationNotice || publicationNotice.session !== generation || state?.workspace !== w) return;
      const { title, detail, tone, warnings } = publicationNotice;
      clear(publication); publication.hidden = false;
      publication.append(el('h3', '', title), el('p', tone === 'error' ? 'warning-note' : 'small-muted', detail));
      for (const warning of warnings || []) publication.append(el('p', 'warning-note', warning));
      publication.setAttribute('role', tone === 'error' ? 'alert' : 'status');
    };
    paintPublicationNotice();
    let addLesson;
    const lessonActions = new Map();
    const renderSession = generation;
    const showPublicationStatus = (title, detail, tone = '', warnings = []) => {
      if (state?.workspace !== w || generation !== renderSession) return;
      publicationNotice = { session: renderSession, title, detail, tone, warnings };
      paintPublicationNotice();
    };
    const publish = async () => {
      // A publish still running used to make this button do nothing. Say so, and let the teacher stop it.
      if (publicationInFlight) {
        if (await confirmAction('학생용 수업 파일을 만드는 중입니다. 진행 중인 배포 검증을 중단할까요?', '배포 중단')) await api.invoke('workspace:stop');
        return;
      }
      if (state?.workspace !== w || generation !== renderSession) return;
      publicationInFlight = true;
      showPublicationStatus('배포 준비 확인 중', '현재 변경 사항을 저장하고 배포 필수 항목을 확인합니다.');
      const session = generation, epoch = readinessEpoch;
      const current = () => session === generation && epoch === readinessEpoch && state?.workspace === w;
      const changedDuringReview = () => { showPublicationStatus('배포 재검토 필요', '수업이 변경되었습니다. 배포 준비 상태를 다시 확인하세요.'); toast('수업이 변경되었습니다. 배포 준비 상태를 다시 확인하세요.', 'warning'); };
      try {
        await flushWorkspace();
        if (!current()) { changedDuringReview(); return; }
        const { revision, issues, lessonCount, problemCount, referenceCheck } = await api.invoke('workspace:publish-check');
        if (!current() || state.revision !== revision) { changedDuringReview(); return; }
        publicationNotice = null;
        clear(publication);
        publication.hidden = !issues.length;
        if (issues.length) {
          publication.append(el('h3', '', '수업 파일을 만들기 전에 수정할 항목'));
          for (const issue of issues) publication.append(action(issue.message, () => openIssue(issue), 'button subtle full'));
          publication.scrollIntoView?.({ block: 'nearest' });
          return;
        }
        if (!await reviewPublication(w, { revision, lessonCount, problemCount, referenceCheck })) { showPublicationStatus('배포 검토 취소', '수업 파일을 만들지 않았습니다. 편집을 이어가거나 다시 배포할 수 있습니다.'); return; }
        if (!current() || state.revision !== revision) { changedDuringReview(); return; }
        // Publish only the reviewed revision. A new edit requires a new review.
        if (referenceCheck?.automatic) toast('완성 코드를 반복 채점하여 배포 기준을 확인합니다.', 'info');
        showPublicationStatus('수업 파일 생성 중', '저장 위치 선택과 배포 검증을 진행합니다.');
        // Saving re-runs every reference solution twice; show which one is running so a long check
        // does not look like nothing happened.
        const progress = publishProgressDialog();
        const stopProgress = api.onPublishProgress?.(update => {
          progress.update(update);
          const { done, total, label } = update || {};
          if (total && label) showPublicationStatus(`완성 코드 검증 중 · ${done}/${total}`,
            `${label} 확인 중입니다. 문제 수가 많으면 몇 분 걸릴 수 있습니다. 끝나면 파일이 저장됩니다.`);
        }) || (() => {});
        let published;
        try { published = await api.invoke('workspace:publish', { revision }); }
        finally { stopProgress(); progress.close(); }
        if (!published) { showPublicationStatus('배포 취소', '수업 파일을 만들지 않았습니다. 다시 배포할 수 있습니다.'); return; }
        showPublicationStatus('배포 완료', `저장본 v${revision}의 학생용 수업 파일을 만들었습니다.`);
        if (published?.warning) toast(published.warning, 'warning');
        if (published?.environmentWarnings?.length) {
          const warnings = published.environmentWarnings;
          showPublicationStatus('배포 완료 · 공식 채점 환경 기록 확인 필요',
            '평가 문제의 실행 환경 지문을 기록하지 못한 경우 배포 당시 기준으로 공식 채점할 수 없습니다. 교사 PC의 실행 환경을 확인하세요.', 'warning',
            warnings.map(warning => {
              const title = w.lessons.flatMap(lesson => lesson.problems).find(problem => problem.id === warning.problemId)?.title || warning.problemId;
              return `${title} · ${warning.reason}`;
            }));
          toast(`실행 환경 지문 기록 실패 ${warnings.length}개 · 배포 후 확인 필요`, 'warn');
        }
      } catch (error) {
        showPublicationStatus('배포 실패 · 다시 시도 가능', error?.message || String(error), 'error');
        showError(error);
      } finally { publicationInFlight = false; }
    };
    const previewCurrent = async (problemId = activeProblem) => {
      if (!problemId || previewInFlight || state?.workspace !== w) return;
      const session = generation, epoch = readinessEpoch;
      previewInFlight = true;
      try {
        await flushWorkspace();
        if (session !== generation || state?.workspace !== w || !w.lessons.some(lesson => lesson.problems.some(problem => problem.id === problemId))) return;
        if (epoch !== readinessEpoch) { toast('미리보기 준비 중 편집 내용이 변경되었습니다. 다시 미리보기 하세요.', 'warning'); return; }
        await api.invoke('workspace:preview', { problemId });
      } finally { previewInFlight = false; }
    };
    let workspaceTitle = null, workspaceContext = null;
    if (ide) {
      const quickActions = el('header', 'workspace-quick-actions');
      const context = el('div', 'workspace-heading');
      workspaceTitle = el('h1', '', '문제를 선택하세요');
      workspaceContext = el('p', 'small-muted', `수업 ${w.lessons.length}개 · 문제 ${w.lessons.reduce((count, lesson) => count + lesson.problems.length, 0)}개`);
      context.append(workspaceTitle, workspaceContext);
      const actions = el('div', 'row-buttons workspace-heading-actions');
      const preview = action('학생 화면 미리보기', previewCurrent, 'button subtle', 'book');
      preview.disabled = !activeProblem;
      // The header keeps only what belongs to the open problem. Publishing, students and grading moved to
      // the left menu: [배포] here, and the [강의 운영] / [성적 관리] mode for the rest.
      actions.append(preview);
      quickActions.append(context, actions);
      page.append(quickActions);
      ide.setSubtitle('');
      renderDistributeView(ide.clearView('distribute'));
    } else page.append(readinessSummary, publication);
    function renderDistributeView(view) {
      if (!view) { page.append(publication); return; }
      const online = Boolean(cloudMeta?.workspaceId);
      const wrap = el('div', 'teacher-distribute-view');
      // Readiness is checked before any way of handing the lecture to students.
      const ready = el('section', 'teacher-distribute-card');
      readinessChip = el('div', 'teacher-readiness-chip');
      readinessChip.append(el('span', 'teacher-readiness-dot'), readinessSummary);
      readinessChip.title = '학생에게 나눠 주기 전에 확인하는 필수 항목 상태입니다.';
      ready.append(el('h3', '', '배포 준비'), readinessChip, publication);
      wrap.append(ready);
      const fileExport = action('학생용 수업 파일 만들기', publish, online ? 'button subtle full' : 'button primary full', 'export');
      fileExport.title = '학생이 ClassTime Student에서 여는 .classtime 파일을 만듭니다.';
      const fileCard = el('section', 'teacher-distribute-card');
      fileCard.append(el('h3', '', online ? 'PC 파일로도 나눠 주기' : '학생용 수업 파일'),
        el('p', 'small-muted', online ? '온라인 대신 파일로 나눠 줄 때만 씁니다. 학생이 낸 제출 파일은 이 강의의 온라인 성적과 따로 관리됩니다.'
          : '수업 파일을 만들어 학생에게 나눠 주고, 학생이 낸 제출 파일(.classresult)은 [성적 관리]에서 가져와 채점합니다.'),
        fileExport);
      if (online) {
        const card = el('section', 'teacher-distribute-card is-online');
        const head = el('div', 'teacher-distribute-head');
        const badgeSlot = el('span', 'cloud-publish-badge-slot');
        head.append(el('h3', '', '온라인 강의'), badgeSlot);
        refreshPublishBadge = () => {
          if (!badgeSlot.isConnected) return;
          clear(badgeSlot);
          if (!cloudMeta?.workspaceId) return;
          badgeSlot.append(createPublishStatusBadge(publishMeta, { onClick: () => openManagePage('online-publish') }));
        };
        refreshPublishBadge();
        const links = el('div', 'teacher-distribute-links');
        for (const [target, label, icon, detail] of [
          ['online-publish', '게시', 'cloud', '보일 수업과 마감'],
          ['online-students', '학생', 'user', '참여 승인과 입장 코드'],
          ['online-live', '학습 현황', 'chart', '지금 푸는 문제와 코드'],
          ['online-grading', '제출·채점', 'checkCircle', '채점과 피드백']
        ]) {
          const link = action('', async () => { await flushWorkspace(); openManagePage(target); }, 'teacher-distribute-link', icon);
          const text = el('span', 'teacher-distribute-link-text');
          text.append(el('strong', '', label), el('span', 'small-muted', detail));
          link.append(text);
          links.append(link);
        }
        card.append(head, el('p', 'small-muted', '고친 내용은 [게시]에서 다시 게시해야 학생 화면에 반영됩니다. 모든 운영 기능은 위쪽 [강의 운영]에 있습니다.'), links);
        wrap.append(card, fileCard);
      } else {
        refreshPublishBadge = () => {};
        const goOnline = action('온라인 강의로 올리기', () => openCloudImportDialog({ client: getCloudClient(), onImported: () => toast('온라인 강의로 올렸습니다. [온라인 강의]에서 열어 게시할 수 있습니다.', 'success') }), 'button subtle full', 'cloud');
        goOnline.title = '이 파일로 온라인 강의를 만들어 학생에게 게시합니다. 원본 파일은 그대로 남습니다.';
        const onlineCard = el('section', 'teacher-distribute-card');
        onlineCard.append(el('h3', '', '온라인으로 운영하기'),
          el('p', 'small-muted', '온라인 강의로 올리면 입장 코드로 학생을 받고, 학습 현황을 실시간으로 보며 채점할 수 있습니다. 이 파일은 그대로 남습니다.'), goOnline);
        wrap.append(fileCard, onlineCard);
      }
      view.append(wrap);
    }
    const paintHistory = async ({ flush = false, force = false } = {}) => {
      const token = ++historyToken;
      if (flush) await flushWorkspace();
      if (token !== historyToken || !historyHost.isConnected) return;
      try {
        const entries = await api.invoke('workspace:history');
        if (token !== historyToken || !historyHost.isConnected) return;
        if (!Array.isArray(entries)) throw new Error('저장 이력을 불러오지 못했습니다.');
        const view = {
          entries, currentRevision: state.revision, workspaceId: state.workspace.id, now: Date.now(),
          onRefresh: () => paintHistory({ flush: true, force: true }),
          onRestore: async revision => {
            await flushWorkspace();
            state = await api.invoke('workspace:restore', { targetRevision: revision, revision: state.revision });
            generation++; savedReadinessEpoch = ++readinessEpoch; status(`저장본 ${state.revision}로 복원됨`); render();
            toast('이전 작업을 보존하고 복원했어요.', 'success');
          }
        };
        if (!force && !historyHost._redraw && historyHost.contains?.(document.activeElement)) return;
        if (typeof historyHost._redraw === 'function') historyHost._redraw(view);
        else mountSaveHistory(historyHost, view);
      } catch (error) {
        if (token !== historyToken || !historyHost.isConnected) return;
        historyHost._redraw = null;
        clear(historyHost);
        historyHost.append(el('p', 'small-muted', '저장 이력을 불러오지 못했습니다.'),
          action('다시 시도', () => paintHistory({ force: true }), 'button subtle compact'));
        showError(error);
      }
    };
    const showHistory = async () => { ide?.showView('run'); await paintHistory({ flush: true, force: true }); };
    refreshHistory = () => { if (historyHost._redraw || ide) paintHistory(); };
    controls.append(action('지금 저장', saveNow, 'button subtle'), action('별도 폴더에 백업', backup, 'button subtle'), action('암호화 백업 만들기', backupEncrypted, 'button subtle'), action('증분 백업 만들기', backupIncremental, 'button subtle'), action('수업만 복제', cloneCurrent, 'button subtle'),
      action('기존 수업 이관', importLegacy, 'button subtle'), action('학생용 수업 파일 만들기', publish, 'button primary'),
      action('저장 이력 · 복원', showHistory, 'button subtle'));
    const settings = readIdeSettings();
    const split = el('div', `workspace-layout side-${settings.panelSide}`);
    if (!ide) split.style.setProperty('--sidebar-width', `${settings.sidebarWidth}px`);
    // The IDE gives workspace settings their own side view ([워크스페이스 설정] in the activity bar).
    const settingsView = ide?.clearView('workspace');
    const workspaceSettings = settingsView ? el('div', 'workspace-settings-view') : ide ? el('section', 'test-card') : navigation;
    if (settingsView) {
      settingsView.append(workspaceSettings);
      workspaceSettings.append(el('p', 'small-muted', '모든 수업과 문제에 기본으로 적용됩니다. 수업·문제에서 따로 정하면 그 값이 우선합니다.'));
    } else if (ide) workspaceSettings.append(el('h3', '', '워크스페이스 설정'));
    edit(workspaceSettings, '워크스페이스 이름', w.title, value => { w.title = value; });
    workspaceLanguage(workspaceSettings, w, () => { changed(); render(); });
    progression(workspaceSettings, w, 'free', render);
    const defaults = el('section', 'test-card'); defaults.append(el('h3', '', '워크스페이스 기본 채점 정책'));
    authoringPolicy(defaults, w, {}, changed);
    workspaceSettings.append(defaults);
    if (ide && !settingsView) navigation.append(workspaceSettings);
    if (!ide) {
      const resize = el('input', 'panel-resize'); resize.type = 'range'; resize.min = 220; resize.max = 500;
      resize.value = settings.sidebarWidth; resize.setAttribute('aria-label', '탐색기 너비');
      resize.addEventListener('input', () => { settings.sidebarWidth = Number(resize.value); split.style.setProperty('--sidebar-width', `${resize.value}px`); writeIdeSettings(settings); });
      navigation.append(action('패널 좌우 이동', () => { settings.panelSide = settings.panelSide === 'left' ? 'right' : 'left'; writeIdeSettings(settings); render(); }, 'button subtle'), resize);
    }
    addLesson = action('수업 추가', async () => {
      const result = await lessonDialog({ mode: 'add', lesson: { title: `${w.lessons.length + 1}교시`, settings: {} }, inherited: w.settings });
      if (!result || state?.workspace !== w) return;
      w.lessons.push({ id: crypto.randomUUID(), title: result.title, settings: result.settings, problems: [] }); changed(); render();
    }, ide ? 'button subtle teacher-add-lesson' : 'button', 'plus');
    if (ide) navigation.append(explorerSummary);
    else navigation.append(addLesson);
    const bindReorder = createListReorder();
    const reorder = (items, source, target, after) => {
      if (moveRelative(items, items.find(item => item.id === source), items.find(item => item.id === target), after)) { changed(); render(); }
    };
    const visibleProblem = activeProblem;
    if (ide && visibleProblem && visibleProblem !== lastVisibleProblem) {
      const owner = w.lessons.find(lesson => lesson.problems.some(problem => problem.id === visibleProblem));
      if (owner) setLessonExpanded(w, owner.id, true);
    }
    lastVisibleProblem = visibleProblem;
    for (const lesson of w.lessons) {
      const section = el('section', 'result-card workspace-lesson');
      const lessonTitle = el('h3', '', lesson.title); lessonTitle.title = lesson.title;
      const moveLesson = offset => { const index = w.lessons.indexOf(lesson), target = index + offset; if (target < 0 || target >= w.lessons.length) return; w.lessons.splice(index, 1); w.lessons.splice(target, 0, lesson); changed(); render(); };
      const duplicateLesson = () => { const clone = structuredClone(lesson); clone.id = crypto.randomUUID(); clone.title += ' (복사)';
        clone.problems.forEach(renewProblemIds);
        w.lessons.push(clone); changed(); render(); };
      const deleteLesson = async () => {
        // Name what goes with it: a lesson can hold dozens of problems with tests and answers.
        const count = lesson.problems.length;
        if (!await confirmAction('수업을 삭제할까요?', '수업 삭제', { detail: `「${lesson.title}」 수업${count ? `과 문제 ${count}개(시작 코드·완성 코드·테스트 포함)가 함께 삭제됩니다.` : '에는 문제가 없습니다.'}\n현재 상태를 저장한 뒤 삭제하므로 저장 이력에서 복원할 수 있습니다. 이미 배포한 수업 파일과 받은 제출은 그대로입니다.`, warning: true })) return false;
        if (state?.workspace !== w || !w.lessons.includes(lesson)) return false;
        await flushWorkspace();
        if (state?.workspace !== w || !w.lessons.includes(lesson)) return false;
        if (lesson.problems.some(problem => problem.id === activeProblem)) { activeProblem = null; authoringProblem = null; }
        w.lessons = w.lessons.filter(l => l.id !== lesson.id); changed(); render(); return true;
      };
      // 수업 설정 opens the shared lesson popup on a draft; [저장] applies it, [취소]/Esc discards it.
      const openLessonSettings = async () => {
        const result = await lessonDialog({ mode: 'edit', lesson, inherited: w.settings, manage: close => [
          action('수업 복제', () => { close(); duplicateLesson(); }, 'button subtle compact', 'plus'),
          action('수업 삭제', async () => { if (await deleteLesson()) close(); }, 'button compact danger', 'trash')] });
        if (!result || state?.workspace !== w || !w.lessons.includes(lesson)) return;
        lesson.title = result.title; lesson.settings = result.settings; changed(); render();
      };
      const lessonHead = el('div', 'workspace-lesson-head');
      lessonHead.tabIndex = 0;
      lessonRows.set(lesson.id, lessonHead);
      const moveLessonUp = iconButton('up', '수업 위로 이동', () => moveLesson(-1));
      const moveLessonDown = iconButton('down', '수업 아래로 이동', () => moveLesson(1));
      moveLessonUp.disabled = w.lessons.indexOf(lesson) === 0;
      moveLessonDown.disabled = w.lessons.at(-1) === lesson;
      const lessonBody = ide ? el('div', 'phase3-lesson-problems') : section;
      if (ide) {
        const toggle = action('', () => setExpanded(lessonBody.hidden), 'button subtle compact phase3-lesson-toggle');
        lessonBody.id = `lesson-problems-${lesson.id}`;
        toggle.setAttribute('aria-controls', lessonBody.id);
        const setExpanded = (expanded, remember = true) => {
          lessonBody.hidden = !expanded;
          toggle.textContent = expanded ? '▾' : '▸';
          toggle.title = `${lesson.title} ${expanded ? '접기' : '펼치기'}`;
          toggle.setAttribute('aria-expanded', String(expanded)); toggle.setAttribute('aria-label', toggle.title);
          if (remember) setLessonExpanded(w, lesson.id, expanded);
        };
        lessonVisibility.set(lesson.id, setExpanded);
        setExpanded(!collapsedLessons(w).has(lesson.id), false);
        lessonHead.append(toggle);
      }
      lessonHead.append(lessonTitle);
      if (ide) {
        const count = el('span', 'teacher-lesson-count', String(lesson.problems.length));
        count.title = `문제 ${lesson.problems.length}개`;
        count.setAttribute('aria-label', count.title);
        lessonHead.append(count);
      }
      if (!ide) lessonHead.append(moveLessonUp, moveLessonDown);
      lessonHead.append(iconButton('settings', '수업 설정', openLessonSettings));
      const deferredCount = lesson.problems.filter(p => p.deferredGrading).length;
      if (deferredCount) { const label = el('span', 'nav-task-kind', `추후 채점 ${deferredCount}`); label.title = '테스트 없이 소스 코드를 수집하는 문제 수'; lessonTitle.append(' ', label); }
      markAiRow(lessonHead, 'lesson', lesson.id, lessonTitle);
      // Clicking the lesson heading (or any of its buttons) counts as opening the lesson.
      lessonHead.addEventListener('click', () => { if (clearAiMark('lesson', lesson.id)) unmarkAiRow(lessonHead); });
      section.append(lessonHead);
      bindReorder(lessonHead, { group: 'lessons:' + w.id, id: lesson.id, label: lesson.title,
        onMove: (source, target, after) => reorder(w.lessons, source, target, after) });
      const addProblemMenu = action('문제 추가', async () => {
        const lastCode = [...lesson.problems].reverse().find(item => !isQuiz(item));
        const picked = await chooseNewProblem(lesson.title, lastCode?.settings?.language || lesson.settings?.language || w.settings?.language || 'java');
        if (!picked || state?.workspace !== w || !w.lessons.includes(lesson)) return;
        const id = crypto.randomUUID();
        if (picked.format && picked.format !== 'code') {
          // 객관식·빈칸·단답형 (src/shared/quiz.mjs): no sources or tests, the answers live in problem.quiz.
          lesson.problems.push({ id, title: picked.title, description: '', type: picked.format, points: 10, tests: [], settings: {}, files: [], quiz: newQuiz(picked.format) });
          activeProblem = id; authoringSection = 'details'; changed(); render(); return;
        }
        const { path, content } = starters[picked.language];
        const typed = ['java', 'csharp'].includes(picked.language);
        const projectType = picked.projectType === 'framework-console' ? 'console' : picked.projectType || 'console';
        const external = ['framework-console', 'windows-forms'].includes(picked.projectType);
        const project = typed && (external || picked.language === 'java') ? await api.invoke('workspace:project-template', { title: picked.title, language: picked.language, projectType, framework: picked.framework }) : null;
        if (state?.workspace !== w || !w.lessons.includes(lesson)) return;
        const projectOptions = picked.language === 'java' ? { java: { projectType, windowBuilder: projectType === 'swing' } } : { csharp: { projectType, framework: picked.framework || 'v4.7.2' } };
        lesson.problems.push({ id, title: picked.title, description: '', type: 'console', points: 10, tests: [],
          settings: { language: picked.language, ...(project?.mainClass ? { mainClass: project.mainClass } : {}) }, files: (project?.files || [{ path, content }]).map(file => ({ ...file, id: crypto.randomUUID(), readOnly: false })),
          ...(typed ? { externalIde: { enabled: external, projectName: project?.name || '', ...projectOptions } } : {}) });
        activeProblem = id; authoringSection = 'details'; changed(); render();
      }, 'button subtle compact workspace-add-problem', 'plus');
      lessonActions.set(lesson.id, addProblemMenu);
      bindContextMenu(lessonHead, () => [buttonMenuAction(addProblemMenu), menuAction('수업 설정', openLessonSettings), copyMenuAction('수업 이름 복사', lesson.title), null, buttonMenuAction(moveLessonUp), buttonMenuAction(moveLessonDown), menuAction('수업 복제', duplicateLesson), menuAction('수업 삭제', deleteLesson)]);
      for (const problem of lesson.problems) {
        if (!ide) edit(section, '문제 이름', problem.title, value => { problem.title = value; });
        const editButton = action('', () => {
          if (activeProblem !== problem.id) { authoringSection = 'details'; authoringCategory = 'basic'; }
          activeProblem = problem.id;
          // Opening a problem also means the teacher has looked inside its lesson.
          clearAiMark('problem', problem.id);
          clearAiMark('lesson', lesson.id);
          render();
        },
          `nav-task workspace-problem${problem.id === activeProblem ? ' selected' : ''}`);
        problemRows.set(problem.id, editButton);
        const format = problemFormat(problem);
        const marker = el('span', `nav-index nav-task-format-${format.kind}`); marker.append(svgIcon(format.icon));
        const rowLabel = el('span', 'nav-task-title', problem.title);
        editButton.append(marker, rowLabel);
        markAiRow(editButton, 'problem', problem.id, rowLabel);
        if (problem.id === activeProblem) editButton.setAttribute('aria-current', 'true');
        const deferred = !isQuiz(problem) && problem.deferredGrading === true;
        const missingTests = !isQuiz(problem) && !deferred && !problem.tests?.length;
        const updateRowTitle = () => {
          rowLabel.textContent = problem.title;
          editButton.title = missingTests ? `${problem.title} · 채점 테스트 없음 (배포하려면 테스트를 추가하세요)` : deferred ? `${problem.title} · 추후 채점 (소스 수집)` : problem.title;
          const aiCreated = aiMarksFor(w.id).problems.has(problem.id);
          editButton.setAttribute('aria-label', `${problem.title}, ${format.label}${missingTests ? ', 채점 테스트 없음' : ''}${deferred ? ', 추후 채점' : ''}${aiCreated ? ', AI가 만든 문제' : ''}`);
        };
        updateRowTitle();
        // Publishing needs a grading test on every code problem; mark the ones still missing it here.
        if (missingTests) {
          const warn = el('span', 'nav-task-warn'); warn.append(svgIcon('warning'));
          warn.title = '채점 테스트가 없습니다. 채점 테스트 탭에서 테스트를 추가해야 배포할 수 있습니다.';
          editButton.append(warn);
        }
        if (deferred || !ide) editButton.append(el('span', 'nav-task-kind', deferred ? '추후 채점' : format.label));
        const readiness = el('span', 'nav-task-warn phase3-problem-warning'); readiness.hidden = true; readiness.append(svgIcon('warning')); readiness.setAttribute('aria-label', '배포 필수 항목 누락');
        if (!missingTests) { readyBadges.set(problem.id, readiness); editButton.append(readiness); }
        bindReorder(editButton, { group: 'problems:' + lesson.id, id: problem.id, label: problem.title,
          onMove: (source, target, after) => reorder(lesson.problems, source, target, after) });
        lessonBody.append(editButton);
        const moveProblem = offset => { const index = lesson.problems.indexOf(problem), target = index + offset; if (target < 0 || target >= lesson.problems.length) return; lesson.problems.splice(index, 1); lesson.problems.splice(target, 0, problem); changed(); render(); };
        const problemActions = el('div', 'row-buttons workspace-problem-actions');
        const moveProblemUp = iconButton('up', '문제 위로 이동', () => moveProblem(-1));
        const moveProblemDown = iconButton('down', '문제 아래로 이동', () => moveProblem(1));
        moveProblemUp.disabled = lesson.problems.indexOf(problem) === 0;
        moveProblemDown.disabled = lesson.problems.at(-1) === problem;
        problemActions.append(moveProblemUp, moveProblemDown,
          action('복제', () => { const clone = structuredClone(problem); renewProblemIds(clone); clone.title += ' (복사)'; lesson.problems.push(clone); activeProblem = clone.id; authoringSection = 'details'; changed(); render(); }, 'button compact'),
          action('문제 삭제', async () => {
            if (!await confirmAction('문제를 삭제할까요?', '문제 삭제', { detail: `「${problem.title}」의 시작 코드·완성 코드·테스트 ${problem.tests?.length || 0}개가 삭제됩니다.\n삭제하기 전에 현재 상태를 저장하므로 저장 이력에서 복원할 수 있습니다. 이미 배포한 수업 파일과 받은 제출은 그대로입니다.`, warning: true })) return;
            const current = () => state?.workspace === w && w.lessons.includes(lesson) && lesson.problems.includes(problem);
            if (!current()) return;
            await flushWorkspace(); if (!current()) return;
            if (activeProblem === problem.id) {
              const index = lesson.problems.indexOf(problem);
              activeProblem = (lesson.problems[index + 1] || lesson.problems[index - 1])?.id || null;
              authoringProblem = null; authoringSection = 'details'; authoringCategory = 'basic';
            }
            lesson.problems = lesson.problems.filter(p => p.id !== problem.id); changed(); render();
          }, 'button compact danger', 'trash'));
        bindContextMenu(editButton, () => [buttonMenuAction(editButton, '문제 편집'), copyMenuAction('문제 이름 복사', problem.title), null, ...buttonMenuActions(problemActions)]);
        if (!ide) section.append(problemActions);
        if (problem.id === activeProblem && monaco) renderProblem(canvas, lesson, problem, updateRowTitle, problemActions);
      }
      lessonBody.append(addProblemMenu);
      if (ide) section.append(lessonBody);
      navigation.append(section);
    }
    if (ide) navigation.append(addLesson);
    if (aiArrivals.size) {
      // Bring the first item the AI just created into view; the arrival animation plays only once.
      const firstNew = [...aiArrivals].find(([, kind]) => kind === 'new')?.[0];
      const row = firstNew && (problemRows.get(firstNew) || lessonRows.get(firstNew));
      if (row && !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) row.scrollIntoView?.({ block: 'nearest' });
      aiArrivals.clear();
    }
    if (ide) {
      const selected = w.lessons.flatMap(lesson => lesson.problems).find(problem => problem.id === activeProblem);
      const sectionItems = problemAuthoringSections(selected).map(([id, label, icon]) => ({ label, icon, run: () => showSection(id) }));
      ide.setMenus([
        { label: '파일', icon: 'file', items: [
          { label: '새 워크스페이스', icon: 'plus', run: () => controls.children[0].dispatchEvent(new Event('click')) },
          { label: '워크스페이스 열기', icon: 'folderOpen', run: () => controls.children[1].dispatchEvent(new Event('click')) },
          { label: '지금 저장', icon: 'save', shortcutKey: 'save', shortcut: 'Ctrl+S', run: saveNow },
          ...(cloudMeta ? [
            { label: '지금 온라인에 저장', icon: 'cloud', run: syncWorkspaceNow },
            ...(conflictInfo ? [{ label: '온라인 내용과 비교…', icon: 'warning', run: openConflictResolution }] : []),
            { label: 'PC 파일로 저장…', icon: 'export', run: async () => {
              const res = await getCloudClient().exportLocalWorkspace({ workspaceId: cloudMeta.workspaceId });
              if (res?.ok === false) toast(res.error?.message || '파일로 저장하지 못했습니다.', 'error');
              else if (res?.path) toast(`PC 파일로 저장했습니다: ${res.path}`, 'success');
            } }
          ] : []),
          { label: '워크스페이스 닫기 (메인 화면)', icon: 'back', run: () => closeWorkspace().catch(showError) },
          { separator: true },
          { label: '수업만 복제…', icon: 'file', run: cloneCurrent },
          { label: '기존 수업 이관', icon: 'import', run: importLegacy },
          { separator: true },
          { label: '백업 및 복구', icon: 'history', items: [
            { label: '별도 폴더에 백업', icon: 'save', run: backup },
            { label: '자동 백업 및 복구…', icon: 'history', run: recoverLocal },
            { label: '암호화 백업 만들기', icon: 'lock', run: backupEncrypted },
            { label: '암호화 백업 복원', icon: 'import', run: restoreEncrypted },
            { label: 'PC 이전 준비…', icon: 'export', run: prepareTransfer }
          ] },
          { label: '워크스페이스 보호', icon: 'lock', items: [
            { label: '교사 비밀번호 설정·변경…', icon: 'lock', run: () => changePassword() },
            { label: '교사 비밀번호 보호 해제…', icon: 'key', run: () => changePassword(true) }
          ] },
          { label: '고급 관리', icon: 'settings', items: [
            { label: '편집 잠금 파일 복구…', icon: 'lock', run: recoverLocked },
            { label: '백업 임시 파일 관리…', icon: 'folder', run: manageScratch },
            { label: '암호화 백업 검사…', icon: 'checkCircle', run: inspectEncrypted },
            { label: '증분 백업 만들기…', icon: 'save', run: backupIncremental },
            { label: '증분 백업 복원…', icon: 'import', run: restoreIncremental }
          ] },
          { separator: true },
          { label: '저장 이력 · 복원', icon: 'history', run: showHistory }
        ] },
        { label: '실행', icon: 'play', items: [
          { label: '코드 실행', shortcutKey: 'run', shortcut: 'F5', disabled: () => !runners.run || !!runners.isBusy?.(), run: () => runners.run?.() },
          { label: '교사 테스트로 채점', shortcutKey: 'check', shortcut: 'Ctrl+Enter', disabled: () => !runners.check || !!runners.isBusy?.(), run: () => runners.check?.() },
          { label: '실행 중지', shortcutKey: 'stop', shortcut: 'Shift+F5', disabled: () => !runners.isBusy?.(), run: () => teacherRun?.running ? teacherRun.stop() : api.invoke('workspace:stop') },
          { separator: true },
          { label: '실행 환경 관리…', run: () => openAppSettings({ role: 'teacher', focus: 'runtime' }) }
        ] },
        { label: '보기', icon: 'panel', items: [
          { label: '탐색기 표시/숨기기', shortcut: 'Ctrl+B', run: ide.toggleSidebar },
          { label: '패널 표시/숨기기', shortcut: 'Ctrl+J', run: ide.togglePanel },
          { label: '명령 팔레트', shortcutKey: 'palette', shortcut: 'Ctrl+Shift+P', run: () => ide.openPalette() },
          { label: '패널 좌우 이동', run: () => { ide.dockSidebar(ide.settings.panelSide === 'left' ? 'right' : 'left'); render(); } },
          { separator: true },
          ...sectionItems,
          ...(selected && !isQuiz(selected) ? [{ label: '콘솔', icon: 'terminal', run: () => { showSection('code'); ide.showPanelTab('console'); } }] : []),
          { separator: true },
          { label: '실행 환경 팩', icon: 'box', run: () => ide.showView('packs') }
        ] }
      ]);
      paintRevision = () => { if (state?.workspace === w) ide.setStatus('workspace', `${w.title} · 저장본 ${state.revision}`); };
      paintRevision();
      ide.setStatus('counts', `수업 ${w.lessons.length} · 문제 ${w.lessons.reduce((sum, l) => sum + l.problems.length, 0)}`);
      updateSyncStatusBar();
      const run = ide.view('run');
      if (run) { clear(run); run.append(historyHost); }
      historyHost.append(el('p', 'small-muted', '저장 이력을 불러오는 중…'));
      paintHistory();
    } else historyHost.append(el('p', 'small-muted', '저장 이력을 열면 언제, 무엇이 바뀌었는지 보고 그 시점으로 되돌릴 수 있습니다.'));
    if (!activeProblem) {
      canvas.append(el('p', 'muted', '문제를 추가하거나 선택하면 코드와 테스트를 편집할 수 있습니다.'));
      if (ide) {
        // Name the one next step for this state and offer it here, not only in the explorer.
        const target = w.lessons.find(lesson => !lesson.problems.length) || w.lessons[0];
        const [title, detail, next] = !w.lessons.length
          ? ['첫 수업을 추가하세요', '수업을 만든 뒤 그 안에 문제를 넣습니다.', action('수업 추가', () => addLesson.click(), 'button primary', 'plus')]
          : !w.lessons.some(lesson => lesson.problems.length)
            ? ['첫 문제를 추가하세요', `「${target.title}」 수업에 문제를 넣고 설명과 채점 테스트를 작성합니다.`, action('문제 추가', () => lessonActions.get(target.id)?.click(), 'button primary', 'plus')]
            : ['문제를 선택하세요', '왼쪽 목록에서 문제를 고르면 코드와 테스트를 편집할 수 있습니다.', null];
        if (workspaceTitle) workspaceTitle.textContent = title;
        const welcome = el('div', 'workspace-welcome'), empty = el('div', 'teacher-empty');
        empty.append(el('h2', '', title), el('p', 'small-muted', detail), ...(next ? [next] : []));
        welcome.append(empty); ide.editorArea.append(welcome);
      }
    }
    if (!ide) { split.append(navigation, canvas); page.append(split, historyHost); }
    if (readinessEpoch !== savedReadinessEpoch) pendingReadiness(); else updateReadiness();
    // All cards and test rows now exist, so restoration is not clamped by an empty panel.
    restoreAuthoringScroll();
    function renderProblem(host, lesson, problem, updateRowTitle, problemActions) {
      let syncProjectSelection = () => {}, selectCategory = () => {}, syncWorkflow = () => {};
      let workflowNav, rightContent, settingsContent, settingsBody, testDockContent, dockSwitch, syncDock = () => {};
      let scrollRegions = [], scrollReady = false;
      const visibleScrollRegion = node => node && !node.hidden && (!node.getClientRects || node.getClientRects().length > 0);
      const captureScroll = () => {
        if (!scrollReady) return;
        for (const [key, node] of scrollRegions) {
          if (!visibleScrollRegion(node)) continue;
          authoringScroll.set(key, { top: node.scrollTop || 0, left: node.scrollLeft || 0 });
        }
      };
      const restoreScroll = () => {
        if (!scrollReady) return;
        for (const [key, node] of scrollRegions) {
          if (!visibleScrollRegion(node)) continue;
          const saved = authoringScroll.get(key);
          node.scrollTop = saved?.top ?? 0;
          node.scrollLeft = saved?.left ?? 0;
        }
      };
      const updateScrollRegions = () => {
        scrollRegions = [];
        const add = (key, node) => { if (node) scrollRegions.push([JSON.stringify([problem.id, key]), node]); };
        if (authoringSection === 'details') add('properties:' + authoringCategory, host);
        else if (authoringSection === 'tests' && quiz) add('quiz-tests', testHost);
        if (!quiz) {
          if (dockMode === 'tests') add('test-list', testDockContent);
          else add('project-settings', settingsBody);
        }
        restoreScroll();
      };
      let dockMode = authoringProblem === problem.id && authoringDockMode ? authoringDockMode : authoringSection === 'tests' ? 'tests' : 'settings';
      const updateWorkspaceContext = () => {
        if (workspaceTitle) workspaceTitle.textContent = problem.title || '이름 없는 문제';
        if (workspaceContext) workspaceContext.textContent = lesson.title;
        ide?.setSubtitle(problem.title);
      };
      updateWorkspaceContext();
      const propertiesHost = ide ? el('section', 'teacher-section teacher-form') : host;
      // 객관식·빈칸·단답형: no start code; the [채점 테스트] tab becomes [정답 설정].
      const quiz = isQuiz(problem);
      const theory = problem.type === 'theory';
      if (authoringProblem !== problem.id) { authoringProblem = problem.id; authoringCategory = 'basic'; }
      const testHost = ide ? el('section', `teacher-section ${quiz ? 'teacher-form teacher-tests' : 'teacher-tests-studio'}`) : host;
      const codeHost = ide ? el('section', 'teacher-section teacher-code') : host;
      if (ide) {
        const views = theory ? { details: propertiesHost } : quiz ? { details: propertiesHost, tests: testHost } : { details: propertiesHost, code: codeHost, tests: testHost };
        workflowNav = el('nav', 'authoring-nav phase3-authoring-workflow');
        workflowNav.setAttribute('role', 'tablist');
        workflowNav.setAttribute('aria-label', '문제 제작 영역');
        showSection = id => {
          captureScroll();
          if (!views[id]) id = 'details';
          if (authoringSection !== id) dockMode = id === 'tests' && !quiz ? 'tests' : 'settings';
          authoringSection = ide.element.dataset.authoringSection = id;
          for (const [name, node] of Object.entries(views)) node.hidden = name !== id;
          syncWorkflow(); syncDock();
          ide.tabStrip.hidden = id !== 'code';
          ide.breadcrumb.hidden = id !== 'code';
          if (id === 'tests') {
            referenceBench?.editor?.layout?.();
            referenceBench?.activateLanguageService();
            for (const node of (testDockContent || testHost).querySelectorAll?.('.gui-scenario-host') || []) node.refreshGuiScenario?.();
          }
          for (const node of settingsContent?.querySelectorAll?.('.source-required-controls') || []) node.refreshRequiredControls?.();
          if (id === 'code') { workbench?.activateLanguageService(); workbench?.editor?.layout?.(); }
          // The file tabs and breadcrumb belong to the start-code editor: keep them right above it, under the
          // problem header and these section tabs, instead of at the very top of the editor area.
          if (id === 'code' && codeHost.firstChild !== ide.tabStrip) codeHost.prepend(ide.tabStrip, ide.breadcrumb);
          syncProjectSelection();
          ide.refreshAiDock?.();
          rememberAuthoring(w, problem);
          restoreScroll();
        };
        const authoringBar = el('div', 'teacher-authoring-bar');
        authoringBar.append(workflowNav, problemActions);
        const stage = el('div', 'teacher-authoring-stage');
        const main = el('div', 'teacher-authoring-main');
        main.append(...Object.values(views));
        const dock = el('aside', 'editor-right-pane reference-tests-dock teacher-settings-dock');
        dock.setAttribute('aria-label', '코드·프로젝트 및 채점 테스트');
        rightContent = el('div', 'teacher-dock-content');
        dockSwitch = el('div', 'teacher-dock-switch');
        const showTests = action('테스트 목록', () => { captureScroll(); dockMode = 'tests'; syncDock(); for (const node of testDockContent.querySelectorAll?.('.gui-scenario-host') || []) node.refreshGuiScenario?.(); restoreScroll(); }, 'button subtle compact', 'checkCircle');
        const showSettings = action('코드·프로젝트', () => { captureScroll(); dockMode = 'settings'; syncDock(); }, 'button subtle compact', 'settings');
        dockSwitch.append(showTests, showSettings);
        settingsContent = el('div', 'teacher-dock-settings');
        testDockContent = el('div', 'teacher-dock-tests');
        rightContent.append(dockSwitch, settingsContent, testDockContent);
        dock.append(rightContent);
        const dockHandle = !quiz ? testsSplit(stage) : null;
        if (dockHandle) stage.append(main, dockHandle, dock); else stage.append(main);
        ide.editorArea.append(authoringBar, stage);
        syncDock = () => {
          const canShowTests = authoringSection === 'tests' && !quiz;
          if (!canShowTests) dockMode = 'settings';
          dockSwitch.hidden = !canShowTests;
          settingsContent.hidden = dockMode !== 'settings';
          testDockContent.hidden = dockMode !== 'tests';
          authoringDockMode = dockMode;
          showTests.setAttribute('aria-pressed', String(dockMode === 'tests'));
          showSettings.setAttribute('aria-pressed', String(dockMode === 'settings'));
          updateScrollRegions();
        };
        if (!quiz && ide.registerEditorRightPane) {
          const release = ide.registerEditorRightPane(dock, rightContent, '코드·프로젝트 / 채점 테스트');
          const releaseSplit = releaseTestsSplit;
          releaseTestsSplit = () => { release(); releaseSplit(); };
        }
        if (quiz && !theory) testHost.append(el('h2', '', `정답 설정 · ${QUIZ_LABEL[problem.type]}`), el('p', 'muted', problem.assessmentMode === 'assessment' ? '학생은 답안을 제출하고 교사가 공식 채점합니다. 정답과 검증용 해시는 학생에게 배포하지 않습니다.' : '학생은 실행 환경 없이 [정답 확인]으로 바로 채점받습니다. 학생용 수업 파일에는 정답 검증용 해시가 들어갑니다.'));
        if (ide) ide.element.dataset.authoringQuiz = quiz ? 'true' : '';
        propertiesHost.classList.add('teacher-properties-view');
        propertiesHost.append(canvas);
      }
      if (!ide) host.append(el('h2', '', problem.title));
      const groups = { basic: host, support: host, project: host, grading: host, ai: host, notes: host, advanced: host };
      if (ide) {
        const panels = new Map(), buttons = new Map();
        const propertyPanels = new Map(), propertyButtons = new Map();
        const categories = problemAuthoringCategories(problem);
        const propertiesNav = el('nav', 'teacher-properties-nav teacher-settings-nav');
        propertiesNav.setAttribute('role', 'tablist');
        propertiesNav.setAttribute('aria-label', '문제 속성 종류');
        const propertyHeader = el('header', 'teacher-properties-header');
        propertyHeader.append(propertiesNav);
        propertiesHost.prepend(propertyHeader);
        const settingsHeader = el('header', 'teacher-settings-header');
        settingsHeader.append(el('h2', '', '코드·프로젝트'));
        settingsBody = el('div', 'teacher-settings-body');
        settingsContent.append(settingsHeader, settingsBody);
        const icons = { details: 'book', basic: 'book', project: 'folder', code: 'code', grading: 'check', tests: 'checkCircle', ai: 'user', advanced: 'settings' };
        const addTab = (nav, panelMap, buttonMap, id, label, panel, select) => {
          const button = action(label, () => select(id), 'authoring-category-tab', icons[id]);
          button.id = `authoring-tab-${id}`; panel.id = `authoring-category-${id}`;
          button.setAttribute('role', 'tab'); button.setAttribute('aria-controls', panel.id);
          panel.setAttribute('role', 'tabpanel'); panel.setAttribute('aria-labelledby', button.id);
          buttonMap.set(id, button); panelMap.set(id, panel); nav.append(button);
        };
        for (const [id, label] of problemAuthoringSections(problem)) {
          addTab(workflowNav, panels, buttons, id, label, { details: propertiesHost, code: codeHost, tests: testHost }[id], showSection);
        }
        const select = id => {
          if (id === 'project' && !quiz) {
            captureScroll(); dockMode = 'settings'; syncDock(); ide.refreshAiDock?.(); return;
          }
          if (!propertyPanels.has(id)) return;
          authoringCategory = id; showSection('details');
        };
        for (const [id, label] of categories) {
          const panel = el('section', 'authoring-category');
          panel.dataset.category = id; groups[id] = panel;
          if (id === 'project') { settingsBody.append(panel); continue; }
          host.append(panel);
          addTab(propertiesNav, propertyPanels, propertyButtons, id, label, panel, select);
        }
        syncWorkflow = () => {
          updateTabs(panels, buttons, authoringSection);
          if (!propertyPanels.has(authoringCategory)) authoringCategory = 'basic';
          updateTabs(propertyPanels, propertyButtons, authoringSection === 'details' ? authoringCategory : '');
          if (authoringSection !== 'details') propertyButtons.get(authoringCategory).tabIndex = 0;
        };
        bindTabKeys(workflowNav, buttons, { select: showSection });
        bindTabKeys(propertiesNav, propertyButtons, { select });
        groups.support = groups.basic; groups.notes = groups.ai;
        selectCategory = select;
        showSection(authoringSection);
        captureAuthoringScroll = captureScroll;
        restoreAuthoringScroll = () => { scrollReady = true; updateScrollRegions(); };
      }
      // Every field keeps the label > span + input shape so clicking a label focuses its field.
      const cardIn = (target, title, hint, className = '') => {
        const box = el('section', `authoring-card ${className}`.trim()), head = el('header', 'authoring-card-head');
        head.append(el('h3', '', title));
        if (hint) head.append(el('p', 'small-muted', hint));
        box.append(head); target.append(box);
        return box;
      };
      const basics = cardIn(groups.basic, '기본 정보', null, 'authoring-basics');
      if (ide) {
        const name = labeled('문제 이름', problem.title); name.input.maxLength = 150; name.wrap.classList?.add('authoring-name');
        bindTitle(name.input, () => problem.title, value => {
          problem.title = value;
          updateRowTitle();
          updateWorkspaceContext();
          workbench?.refreshDescription();
          changed();
        });
        basics.append(name.wrap);
      }
      const difficultyField = el('label', 'field'); difficultyField.append(el('span', 'field-label', '난이도'));
      const difficulty = el('select', 'field-input');
      for (const [value, label] of [['', '지정 안 함'], ['beginner', '기초'], ['intermediate', '중급'], ['advanced', '고급']]) {
        const option = el('option', '', label); option.value = value; difficulty.append(option);
      }
      difficulty.value = problem.difficulty || '';
      difficulty.addEventListener('change', () => { problem.difficulty = difficulty.value; workbench?.refreshDescription(); changed(); });
      difficultyField.append(difficulty);
      const points = labeled('문제 배점', problem.points); points.input.type = 'number'; points.input.min = 1; points.input.max = 10000;
      // An empty or out-of-range value would make every autosave fail; keep the previous score instead (as for test weights).
      points.input.addEventListener('change', () => {
        const value = Number(points.input.value);
        if (points.input.value.trim() === '' || !Number.isFinite(value) || value <= 0 || value > 10000) { points.input.value = String(problem.points); toast('배점은 0보다 크고 10,000 이하이어야 합니다.', 'error'); return; }
        problem.points = value; changed();
      });
      basics.append(difficultyField);
      const gradeCard = cardIn(groups.grading, '배점'); gradeCard.append(points.wrap);
      if (ide && !theory) gradeCard.append(action(quiz ? '정답 설정 열기' : '채점 테스트·완성 코드 열기', () => showSection('tests'), 'button primary compact', 'checkCircle'));
      if (ide && !theory && quiz) testHost.append(el('p', 'small-muted phase3-test-guide', '정답과 평가 방식을 설정한 뒤 학생 화면에서 확인하세요.'));
      if (ide && !theory && quiz) testHost.append(action('배점·채점 설정', () => selectCategory('grading'), 'button subtle compact'));
      const describe = cardIn(groups.basic, '문제 설명', '학생 화면에 Markdown으로 표시됩니다. ## 제목, 목록, `코드`를 쓸 수 있습니다.');
      const description = labeled('문제 설명 (Markdown)', problem.description, true);
      description.input.rows = ide ? 9 : 5; description.input.spellcheck = false;
      description.input.addEventListener('input', () => { problem.description = description.input.value; workbench?.refreshDescription(); changed(); });
      const objectives = labeled('학습 목표', problem.learningObjectives || '', true); objectives.input.maxLength = 10000; objectives.input.rows = 2;
      objectives.input.addEventListener('input', () => { problem.learningObjectives = objectives.input.value; workbench?.refreshDescription(); changed(); });
      const descriptionEditor = el('div');
      mountMarkdownEditor(descriptionEditor, description.wrap, description.input);
      describe.append(descriptionEditor, objectives.wrap);
      if (!quiz) {
        const exampleCard = cardIn(groups.support, '예제 입출력', '문제 설명 아래에 예시로 보여 줍니다.'), examples = el('div', 'example-list');
        for (const [index, example] of (problem.examples || []).entries()) {
          const item = el('div', 'example-item'), head = el('div', 'example-head'), io = el('div', 'example-io');
          head.append(el('strong', '', `예제 ${index + 1}`), action('예제 삭제', () => { problem.examples.splice(index, 1); changed(); render(); }, 'button subtle compact danger-text', 'trash'));
          for (const [key, title] of [['input', '예제 입력'], ['output', '예제 출력']]) {
            const field = labeled(title, example[key], true); field.input.maxLength = 10000; field.input.spellcheck = false; field.input.classList?.add('code-input');
            field.input.addEventListener('input', () => { example[key] = field.input.value; workbench?.refreshDescription(); changed(); }); io.append(field.wrap);
          }
          item.append(head, io); examples.append(item);
      }
      if (!(problem.examples || []).length) examples.append(el('p', 'small-muted example-empty', '아직 예제가 없습니다.'));
      const addExample = action('예제 추가', () => { (problem.examples ||= []).push({ input: '', output: '' }); changed(); render(); }, 'button subtle compact', 'plus');
      addExample.disabled = (problem.examples || []).length >= 30;
      exampleCard.append(examples, addExample);
      }
      for (const [target, key, title, placeholder] of [[groups.support, 'hint', '학생 힌트', '막힌 학생에게 보여 줄 힌트'],
        [groups.notes, 'teacherNotes', '교사 전용 메모', '학생용 수업 파일에는 들어가지 않습니다.']]) {
        const f = labeled(title, problem[key] || '', true); f.input.placeholder = placeholder; f.input.rows = 3;
        f.input.addEventListener('input', () => { problem[key] = f.input.value; changed(); });
        cardIn(target, key === 'hint' ? '힌트' : '교사 메모').append(f.wrap);
      }
      // The teacher's approval for the student AI tutor and quick requests for the AI 도우미 (docs/AI_ASSIST.md).
      renderAiAuthoring(groups.ai, { problem, changed, card: (title, hint, className) => cardIn(groups.ai, title, hint, className) });
      if (quiz) {
        const automaticCheck = '학생이 본문 끝까지 읽으면 자동으로 정답 처리됩니다.';
        if (!theory) {
          const modeCard = cardIn(testHost, '평가 운영 모드', '평가에서는 학생에게 정답 원문과 검증용 해시를 모두 배포하지 않습니다.');
          const mode = el('select');
          for (const [value,label] of [['learning','학습 · 즉시 정답 확인'],['assessment','평가 · 교사 공식 채점 전용']]) {
            const option = el('option','',label); option.value=value; mode.append(option);
          }
          mode.value=problem.assessmentMode || 'learning';
          mode.addEventListener('change', () => {
            if (mode.value === 'assessment') problem.assessmentMode='assessment'; else { delete problem.assessmentMode; delete problem.requireIdentityConfirmation; }
            problem.gradingVersion=(problem.gradingVersion || 1)+1; changed(); render();
          });
          const label=el('label',''); label.append(el('span','','정답 공개 방식 '),mode); modeCard.append(label, el('p', 'small-muted', problem.assessmentMode === 'assessment' ? '평가: 학생은 답안만 제출하고 교사가 공식 채점합니다.' : '학습: 학생이 정답 확인 버튼으로 직접 채점 결과를 확인합니다.'));
          if (problem.assessmentMode === 'assessment') {
            const identityLabel=el('label',''), identityCheck=el('input'); identityCheck.type='checkbox'; identityCheck.checked=problem.requireIdentityConfirmation===true;
            identityLabel.append(identityCheck,' 공식 성적 반영 전에 교사 본인 확인 필요 (선택)');
            identityCheck.addEventListener('change',()=>{if(identityCheck.checked)problem.requireIdentityConfirmation=true;else delete problem.requireIdentityConfirmation;changed();});
            modeCard.append(identityLabel,el('p','small-muted','기본값은 사용 안 함입니다. 켜면 학생은 평소처럼 제출하고, 교사는 학생 관리에서 본인과 서명 키를 확인합니다. 서명은 코드 작성자를 증명하지 않습니다.'));
          }
        }
        if (!theory) renderQuizEditor(testHost, problem, { changed, card: (title, hint, className) => cardIn(testHost, title, hint, className),
          check: async values => { await flushWorkspace(); return api.invoke('workspace:execute', { lessonId: lesson.id, problemId: problem.id, mode: 'check', values }); } });
        runners.check = theory ? undefined : () => showSection('tests');
        ide?.refreshCommandAvailability?.();
        if (ide) {
          teacherRun?.dispose(); teacherRun = null;
          ide.clearPanel('console').append(el('p', 'muted', '이 문제는 코드를 실행하지 않습니다.'));
        } else host.prepend(action('학생 화면으로 미리보기', () => previewCurrent(problem.id), 'button primary'));
        if (theory) { groups.grading.append(el('p', 'small-muted', automaticCheck)); return; }
        const properties = cardIn(groups.grading, '채점 설정', '비워 둔 항목은 수업·워크스페이스 설정을 그대로 따릅니다. 빈칸이 여러 개면 [부분 점수]로 맞힌 빈칸만큼 점수를 줍니다.');
        const policy = el('div', 'authoring-policy'); properties.append(policy);
        authoringPolicy(policy, problem, { ...w.settings, ...lesson.settings }, changed, 'quiz');
        return;
      }
      const fileDetails = ide ? null : cardIn(groups.project, '소스 파일', null, 'authoring-files');
      const sourceActions = el('div', 'row-buttons source-actions');

      const problemLanguage = problem.settings.language || lesson.settings.language || w.settings.language || 'java';
      const csharpProject = problem.externalIde?.enabled && problemLanguage === 'csharp';
      const starter = starters[problemLanguage];
      const creationPolicy = cardIn(groups.project, '학생 프로젝트 생성 권한', '학생이 프로젝트 탐색기에서 새 파일이나 폴더를 만들 수 있는지 설정합니다.');
      for (const [key, title] of [['allowStudentCreateFile', '파일 추가 허용'], ['allowStudentCreateFolder', problemLanguage === 'java' ? '패키지 추가 허용' : '폴더 추가 허용']]) {
        const row = el('label', 'student-project-create-permission'), checkbox = el('input');
        checkbox.type = 'checkbox';
        checkbox.checked = problem[key] === true;
        checkbox.disabled = problem.externalIde?.enabled === true;
        checkbox.addEventListener('change', () => {
          if (problem.externalIde?.enabled) return;
          if (checkbox.checked) problem[key] = true; else delete problem[key];
          changed();
        });
        row.append(checkbox, el('span', '', title)); creationPolicy.append(row);
      }
      if (problem.externalIde?.enabled) creationPolicy.append(el('p', 'small-muted', '외부 IDE 프로젝트의 구조는 외부 IDE에서 관리합니다.'));

      if (ide) {
        const context = el('div', 'phase3-project-context');
        const type = problemLanguage === 'java' && problem.externalIde?.java?.projectType === 'swing' ? 'Swing 화면 앱' : problemLanguage === 'csharp' && problem.externalIde?.csharp?.projectType === 'windows-forms' ? 'Windows Forms' : '코드 프로젝트';
        context.append(el('strong', '', `${starter?.label || problemLanguage} · ${type}`), el('span', 'small-muted', problem.externalIde?.enabled ? '외부 IDE 연동' : 'ClassTime 내장 편집·실행'));
        groups.project.prepend(context);
      }
      let projectTreeView;
      const treeState = projectFolderState.get(problem.id) || { folder: '', expanded: new Map() };
      projectFolderState.set(problem.id, treeState);
      const active = () => state?.workspace === w && activeProblem === problem.id && lesson.problems.includes(problem);
      const openProjectFile = file => {
        if (authoringSection === 'tests' && referenceBench) referenceBench.reveal(file.path, 1);
        else { showSection('code'); workbench?.selectFile(file); }
        projectTreeView?.select(file.id);
      };
      syncProjectSelection = () => {
        const bench = authoringSection === 'tests' ? referenceBench : workbench;
        projectTreeView?.select(problem.files.find(file => file.path === bench?.activeFile())?.id);
      };
      async function transferProjectItem(target, path) {
        if (!active() || path === target.path) return false;
        await flushWorkspace(); if (!active()) return false;
        const plan = planProjectRefactor(problem, target, path, problemLanguage);
        const fingerprint = JSON.stringify([problem.files, problem.projectFolders, problem.referenceCode, problem.settings, problem.tests]);
        const detail = projectRefactorConfirmation(problem, plan, target, path);
        if (!await confirmAction('경로 및 관련 참조를 변경할까요?', '변경', { detail, warning: true }) || !active()) return false;
        if (fingerprint !== JSON.stringify([problem.files, problem.projectFolders, problem.referenceCode, problem.settings, problem.tests])) throw new Error('확인 중 프로젝트가 변경되었습니다. 다시 시도하세요.');
        problem.files = plan.files; problem.projectFolders = plan.projectFolders;
        if (plan.referenceCode) problem.referenceCode = plan.referenceCode;
        problem.settings = plan.settings; problem.tests = plan.tests;
        delete problem.projectTreeOrder;
        treeState.folder = target.kind === 'folder' ? path : parentPath(path);
        for (let parent = treeState.folder; parent; parent = parentPath(parent)) treeState.expanded.set(parent, true);
        changed(); render(); ide?.showView('project');
        if (target.id) { showSection('code'); workbench?.selectFile(problem.files.find(f => f.id === target.id)); }
        return true;
      }
      if (projectView) {
        clear(projectView);
        const tree = el('div', 'project-tree');
        projectView.append(tree);
        const folders = () => problem.projectFolders || [];
        const forms = problemLanguage === 'csharp' && problem.externalIde?.enabled && problem.externalIde.csharp?.projectType !== 'console';
        function validateName(name, folder) {
          if (/[\\/]/.test(name)) throw new Error('이름에는 경로 구분자를 사용할 수 없습니다.');
          if (folder && problemLanguage === 'java') {
            name = name.replace(/\./g, '/');
            classSource('java', name + '/PackageCheck.java');
          }
          return name;
        }
        const refresh = (folder, fileId) => {
          treeState.folder = folder;
          for (let path = folder; path; path = parentPath(path)) treeState.expanded.set(path, true);
          changed(); render(); ide.showView('project');
          if (fileId) { showSection('code'); workbench?.selectFile(problem.files.find(f => f.id === fileId)); }
        };
        const updateFileSettings = file => {
          changed();
          projectTreeView?.refreshFileSettings(file.id);
          workbench?.refreshDescription();
          for (const node of (testDockContent || testHost).querySelectorAll?.('.gui-scenario-host') || []) node.refreshGuiScenario?.();
        };
        function openRequiredControls(file) {
          if (!active() || !problem.files.includes(file)) return;
          const previous = document.activeElement;
          const dialog = createDialog('app-settings-dialog add-problem-dialog project-controls-dialog', { label: '필수 컨트롤 설정' });
          const form = el('div', 'add-problem-form'), head = el('header', 'add-problem-head');
          head.append(el('h2', '', '필수 컨트롤 설정'), el('p', 'small-muted', file.path));
          const body = el('div', 'project-controls-body');
          renderRequiredControls(body, problem, file, () => updateFileSettings(file));
          if (body.children[0]) body.children[0].open = true;
          const footer = el('footer', 'row-buttons add-problem-foot');
          const close = () => closeDialog(dialog, previous);
          footer.append(el('p', 'small-muted', '변경 사항은 자동 저장됩니다.'), action('완료', close, 'button primary'));
          form.append(head, body, footer); dialog.append(form);
          dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
          document.body.append(dialog); dialog.showModal();
        }
        const operations = {
          forms,
          fileSettings(target) {
            const file = problem.files.find(item => item.id === target.id);
            if (!file) return null;
            const permissions = projectFilePermissions(file, problem.externalIde?.enabled === true).map(permission => ({
              ...permission,
              hint: permission.disabled ? '외부 IDE 또는 필수 폼 파일의 구조 변경은 허용할 수 없습니다.' : undefined,
              run: () => {
                if (!active() || !problem.files.includes(file)) return;
                const current = projectFilePermissions(file, problem.externalIde?.enabled === true).find(p => p.key === permission.key);
                if (!current || current.disabled) return;
                if (current.key === 'edit') file.readOnly = current.checked;
                else if (current.checked) delete file[current.key];
                else file[current.key] = true;
                updateFileSettings(file);
              }
            }));
            const gui = csharpProject && problem.externalIde.csharp?.projectType !== 'console' && guiForms(problem).some(form => form.file === file);
            return { permissions, ...(gui ? { controls: { label: '필수 컨트롤 설정…', count: file.guiForm?.controls?.length || 0, run: () => openRequiredControls(file) } } : {}) };
          },
          move(target, parent) { return transferProjectItem(target, childPath(parent, target.path.split('/').at(-1))); },
          async create(parent, kind, rawName) {
            const folder = kind.kind === 'folder', name = validateName(rawName, folder), path = childPath(parent, name);
            if (!active()) return;
            if (!validRelativePath(path) || !canAddProjectPath(path, problem.files, folders(), folder) || (folder && [...problem.files.map(f => f.path), ...folders()].some(p => p.toLowerCase().startsWith(path.toLowerCase() + '/')))) throw new Error('사용할 수 없거나 이미 존재하는 경로입니다.');
            if (folder) {
              if (folders().length >= 100) throw new Error('프로젝트 폴더는 100개까지 추가할 수 있습니다.');
              (problem.projectFolders ||= []).push(path); refresh(path); return;
            }
            let added;
            if (kind.kind === 'form') {
              classSource('csharp', path, problem.externalIde.projectName || '');
              const stem = path.slice(0, -3), targets = [path, stem + '.Designer.cs', stem + '.resx'];
              if (problem.files.length + 3 > 100 || targets.some(p => !canAddProjectPath(p, problem.files, folders()))) throw new Error('파일 수 제한 또는 중복 파일 경로를 확인하세요.');
              const form = await api.invoke('workspace:project-template', { title: problem.title, projectName: problem.externalIde.projectName, projectType: 'windows-forms', framework: problem.externalIde.csharp?.framework || 'v4.7.2', formPath: path });
              if (!active()) return;
              added = form.files.map(file => ({ ...file, id: crypto.randomUUID(), readOnly: false }));
            } else {
              const content = kind.kind === 'class' ? classSource(problemLanguage, path, problemLanguage === 'csharp' ? problem.externalIde?.projectName || '' : '') : '';
              added = [{ id: crypto.randomUUID(), path, content, readOnly: false }];
            }
            if (problem.files.length + added.length > 100 || added.some(f => !canAddProjectPath(f.path, problem.files, folders()))) throw new Error('파일 수 제한 또는 중복 파일 경로를 확인하세요.');
            problem.files.push(...added); refresh(parent, added.find(f => f.path === path)?.id);
          },
          async rename(target, rawName) {
            const name = validateName(rawName, target.kind === 'folder');
            const path = childPath(parentPath(target.path), name);
            if (path === target.path) return true;
            return transferProjectItem(target, path);
          },
          copy(target, cut) {
            projectClipboard = { problemId: problem.id, target: { ...target }, cut };
            toast(cut ? '잘라내기: 붙여넣을 위치를 선택하세요.' : '복사했습니다.', 'info');
          },
          canPaste() { return projectClipboard?.problemId === problem.id; },
          async paste(parent) {
            if (!active() || !operations.canPaste()) return;
            const { target, cut } = projectClipboard;
            const current = target.kind === 'file' ? problem.files.find(f => f.id === target.id)?.path : target.path;
            if (!current) throw new Error('원본이 삭제되었습니다.');
            const source = { ...target, path: current };
            if (source.kind === 'folder' && !folders().some(p => p === current || p.startsWith(current + '/')) && !problem.files.some(f => f.path.startsWith(current + '/'))) throw new Error('원본 폴더가 삭제되었습니다.');
            const path = childPath(parent, current.split('/').at(-1));
            if (cut) {
              if (path === current || await transferProjectItem(source, path)) projectClipboard = null;
              return;
            }
            planProjectTransfer(problem.files, folders(), source, path, true);
            await flushWorkspace(); if (!active()) return;
            const plan = planProjectTransfer(problem.files, folders(), source, path, !cut);
            if (plan.remainingFiles.length + plan.mappedFiles.length > 100 || plan.remainingFolders.length + plan.mappedFolders.length > 100) throw new Error('프로젝트 항목 수 제한을 초과했습니다.');
            const added = plan.mappedFiles.map(f => {
              if (cut) return f;
              const id = crypto.randomUUID();
              if (problem.referenceCode && Object.hasOwn(problem.referenceCode, f.id)) problem.referenceCode[id] = problem.referenceCode[f.id];
              return { ...f, id };
            });
            problem.files = [...plan.remainingFiles, ...added]; problem.projectFolders = [...plan.remainingFolders, ...plan.mappedFolders];
            refresh(parent, source.kind === 'file' ? added[0]?.id : undefined);
          },
          async remove(target) {
            const source = collectProjectItems(problem.files, folders(), target);
            if (!await confirmAction('항목을 삭제할까요?', '삭제', { detail: target.path + ' · 하위 파일 및 완성 코드도 삭제됩니다.', warning: true }) || !active()) return;
            await flushWorkspace(); if (!active()) return;
            problem.files = problem.files.filter(f => !source.files.some(item => item.id === f.id));
            problem.projectFolders = folders().filter(p => !source.folders.includes(p));
            for (const f of source.files) if (problem.referenceCode) delete problem.referenceCode[f.id];
            refresh(parentPath(target.path));
          }
        };
        projectTreeView = createProjectTree(tree, { title: problem.externalIde?.projectName || problem.title, language: problemLanguage, files: problem.files, folders: folders(),
          selectedFolder: treeState.folder, folderOpen: treeState.expanded, onFolder: path => { treeState.folder = path; }, onFile: openProjectFile, operations });
      }
      if (!ide) {
        sourceActions.append(action('파일 추가', async () => {
          const example = csharpProject ? 'Form2.cs' : starter?.helper || '';
          const name = await askSourcePath('파일 추가', example); if (!name || !active()) return;
          if (problem.files.length >= 100 || !canAddProjectPath(name, problem.files, problem.projectFolders || [])) { toast('파일 수 제한 또는 중복 파일 경로를 확인하세요.', 'error'); return; }
          problem.files.push({ id: crypto.randomUUID(), path: name, content: '', readOnly: false }); changed(); render();
        }, 'button subtle', 'plus'));
        const sourceHeader = el('div','source-files-header');
        sourceHeader.append(el('strong','','소스 파일 '+problem.files.length+'개'),sourceActions);
        fileDetails.append(sourceHeader,el('p','small-muted','파일별 학생 권한과 필수 컨트롤을 설정합니다. 파일 이름을 누르면 시작 코드가 열립니다.'));
        const sourceList = el('div','source-file-list'), sourceRows = [];
        const sourceSearch = labeled('소스 파일 검색'); sourceSearch.input.type = 'search'; sourceSearch.input.placeholder = '파일 이름 또는 경로';
        const sourceCount = el('p', 'small-muted phase3-file-count'); sourceCount.setAttribute('role', 'status');
        const filterSourceFiles = () => {
          const query = sourceSearch.input.value.trim().toLowerCase(); let visible = 0;
          for (const [file, row] of sourceRows) { row.hidden = !file.path.toLowerCase().includes(query); if (!row.hidden) visible++; }
          sourceCount.textContent = query ? `${visible}/${sourceRows.length}개 표시${visible ? '' : ' · 검색 결과 없음'}` : `${sourceRows.length}개 파일`;
        };
        sourceSearch.input.addEventListener('input', filterSourceFiles);
        if (problem.files.length > 1) fileDetails.append(sourceSearch.wrap, sourceCount);
        fileDetails.append(sourceList);
        for (const file of problem.files) {
          const row = el('article', 'source-properties source-file-card');
          const open = action(file.path, () => { showSection('code'); workbench?.selectFile(file); }, 'button subtle compact source-name', 'file');
          open.title = '시작 코드 탭에서 열기';
          const identity = el('div', 'source-identity'), controls = el('div', 'row-buttons source-controls');
          open.title = `${file.path} · 시작 코드 탭에서 열기`;
          identity.append(open, el('span', `source-flag ${file.readOnly ? 'locked' : ''}`, file.readOnly ? '읽기 전용' : '학생 수정 가능'));
          controls.append(
            action('이름 변경', async () => { const name = await askSourcePath('이름 변경', file.path); if (!name || name === file.path) return; try { await transferProjectItem({ kind: 'file', id: file.id, path: file.path }, name); } catch (error) { showError(error); } }, 'button subtle compact'),
            action('파일 삭제', async () => { if (!await confirmAction('코드 파일을 삭제할까요?', '파일 삭제', { detail: `${file.path}\n저장 이력에서 복원할 수 있습니다.`, warning: true }) || !active() || !problem.files.includes(file)) return; await flushWorkspace(); if (!active() || !problem.files.includes(file)) return;
              problem.files = problem.files.filter(f => f.id !== file.id);
              if (problem.referenceCode) delete problem.referenceCode[file.id];
              changed(); render(); }, 'button subtle compact danger-text'));
          const permissions = el('div', 'source-permissions');
          permissions.append(el('span','source-permissions-label','학생 권한'));
          for (const [key, label] of [['edit','내용 수정'],['allowStudentDelete', '파일 삭제'], ['allowStudentRename', '이름 변경']]) {
            const field = el('label', 'source-permission'), input = el('input');
            input.type = 'checkbox'; input.checked = key === 'edit' ? !file.readOnly : file[key] === true;
            input.disabled = key !== 'edit' && (problem.externalIde?.enabled === true || !!file.guiForm);
            input.title = input.disabled ? '외부 IDE 또는 필수 폼 파일의 구조 변경은 여기서 허용할 수 없습니다.' : label;
            input.setAttribute('aria-label', '학생 '+label+' 허용');
            input.addEventListener('change', () => { if (key === 'edit') file.readOnly = !input.checked; else if (input.checked) file[key] = true; else delete file[key]; changed(); render(); });
            field.append(input, el('span', '', ' ' + label)); permissions.append(field);
          }
          const header = el('div','source-file-header'); header.append(identity,controls);
          row.append(header, permissions);
          sourceList.append(row); sourceRows.push([file, row]);
          if (csharpProject && problem.externalIde.csharp?.projectType !== 'console') renderRequiredControls(row, problem, file, () => { changed(); workbench?.refreshDescription(); for (const node of (testDockContent || testHost).querySelectorAll?.('.gui-scenario-host') || []) node.refreshGuiScenario?.(); });
        }
        filterSourceFiles();
      }
      const stdin = labeled('표준 입력', '', true), output = el('pre', 'terminal', '[실행] 또는 [정답 확인]을 누르세요.');
      stdin.input.className = 'stdin';
      let running = false, runSource = 'files';
      const execute = async mode => {
        if (running || teacherRun?.running) return;
        runSource = 'files';
        showSection('code');
        if (mode === 'run' && teacherRun) { ide?.showPanelTab('console'); return teacherRun.run(); }
        if (running) return; running = true;
        ide?.refreshCommandAvailability?.();
        ide?.showPanelTab('console');
        output.hidden = false;
        output.textContent = '실행 중…';
        if (mode === 'run') ide?.setRunActive(true);
        try {
          await flushWorkspace();
          const result = await api.invoke('workspace:execute', { lessonId: lesson.id, problemId: problem.id, mode, input: stdin.input.value });
          if (activeProblem === problem.id) workbench?.setDiagnostics(result);
          output.textContent = mode === 'check' && problem.externalIde?.enabled ? describeResult(result, { title: '모든 테스트 · ', teacher: true }) : mode === 'check' ? describeCheck(result, problem.tests || [], { teacher: true, language: problemLanguage }) : formatError(result);
        } finally { if (mode === 'run') ide?.setRunActive(false); running = false; ide?.refreshCommandAvailability?.(); }
      };
      runners.run = () => execute('run'); runners.check = () => execute('check');
      runners.isBusy = () => running || !!teacherRun?.running;
      ide?.refreshCommandAvailability?.();
      let referenceFiles = [], referenceActiveId = null, paintReferenceState = () => {};
      const syncReferenceFromStarter = () => {
        if (!referenceBench) return;
        for (const file of problem.files) {
          const stored = problem.referenceCode && Object.hasOwn(problem.referenceCode, file.id) ? problem.referenceCode[file.id] : null;
          if (stored !== null && stored !== file.content) continue;
          referenceBench.setFileContent(file.id, file.content);
        }
        paintReferenceState();
      };
      workbench = createCodeWorkbench(monaco, codeHost, { problem, workspaceId: w.id, editable: true, shell: ide, fixedDescription: false, hideDescription: !!ide,
        javaLsp, csharpLsp, libraries: (w.libraries || []).filter(lib => problem.libraryIds?.includes(lib.id)),
        nugetPackages: problem.nugetPackages || [], csharpTargetFramework: problem.externalIde?.csharp?.framework,
        showEditor: () => showSection('code'),
        isJavaAnalysisVisible: () => !ide || authoringSection === 'code',
        language: problem.settings.language || lesson.settings.language || w.settings.language || 'java',
        dynamicTabs: !!projectView, onFileSelected: file => projectTreeView?.select(file?.id),
        onChange: () => { changed(); syncReferenceFromStarter(); }, onSave: flushWorkspace,
        onRun: () => execute('run'), onCheck: () => execute('check'), onStop: () => teacherRun?.running ? teacherRun.stop() : api.invoke('workspace:stop') });
      if (problem.externalIde?.enabled && workbench?.toolbar) workbench.toolbar.append(action('IDE 실행', async () => { await flushWorkspace(); const result = await api.invoke('workspace:external-ide', { lessonId: lesson.id, problemId: problem.id }); if (result) toast('IDE 프로젝트를 열었습니다.', 'success'); }, 'button subtle compact', 'play'));
      if (ide) {
        const consoleView = ide.clearPanel('console');
        // Use the same console and execution adapter as the student.
        {
          teacherRun?.dispose();
          const ids = { lessonId: lesson.id, problemId: problem.id };
          teacherRun = createRunConsole(consoleView, createProblemRunApi(api, {
            language: problemLanguage, external: !!problem.externalIde?.enabled, externalConsole: problem.externalIde?.csharp?.projectType === 'console',
            payload: () => ({ ...ids, source: runSource }),
            batch: async input => {
              const reference = runSource === 'reference';
              const result = await api.invoke('workspace:execute', { ...ids, mode: reference ? 'run-reference' : 'run', input, interactiveGui: reference });
              if (activeProblem === problem.id) (reference ? referenceBench : workbench)?.setDiagnostics(result);
              return result;
            },
            stopBatch: () => api.invoke('workspace:stop')
          }), {
            language: problemLanguage,
            canRun: () => !running,
            beforeRun: async () => { output.hidden = true; await flushWorkspace(); },
            sourceContext: () => {
              const reference = runSource === 'reference';
              return { files: reference ? referenceFiles : problem.files, reveal: (file, line, column) => {
                if (activeProblem !== problem.id) return;
                if (reference) { showSection('tests'); referenceBench?.reveal(file, line, column); }
                else { showSection('code'); workbench?.reveal(file, line, column); }
              } };
            },
            onDiagnostics: (items, { runtime }) => {
              const bench = runSource === 'reference' ? referenceBench : workbench;
              if (!runtime) bench?.showDiagnostics(items);
              const view = ide.clearPanel('diagnostics');
              const reference = runSource === 'reference';
              renderDiagnosticsList(view, items, (file, line, column) => {
                if (reference) { showSection('tests'); referenceBench?.reveal(file, line, column); }
                else { showSection('code'); workbench?.reveal(file, line, column); }
              }, { runtime });
              if (items.length && !runtime) ide.showPanelTab('diagnostics');
            },
            onActiveChange: active => { ide.setRunActive(active); ide.refreshCommandAvailability?.(); },
            onStatus: (text, tone) => ide.setStatus('run', text, { tone })
          });
          output.classList.add('run-check-output');
          output.hidden = true;
          consoleView.append(output);
        }
      } else host.append(stdin.wrap, output);
      if (['java', 'csharp'].includes(problemLanguage)) {
        const dependencies = el('section', 'source-dependencies');
        const libraryActions = el('div', 'row-buttons source-actions');
        const linked = (w.libraries || []).filter(lib => problem.libraryIds?.includes(lib.id));
        dependencies.append(el('h4', '', '외부 라이브러리'), el('p', 'small-muted', `이 문제에 연결된 라이브러리 ${linked.length}개 · 다른 문제의 연결은 유지됩니다.`), libraryActions);
        if (!linked.length) dependencies.append(el('p', 'small-muted', '연결된 라이브러리가 없습니다.'));
        for (const lib of linked) {
          const row = el('div', 'source-properties phase3-library-row');
          row.append(el('strong', '', lib.name), el('span', 'small-muted', lib.purpose === 'junit' ? 'JUnit' : problemLanguage === 'java' ? 'JAR' : 'DLL'), action('연결 해제', async () => {
            if (!await confirmAction('이 문제에서 라이브러리 연결을 해제할까요?', '연결 해제', { detail: `${lib.name}\n워크스페이스의 라이브러리 파일과 다른 문제의 연결은 유지됩니다.` }) || !active() || !problem.libraryIds?.includes(lib.id)) return;
            problem.libraryIds = problem.libraryIds.filter(id => id !== lib.id); changed(); render();
          }, 'button subtle compact'));
          dependencies.append(row);
        }
        const dependencyHost = ide ? cardIn(groups.project, '라이브러리 및 패키지', '이 문제의 빌드·실행에 필요한 의존성을 관리합니다.') : fileDetails;
        dependencyHost.append(dependencies);
        if (problemLanguage === 'java') libraryActions.append(action('JAR 연결', async () => { await flushWorkspace(); const saved = await api.invoke('workspace:library', { problemId: problem.id }); if (saved) { state = saved; generation++; savedReadinessEpoch = ++readinessEpoch; render(); } }, 'button subtle'),
          action('JUnit JAR 연결', async () => { await flushWorkspace(); const saved = await api.invoke('workspace:library', { problemId: problem.id, purpose: 'junit' }); if (saved) { state = saved; generation++; savedReadinessEpoch = ++readinessEpoch; render(); } }, 'button subtle'));
        if (problemLanguage === 'csharp') {
          libraryActions.append(action('DLL 연결', async () => { await flushWorkspace(); const saved = await api.invoke('workspace:library', { problemId: problem.id, kind: 'dll' }); if (saved) { state = saved; generation++; savedReadinessEpoch = ++readinessEpoch; render(); } }, 'button subtle'));
          const packages = el('section', 'source-dependencies');
          const toolbar = el('div', 'row-buttons source-actions');
          const addPackage = action('NuGet 패키지 추가', async () => {
            const pkg = await chooseNugetPackage(problem.nugetPackages || []);
            if (!pkg || !dependencyHost.isConnected) return;
            problem.nugetPackages ||= [];
            if (problem.nugetPackages.some(item => item.id.toLowerCase() === pkg.id.toLowerCase())) {
              toast('이미 추가한 NuGet 패키지입니다.', 'info'); return;
            }
            if (problem.nugetPackages.length >= 30) { toast('문제당 NuGet 패키지는 30개까지만 추가할 수 있습니다.', 'error'); return; }
            problem.nugetPackages.push(pkg); changed(); render();
          }, 'button subtle', 'plus');
          addPackage.disabled = (problem.nugetPackages || []).length >= 30;
          toolbar.append(addPackage);
          packages.append(el('h4', '', 'NuGet 패키지'), el('p', 'small-muted', '온라인에서 패키지를 검색하거나 ID와 버전을 직접 입력할 수 있습니다.'), toolbar);
          if (!(problem.nugetPackages || []).length) packages.append(el('p', 'small-muted', '추가된 패키지가 없습니다.'));
          for (const [index, pkg] of (problem.nugetPackages || []).entries()) {
            const row = el('div', 'source-properties nuget-package-row');
            const identity = el('div', 'nuget-package-identity');
            identity.append(el('strong', '', pkg.id), el('span', 'small-muted', pkg.version));
            row.append(identity, action('제거', () => {
              problem.nugetPackages.splice(index, 1);
              if (!problem.nugetPackages.length) delete problem.nugetPackages;
              changed(); render();
            }, 'button subtle compact danger-text'));
            packages.append(row);
          }
          dependencyHost.append(packages);
        }
      }
      if (!ide) host.prepend(action('학생 화면으로 미리보기', () => previewCurrent(problem.id), 'button primary'));
      // Grading and run policy for this problem. Empty fields inherit the lesson and workspace.
      const properties = cardIn(groups.grading, '채점 설정', '비워 둔 항목은 수업·워크스페이스 설정을 그대로 따릅니다.');
      const policy = el('div', 'authoring-policy'); properties.append(policy);
      let advancedHost;
      if (ide) {
        const advancedCard = cardIn(groups.advanced, '실행 및 상세 채점 조건', '상위 설정을 따르는 경우 변경할 필요가 없습니다.');
        advancedHost = el('div', 'authoring-policy'); advancedCard.append(advancedHost);
      }
      authoringPolicy(policy, problem, { ...w.settings, ...lesson.settings }, changed, problemLanguage, { advancedHost });
      renderExternalIdeOptions(groups.project, problem, { language: problemLanguage, changed, rerender: render,
        preview: async () => { await flushWorkspace(); return api.invoke('workspace:external-ide', { lessonId: lesson.id, problemId: problem.id }); } });
      const tests = el('section', 'test-grid'), addTests = el('div', 'row-buttons');
      const external = !!problem.externalIde?.enabled;
      const internalSwing = !external && problemLanguage === 'java' && problem.externalIde?.java?.projectType === 'swing';
      const gradingHost = ide ? testHost : el('section', 'teacher-tests-studio embedded');
      if (!ide) host.append(gradingHost);
      const testsPane = el('div', 'teacher-form teacher-tests reference-tests');
      const rememberReference = file => {
        const starter = problem.files.find(item => item.id === file.id);
        const same = !starter || file.content === starter.content;
        const had = !!(problem.referenceCode && Object.hasOwn(problem.referenceCode, file.id));
        if (same) {
          if (!had) return;
          delete problem.referenceCode[file.id];
          if (!Object.keys(problem.referenceCode).length) delete problem.referenceCode;
        } else if (!had || problem.referenceCode[file.id] !== file.content) {
          (problem.referenceCode ||= {})[file.id] = file.content;
        } else return;
        changed();
      };
      if (problem.files.length && monaco?.editor?.create) {
        referenceFiles = problem.files.map(file => ({ id: file.id, path: file.path, readOnly: false, content: referenceSource(problem, file) }));
        const studio = el('section', 'reference-studio');
        const head = el('header', 'reference-head');
        const note = el('p', 'small-muted reference-note', '');
        const tabStrip = el('div', 'ide-tabstrip');
        const breadcrumb = el('div', 'ide-breadcrumb');
        const reset = action('시작 코드로 되돌리기', async () => {
          const dirty = referenceFiles.filter(file => file.content !== problem.files.find(item => item.id === file.id)?.content);
          if (!dirty.length) return;
          if (!await confirmAction('완성 코드를 시작 코드와 같게 되돌릴까요?', '시작 코드로 되돌리기', {
            detail: `${dirty.map(file => file.path).join(', ')}\n고친 내용은 이 문제의 완성 코드에서만 지워집니다.`, warning: true
          })) return;
          for (const file of dirty) referenceBench?.setFileContent(file.id, problem.files.find(item => item.id === file.id)?.content ?? '');
          if (problem.referenceCode) {
            for (const file of dirty) delete problem.referenceCode[file.id];
            if (!Object.keys(problem.referenceCode).length) delete problem.referenceCode;
          }
          changed(); paintReferenceState();
        }, 'button subtle compact');
        head.append(el('h2', '', '완성 코드'), note, reset);
        studio.append(head, tabStrip, breadcrumb);
        paintReferenceState = () => {
          let dirty = 0;
          for (const file of referenceFiles) {
            const custom = file.content !== (problem.files.find(item => item.id === file.id)?.content ?? '');
            if (custom) dirty += 1;
            for (const tab of tabStrip.querySelectorAll?.('[data-file-id]') || []) if (tab.dataset.fileId === file.id && tab.className.includes('file-tab-wrap')) tab.classList.toggle('is-dirty', custom);
          }
          const active = referenceFiles.find(file => file.id === referenceActiveId) || referenceFiles[0];
          const same = !active || active.content === (problem.files.find(item => item.id === active.id)?.content ?? '');
          note.textContent = !active ? '' : same
            ? `${active.path} · 시작 코드가 채워져 있습니다. 여기서 정답으로 고치세요. 학생에게는 보이지 않습니다.`
            : `${active.path} · 시작 코드에서 수정됨 · 학생에게는 보이지 않습니다.`;
          note.title = note.textContent;
          reset.disabled = dirty === 0;
        };
        gradingHost.append(studio);
        const runReference = async mode => {
          if (running || teacherRun?.running) return;
          runSource = 'reference';
          showSection('tests');
          ide?.showPanelTab('console');
          if (mode === 'run-reference' && teacherRun) return teacherRun.run();
          if (running) return;
          running = true;
          ide?.refreshCommandAvailability?.();
          output.hidden = false;
          output.textContent = mode === 'check-reference' ? '채점 중…' : '실행 중…';
          if (mode === 'run-reference') ide?.setRunActive(true);
          try {
            await flushWorkspace();
            const result = await api.invoke('workspace:execute', { lessonId: lesson.id, problemId: problem.id, mode, input: stdin.input.value, interactiveGui: mode === 'run-reference' });
            if (activeProblem === problem.id) referenceBench?.setDiagnostics(result);
            output.textContent = mode === 'check-reference'
              ? external ? describeResult(result, { teacher: true }) : describeCheck(result, problem.tests || [], { teacher: true, language: problemLanguage })
              : formatError(result);
          } finally { if (mode === 'run-reference') ide?.setRunActive(false); running = false; ide?.refreshCommandAvailability?.(); }
        };
        referenceBench = createCodeWorkbench(monaco, studio, {
          problem: { id: `${problem.id}:reference`, title: '완성 코드', description: '', files: referenceFiles },
          workspaceId: w.id, language: problemLanguage, editable: true, hideDescription: true,
          javaLsp, csharpLsp, libraries: (w.libraries || []).filter(lib => problem.libraryIds?.includes(lib.id)),
          nugetPackages: problem.nugetPackages || [], csharpTargetFramework: problem.externalIde?.csharp?.framework,
          shell: { tabStrip, breadcrumb, setStatus() {}, showPanelTab: id => ide?.showPanelTab(id), openPalette: () => ide?.openPalette?.() },
          showEditor: () => showSection('tests'),
          isJavaAnalysisVisible: () => !ide || authoringSection === 'tests',
          dynamicTabs: !!projectView,
          onFileSelected: file => { referenceActiveId = file?.id; paintReferenceState(); if (authoringSection === 'tests') projectTreeView?.select(file?.id); },
          onChange: file => { rememberReference(file); paintReferenceState(); },
          onSave: flushWorkspace,
          onRun: () => runReference('run-reference'),
          onCheck: () => runReference('check-reference'),
          onStop: () => teacherRun?.running ? teacherRun.stop() : api.invoke('workspace:stop'),
          runLabel: '실행', checkLabel: '완성 코드 채점'
        });
        referenceActiveId = referenceFiles.find(file => file.id === referenceActiveId)?.id || referenceFiles[0]?.id || null;
        paintReferenceState();
        if (authoringSection === 'tests') referenceBench.editor.layout?.();
        syncProjectSelection();
        if (!ide) gradingHost.append(testsSplit(gradingHost));
      }
      if (external && !problem.files.length) {
        const setup = el('section', 'reference-studio reference-setup');
        setup.append(el('h2', '', '완성 코드'), el('p', 'small-muted', '먼저 시작 파일을 준비하면 교사용 완성 코드를 별도로 작성할 수 있습니다. 자동 생성되는 기본 파일을 시작 코드로 가져옵니다.'));
        const initialize = action('기본 소스 파일 가져오기', async () => {
          if (!await confirmAction('기본 소스 파일을 시작 코드에 추가할까요?', '기본 파일 추가', { detail: '기본 파일만 학생용 시작 코드에 추가합니다. 이후 작성하는 완성 코드는 학생에게 배포되지 않습니다.' })) return;
          const session = generation;
          await flushWorkspace();
          const files = await api.invoke('workspace:external-starter-files', { workspaceId: w.id, lessonId: lesson.id, problemId: problem.id });
          if (generation !== session || state.workspace !== w || !lesson.problems.includes(problem) || problem.files.length) return;
          problem.files.push(...files.map(file => ({ ...file, id: crypto.randomUUID(), readOnly: false })));
          changed(); render();
        }, 'button primary', 'plus');
        setup.append(initialize); gradingHost.append(setup);
      }
      // What the grading looks like at a glance.
      const allTests = problem.tests || [];
      const summary = el('div', 'test-summary'), summaryValues = new Map();
      for (const label of ['테스트', '테스트 배점 합계', '필수']) {
        const item = el('div', `test-summary-item ${label === '테스트' && !allTests.length ? 'warn' : ''}`), value = el('strong');
        item.append(value, el('span', 'small-muted', label)); summaryValues.set(label, value); summary.append(item);
      }
      const refreshTestSummary = () => {
        summaryValues.get('테스트').textContent = String(allTests.length);
        summaryValues.get('테스트 배점 합계').textContent = String(allTests.reduce((sum, t) => sum + (Number(t.weight) || 0), 0));
        summaryValues.get('필수').textContent = String(allTests.filter(t => t.required).length);
      };
      refreshTestSummary();
      if (problem.deferredGrading) summary.append(el('p', 'warning-note', '추후 채점 모드: 학생에게 테스트를 배포하지 않습니다. 제출을 받은 뒤 테스트를 추가하고 현재 문제 기준으로 재채점하세요.'));
      else if (!allTests.length) summary.append(el('p', 'warning-note', '채점 테스트가 하나 이상 있어야 배포할 수 있습니다.'));
      const modeLabel = el('label', 'teacher-test-mode'); modeLabel.append(el('span', '', '평가 운영 모드'));
      const assessmentMode = el('select');
      for (const [value, label] of [['learning', '학습 · 전체 공개'], ['assignment', '과제 · 공개/비공개 분리'], ['assessment', '평가 · 교사 공식 채점 전용']]) {
        const option = el('option', '', label); option.value = value; assessmentMode.append(option);
      }
      assessmentMode.value = problem.assessmentMode || 'learning';
      assessmentMode.addEventListener('change', () => {
        const value = assessmentMode.value;
        if (value === 'learning') delete problem.assessmentMode; else problem.assessmentMode = value;
        if (value !== 'assessment') delete problem.requireIdentityConfirmation;
        problem.gradingVersion = (problem.gradingVersion || 1) + 1; changed(); render();
      });
      modeLabel.append(assessmentMode);
      const modeDescriptions = {
        learning: '수업 중 연습에 적합합니다. 공개된 테스트로 학생이 직접 정답을 확인할 수 있습니다.',
        assignment: '과제에 적합합니다. 학생은 공개 테스트로 연습하고, 교사는 비공개 테스트를 포함한 전체 테스트로 공식 채점합니다.',
        assessment: '시험에 적합합니다. 학생에게 채점 테스트와 AI 사용 설정을 배포하지 않고, 제출 후 교사가 공식 채점합니다.'
      };
      const modeExplanation = el('p', 'teacher-mode-description', modeDescriptions[assessmentMode.value] || modeDescriptions.learning);
      const modeGuide = el('details', 'teacher-test-guide');
      modeGuide.append(el('summary', '', '평가 운영 모드 비교'));
      for (const [title, key] of [['학습', 'learning'], ['과제', 'assignment'], ['평가', 'assessment']]) {
        const item = el('div', 'teacher-mode-guide-row');
        item.append(el('strong', '', title), el('p', 'small-muted', modeDescriptions[key])); modeGuide.append(item);
      }
      if (problem.assessmentMode === 'assessment') summary.append(el('p', 'warning-note', '학생에게 테스트와 AI 사용 설정을 배포하지 않습니다. 제출을 교사 원본으로 채점합니다. 추후 채점 체크는 해제하세요.'));
      else if (problem.assessmentMode === 'assignment') summary.append(el('p', 'small-muted', '공개 테스트 결과는 연습용이며 공식 점수는 교사가 전체 테스트로 재채점합니다.'));
      else if (allTests.some(test => test.officialOnly)) summary.append(el('p', 'warning-note', '비공개 테스트를 공개하려면 직접 공개 범위를 변경하거나 과제 모드를 선택하세요.'));
      const identityOption = el('div', '');
      if (problem.assessmentMode === 'assessment') {
        const identityLabel=el('label',''), identityCheck=el('input'); identityCheck.type='checkbox'; identityCheck.checked=problem.requireIdentityConfirmation===true;
        identityLabel.append(identityCheck,' 공식 성적 반영 전에 교사 본인 확인 필요 (선택)');
        identityCheck.addEventListener('change',()=>{if(identityCheck.checked)problem.requireIdentityConfirmation=true;else delete problem.requireIdentityConfirmation;changed();});
        identityOption.append(identityLabel,el('p','small-muted','기본값은 사용 안 함입니다. 켜면 학생은 평소처럼 제출하고, 교사는 학생 관리에서 본인과 서명 키를 확인합니다. 서명은 코드 작성자를 증명하지 않습니다.'));
      }
      const deferLabel = el('label', 'teacher-test-defer');
      const deferCheck = el('input'); deferCheck.type = 'checkbox'; deferCheck.checked = problem.deferredGrading === true;
      deferLabel.append(deferCheck, ' 테스트 없이 학생에게 소스 코드 수집 후 나중에 채점');
      deferCheck.addEventListener('change', async () => {
        const enabled = deferCheck.checked;
        deferCheck.disabled = true;
        try {
          if (enabled && !await confirmAction('추후 채점 모드를 사용할까요?', '추후 채점 사용', { detail: '학생은 정답 확인을 할 수 없으며 소스 코드만 제출합니다. 기존 테스트는 교사 원본에만 남고 학생에게 배포되지 않습니다. 제출 후 현재 문제 기준으로 재채점해야 합니다.', warning: true })) { deferCheck.checked = false; return; }
          if (state?.workspace !== w || !lesson.problems.includes(problem)) return;
          if (enabled) problem.deferredGrading = true; else delete problem.deferredGrading;
          problem.gradingVersion = (problem.gradingVersion || 1) + 1; changed(); render();
        } finally { deferCheck.disabled = false; }
      });
      const expandAll = action(allTests.every(t => testIsOpen(t, allTests.length)) ? '모두 접기' : '모두 펼치기', () => {
        const close = allTests.every(t => testIsOpen(t, allTests.length));
        for (const t of allTests) {
          if (close) { openTests.delete(t.id); closedTests.add(t.id); } else { closedTests.delete(t.id); openTests.add(t.id); }
          const row = testRows.get(t.id); if (row) row.open = !close;
        }
        expandAll.textContent = close ? '모두 펼치기' : '모두 접기';
      }, 'button subtle compact');
      expandAll.hidden = !allTests.length;
      // Toolbar: add buttons on the left, fold/unfold on the right; the cards follow.
      const toolbar = el('div', 'test-toolbar');
      toolbar.append(addTests, expandAll);
      const testSettings = el('details', 'teacher-test-settings');
      testSettings.open = true;
      const modeText = { learning: '학습', assignment: '과제', assessment: '평가' }[problem.assessmentMode || 'learning'];
      testSettings.append(el('summary', '', `평가 운영 설정 · ${modeText}${problem.deferredGrading ? ' · 추후 채점' : ''}`), modeLabel, modeExplanation, modeGuide, ...(problem.assessmentMode === 'assessment' ? [identityOption] : []), deferLabel, el('p', 'small-muted', '추후 채점은 평가 운영 모드와 별도 설정입니다. 테스트를 배포하지 않고 코드만 수집할 때 사용하세요.'));
      testsPane.append(el('h2', '', '채점 테스트'), el('p', 'small-muted teacher-tests-intro', '완성 코드로 테스트를 검증하고, 학생에게 제공할 채점 방식을 설정하세요.'), testSettings, el('h3', 'teacher-test-list-title', '테스트 목록'), summary, toolbar, tests);
      if (ide) testDockContent.append(testsPane); else gradingHost.append(testsPane);
      if (!allTests.length) tests.append(el('p', 'empty-message muted test-empty', '아직 채점 테스트가 없습니다. 위의 버튼으로 테스트를 추가하세요.'));
      const canAddTest = () => { if ((problem.tests || []).length < 100) return true; toast('문제당 테스트는 100개까지 추가할 수 있습니다.', 'error'); return false; };
      // A new card opens below the fold: bring it into view, ready to fill in.
      const showNewTest = id => {
        changed(); render();
        const card = testRows.get(id);
        card?.scrollIntoView?.({ block: 'start' });
        card?.querySelector?.('textarea, select, input')?.focus?.({ preventScroll: true });
      };
      addTests.append(action('콘솔 테스트 추가', () => {
        if (!canAddTest()) return;
        const id = crypto.randomUUID(); openTests.add(id);
        (problem.tests ||= []).push({ id, type: 'console', input: '', expectedOutput: '', weight: 1, required: true });
        problem.gradingVersion = (problem.gradingVersion || 1) + 1; showNewTest(id);
      }, 'button primary', 'plus'));
      const usesDb = external && ['mysql', 'mssql'].includes(problem.externalIde.database?.engine);
      if ((external || internalSwing) && !(problemLanguage === 'csharp' && problem.externalIde?.csharp?.projectType === 'console') && !(problemLanguage === 'java' && problem.externalIde?.java?.projectType === 'console')) {
        // C6: GUI scenarios open the student's form and drive it by control name.
        addTests.append(action('화면 테스트 추가', () => {
          if (!canAddTest()) return;
          const id = crypto.randomUUID(); openTests.add(id);
          const selectedForm = problemLanguage === 'csharp' ? guiForms(problem)[0] : null;
          if (selectedForm && !selectedForm.file.guiForm) selectedForm.file.guiForm = { className: selectedForm.className, controls: [] };
          (problem.tests ||= []).push({ id, type: 'gui', form: problemLanguage === 'csharp' ? (selectedForm?.className || '') : problem.externalIde?.java?.projectType === 'swing' && problem.files.some(file => file.path === 'ui/MainFrame.java') ? 'ui.MainFrame' : '',
            steps: [{ action: 'set', target: '', value: '' }, { action: 'click', target: '', value: '' }, { action: 'message', target: '', value: '' }], weight: 1, required: true });
          problem.gradingVersion = (problem.gradingVersion || 1) + 1; showNewTest(id);
        }, 'button', 'plus'));
        const guide = el('details', 'teacher-test-guide'); guide.append(el('summary', '', '화면 테스트 안내'), el('p', 'small-muted', internalSwing ? 'ClassTime에서 Java 화면 앱을 실행하고 콘솔·화면 테스트로 채점합니다. 화면 테스트는 별도의 숨겨진 데스크톱에서 실행됩니다.' : `외부 IDE 문제는 콘솔 테스트(표준 입력 → 출력)와 화면 테스트(폼을 열어 입력·클릭·확인)로 채점합니다.${usesDb ? ' 테스트마다 DB를 정의대로 다시 만든 뒤 실행하고, "DB 검사 쿼리" 결과도 비교합니다.' : ''} 완성 코드 채점은 왼쪽에 작성한 교사 전용 소스로 실행합니다. 외부 IDE에서 편집한 교사 미리보기 프로젝트는 기존 [정답 확인]으로 별도 채점할 수 있습니다.`));
        tests.append(guide);
      }
      function addTest(type, fields, problemType) {
        if (!canAddTest()) return;
        const id = crypto.randomUUID(); openTests.add(id);
        (problem.tests ||= []).push({ id, type, weight: 1, required: true, ...fields });
        problem.type = problemType; problem.gradingVersion = (problem.gradingVersion || 1) + 1; showNewTest(id);
      }
      if (!external && !internalSwing && starter && !['c', 'cpp'].includes(problemLanguage)) {
        const python = problemLanguage === 'python';
        addTests.append(action(python ? '함수 테스트 추가' : '메서드 테스트 추가', () => addTest('method', {
          className: python ? 'main' : problemLanguage === 'csharp' ? 'Program' : 'Main',
          methodName: 'solve', arguments: [], expected: null, isStatic: true, expectedException: ''
        }, 'method'), 'button', 'plus'));
        if (python) addTests.append(action('unittest 테스트 추가', () => addTest('unittest', {
          source: 'import unittest\n\n\nclass MainTest(unittest.TestCase):\n    def test_solution(self):\n        self.fail("테스트를 작성하세요.")\n'
        }, 'class'), 'button', 'plus'));
        if (problemLanguage === 'java') addTests.append(action('클래스/JUnit 테스트 추가', () => addTest('junit', {
          className: 'MainTest', source: 'import org.junit.jupiter.api.Test;\nimport static org.junit.jupiter.api.Assertions.*;\npublic class MainTest {\n    @Test void test() {\n        // 생성자·메서드·객체 상태를 검사하세요.\n        fail("테스트를 작성하세요.");\n    }\n}\n'
        }, 'class'), 'button', 'plus'));
      }
      if (allTests.length >= 100) { for (const button of addTests.children) button.disabled = true; toolbar.append(el('p', 'small-muted', '테스트 100개 제한에 도달했습니다.')); }
      for (const [index, test] of (problem.tests || []).entries()) {
        const box = el('details', 'test-card test-item'), head = el('summary', 'test-item-summary', describeTest(test, index));
        testRows.set(test.id, box);
        box.open = testIsOpen(test, allTests.length);
        box.addEventListener('toggle', () => {
          if (box.open) { closedTests.delete(test.id); openTests.add(test.id); } else { openTests.delete(test.id); closedTests.add(test.id); }
          expandAll.textContent = allTests.every(t => testIsOpen(t, allTests.length)) ? '모두 접기' : '모두 펼치기';
        });
        // Any edit inside the card refreshes its one-line summary.
        box.addEventListener('input', () => { head.textContent = describeTest(test, index); });
        box.addEventListener('change', () => { head.textContent = describeTest(test, index); });
        const body = el('div', 'test-item-body'), io = el('div', 'test-io');
        let expectedField;
        box.append(head, body);
        if (test.type === 'console') body.append(io);
        if (test.type === 'gui') { body.append(el('h4', '', '화면 테스트')); body.classList.add('gui-scenario-host'); renderGuiScenarioEditor(body, test, { changed: () => { problem.gradingVersion++; changed(); }, language: problemLanguage, usesDb, problem }); }
        const fields = {
          console: [['input', '입력'], ['expectedOutput', '예상 출력']],
          junit: [['className', '테스트 클래스'], ['source', 'JUnit 테스트 코드']],
          unittest: [['source', 'Python unittest 테스트 코드']],
          method: problemLanguage === 'python' ? [['className', '대상 모듈 (예: main, package.solution)'], ['methodName', '함수']]
            : [['className', '대상 클래스'], ['methodName', '메서드']]
        };
        for (const [key, title] of fields[test.type] || []) {
          if (key === 'source' && monaco?.editor?.create) {
            const wrap = el('div', 'field');
            wrap.append(el('span', 'field-label', title), testCodeEditor(monaco, test[key] || '', test.type === 'junit' ? 'java' : 'python', value => {
              test[key] = value; problem.gradingVersion++; changed();
            }));
            body.append(wrap);
            continue;
          }
          const multi = test.type === 'console';
          const f = labeled(title, test[key], multi);
          f.input.addEventListener('input', () => {
            // A value the workspace refuses (half-typed "app.", a pasted 20,000-line output) would fail every
            // later autosave. Keep the last valid one until the field is fixed.
            const problemText = testFieldIssue(key, f.input.value);
            markField(f, problemText ? `${problemText} 고칠 때까지 이전 값을 씁니다.` : '');
            if (problemText) return;
            test[key] = f.input.value; problem.gradingVersion++; changed();
          });
          if (multi) { f.input.spellcheck = false; f.input.classList?.add('code-input'); f.input.rows = 4; io.append(f.wrap); if (key === 'expectedOutput') expectedField = f.input; } else body.append(f.wrap);
        }
        // C5: DB state check after the student's program ran (external-IDE DB problems).
        if (test.type === 'console' && usesDb) {
          const compareOutput = labeled('출력도 비교'); compareOutput.input.type = 'checkbox'; compareOutput.input.checked = test.compareOutput !== false;
          compareOutput.input.addEventListener('change', () => {
            if (!compareOutput.input.checked && !test.database?.query?.trim()) { toast('출력 비교를 끄려면 DB 검사 쿼리를 먼저 넣으세요.', 'error'); compareOutput.input.checked = true; return; }
            if (compareOutput.input.checked) delete test.compareOutput; else test.compareOutput = false;
            problem.gradingVersion++; changed();
          });
          const query = labeled('DB 검사 쿼리 (실행 후 확인할 SELECT · ORDER BY로 순서 고정)', test.database?.query || '', true);
          const expected = labeled('기대 결과 (SSMS·Workbench 결과 표를 복사해 붙여넣기 · 탭 구분 · 첫 줄 열 이름 가능)', test.database?.expected || '', true);
          query.input.spellcheck = false; expected.input.spellcheck = false; query.input.classList.add('code-input'); expected.input.classList.add('code-input');
          const sync = () => {
            if (query.input.value.trim()) test.database = { query: query.input.value, expected: expected.input.value };
            else { delete test.database; delete test.compareOutput; compareOutput.input.checked = true; }
            problem.gradingVersion++; changed();
          };
          query.input.addEventListener('input', sync); expected.input.addEventListener('input', sync);
          const database = el('section', 'phase3-test-db');
          database.append(el('h4', '', 'DB 상태 검사'), el('p', 'small-muted', '프로그램 실행 후 SELECT 결과를 기대 결과와 비교합니다. 콘솔 출력 비교는 별도로 설정할 수 있습니다.'), compareOutput.wrap, query.wrap, expected.wrap);
          body.append(database);
        }
        if (test.type === 'console') {
          const preview = el('section', 'phase3-output-preview');
          const report = el('p', 'small-muted phase3-output-status', '완성 코드를 실행하면 실제 출력을 확인할 수 있습니다.');
          report.setAttribute('role', 'status');
          const comparison = el('div', 'phase3-output-comparison'); comparison.hidden = true;
          const expectedSnapshot = el('pre', 'phase3-output-value'), actualOutput = el('pre', 'phase3-output-value');
          const expectedBox = el('div'), actualBox = el('div');
          expectedBox.append(el('h4', '', '실행 당시 예상 출력'), expectedSnapshot);
          actualBox.append(el('h4', '', '실제 출력'), actualOutput);
          comparison.append(expectedBox, actualBox);
          let snapshot = null;
          const executionConfig = () => JSON.stringify([w.settings, lesson.settings, problem.settings, problem.files, problem.referenceCode, problem.externalIde, problem.libraryIds, w.libraries, problem.nugetPackages]);
          const current = saved => !!saved && active() && generation === saved.session && testRows.get(test.id) === box &&
            problem.tests.includes(test) && test.input === saved.input && test.expectedOutput === saved.expected &&
            test.compareOutput !== false && executionConfig() === saved.code && readinessEpoch === saved.epoch;
          const display = text => text === '' ? '(빈 출력)' : text;
          const apply = async () => {
            const saved = snapshot;
            if (!current(saved)) { report.textContent = '편집 내용이 달라졌습니다. 완성 코드를 다시 실행하세요.'; applyButton.disabled = true; return; }
            if (saved.stdout.length > 10000) { report.textContent = '예상 출력은 10,000자 이하여야 합니다.'; return; }
            if (test.expectedOutput && test.expectedOutput !== saved.stdout && !await confirmAction('예상 출력을 실행 결과로 바꿀까요?', '예상 출력 바꾸기', {
              detail: `현재 예상 출력\n${clip(test.expectedOutput, 120)}\n\n새 실행 결과\n${clip(saved.stdout, 120)}` })) return;
            if (!current(saved)) { report.textContent = '편집 내용이 달라졌습니다. 완성 코드를 다시 실행하세요.'; applyButton.disabled = true; return; }
            test.expectedOutput = saved.stdout; expectedField.value = saved.stdout;
            problem.gradingVersion = (problem.gradingVersion || 1) + 1;
            head.textContent = describeTest(test, index); changed();
            report.textContent = '실제 출력을 예상 출력으로 반영했습니다. 공식 채점 결과는 완성 코드 채점으로 확인하세요.';
            applyButton.disabled = true; snapshot = null;
            toast('실행 결과로 예상 출력을 채웠습니다.', 'success');
          };
          const execute = async fill => {
            if (referenceOutputRun || running || teacherRun?.running) { report.textContent = '다른 실행이 끝난 뒤 다시 시도하세요.'; return; }
            if (test.compareOutput === false) { report.textContent = '출력 비교를 켠 뒤 실행하세요.'; return; }
            if (!problem.files.length) { report.textContent = '소스 파일을 먼저 추가하세요.'; return; }
            const saved = { input: test.input, expected: test.expectedOutput, session: generation, code: executionConfig(), epoch: readinessEpoch };
            const token = {}; referenceOutputRun = token; running = true;
            snapshot = null; comparison.hidden = true;
            applyButton.disabled = runButton.disabled = fillButton.disabled = true;
            report.textContent = '완성 코드 실행 중…'; ide?.refreshCommandAvailability?.();
            try {
              await flushWorkspace();
              if (!current(saved)) { report.textContent = '편집 내용이 달라졌습니다. 다시 실행하세요.'; return; }
              const result = await api.invoke('workspace:execute', { workspaceId: w.id, revision: state.revision, lessonId: lesson.id, problemId: problem.id, mode: 'run-reference', input: saved.input || '' });
              if (!current(saved)) { report.textContent = '실행 중 편집 내용이 달라졌습니다. 다시 실행하세요.'; return; }
              if (result.error || result.stage === 'compile' || result.timedOut || result.canceled || result.overflow || result.memoryLimited || result.exitCode !== 0) {
                report.textContent = `완성 코드 실행 실패 · ${clip(result.error || result.stderr || (result.timedOut ? '시간 제한 초과' : result.canceled ? '실행 취소' : `종료 코드 ${result.exitCode}`), 300)}`;
                return;
              }
              if (typeof result.stdout !== 'string') { report.textContent = '완성 코드의 콘솔 출력을 읽지 못했습니다.'; return; }
              const stdout = result.stdout;
              expectedSnapshot.textContent = display(saved.expected ?? '');
              actualOutput.textContent = display(stdout.slice(0, 10000)) + (stdout.length > 10000 ? '\n… (10,000자 이후 생략)' : '');
              comparison.hidden = false;
              report.textContent = stdout.length > 10000 ? '출력 길이 초과 · 예상 출력으로 반영할 수 없습니다.' :
                (stdout === (saved.expected ?? '') ? '실행 당시 원문 일치' : '실행 당시 원문 차이 있음') + ' · 공식 채점은 설정된 출력 비교 방식을 따릅니다.';
              if (stdout.length <= 10000) { snapshot = { ...saved, stdout }; applyButton.disabled = false; if (fill) await apply(); }
            } catch (error) { report.textContent = '실행 요청 실패 · ' + clip(error?.message || error, 300); }
            finally {
              if (referenceOutputRun === token) referenceOutputRun = null;
              running = false; runButton.disabled = fillButton.disabled = false; ide?.refreshCommandAvailability?.();
            }
          };
          const runButton = action('완성 코드 실행 · 출력 확인', () => execute(false), 'button subtle compact', 'play');
          const fillButton = action('완성 코드로 실행해 예상 출력 채우기', () => execute(true), 'button subtle compact', 'play');
          const applyButton = action('실제 출력을 예상 출력으로 반영', apply, 'button subtle compact'); applyButton.disabled = true;
          const commands = el('div', 'row-buttons phase3-output-actions'); commands.append(runButton, fillButton, applyButton);
          preview.append(commands, report, comparison); body.append(preview);
        }
        if (test.type === 'method') {
          for (const [key, title] of [['arguments', '인수 (JSON 배열)'], ['expected', '기대 반환값 (JSON)']]) {
            const f = labeled(title, JSON.stringify(test[key]), true); f.input.addEventListener('change', () => {
              try { test[key] = JSON.parse(f.input.value); problem.gradingVersion++; changed(); } catch { toast('올바른 JSON을 입력하세요.', 'error'); }
            }); f.input.spellcheck = false; f.input.classList?.add('code-input'); f.input.rows = 2; body.append(f.wrap);
          }
          if (problemLanguage !== 'python') {
            const isStatic = labeled('static 메서드'); isStatic.input.type = 'checkbox'; isStatic.input.checked = test.isStatic;
            isStatic.input.addEventListener('change', () => { test.isStatic = isStatic.input.checked; problem.gradingVersion++; changed(); }); body.append(isStatic.wrap);
          }
          const exception = labeled('기대 예외 클래스 (선택)', test.expectedException || ''); exception.input.addEventListener('change', () => { test.expectedException = exception.input.value; problem.gradingVersion++; changed(); }); body.append(exception.wrap);
        }
        // Footer: score and required on the left, order / duplicate / delete on the right.
        const foot = el('div', 'test-item-foot');
        const weight = labeled('배점', test.weight); weight.input.type = 'number'; weight.input.min = 1; weight.input.max = 10000; weight.wrap.classList?.add('test-weight');
        weight.input.addEventListener('change', () => {
          const value = Number(weight.input.value);
          if (!Number.isFinite(value) || value <= 0 || value > 10000) { weight.input.value = String(test.weight); toast('배점은 0보다 크고 10,000 이하이어야 합니다.', 'error'); return; }
          test.weight = value; problem.gradingVersion++; changed(); refreshTestSummary(); head.textContent = describeTest(test, index);
        });
        const required = labeled('필수 테스트'); required.input.type = 'checkbox'; required.input.checked = test.required;
        required.wrap.title = '필수 테스트를 하나라도 통과하지 못하면 이 문제는 통과로 인정되지 않습니다.';
        required.input.addEventListener('change', () => { test.required = required.input.checked; problem.gradingVersion++; changed(); refreshTestSummary(); head.textContent = describeTest(test, index); });
        const moveTest = offset => {
          const from = problem.tests.indexOf(test), to = from + offset;
          if (to < 0 || to >= problem.tests.length) return;
          problem.tests.splice(from, 1); problem.tests.splice(to, 0, test); problem.gradingVersion++; changed(); render();
        };
        const up = iconButton('up', '테스트 위로 이동', () => moveTest(-1)), down = iconButton('down', '테스트 아래로 이동', () => moveTest(1));
        up.disabled = index === 0; down.disabled = index === problem.tests.length - 1;
        const duplicate = action('테스트 복제', () => {
          if (!canAddTest()) return;
          const copy = structuredClone(test); copy.id = crypto.randomUUID(); openTests.add(copy.id);
          problem.tests.splice(problem.tests.indexOf(test) + 1, 0, copy); problem.gradingVersion++; changed(); render();
        }, 'button subtle compact');
        duplicate.disabled = problem.tests.length >= 100;
        const privateTest = labeled('비공개 (교사 전용)'); privateTest.input.type = 'checkbox';
        privateTest.input.checked = problem.assessmentMode === 'assessment' || !!test.officialOnly;
        privateTest.input.disabled = problem.assessmentMode === 'assessment';
        privateTest.input.addEventListener('change', () => {
          if (privateTest.input.checked) {
            test.officialOnly = true;
            if (!problem.assessmentMode) problem.assessmentMode = 'assignment';
          } else delete test.officialOnly;
          problem.gradingVersion = (problem.gradingVersion || 1) + 1; changed(); render();
        });
        foot.append(weight.wrap, required.wrap, privateTest.wrap, el('span', 'spacer'), up, down, duplicate,
          action('테스트 삭제', async () => { if (!await confirmAction('테스트를 삭제할까요?', '테스트 삭제', { warning: true }) || !active() || !problem.tests.includes(test)) return; problem.tests = problem.tests.filter(t => t.id !== test.id); problem.gradingVersion++; changed(); render(); }, 'button subtle compact danger-text', 'trash'));
        bindContextMenu(box, () => [...buttonMenuActions(foot)]);
        body.append(foot);
        tests.append(box);
      }
    }
  }
  render();
}

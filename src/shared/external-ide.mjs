import { api, el, action, labeled, clear, toast, showError, confirmAction } from './dom.mjs';
import { openDbDesigner, databaseSummary } from './db-designer.mjs';
import { describeGuiResult } from './gui-scenario.mjs';
import { skeletonText } from './skeleton.mjs';

// "외부 IDE로 풀이 허용" (docs/COMPETITION_DESIGN.md §2–3).
export const IDE_LABEL = { java: 'Eclipse', csharp: 'Visual Studio' };
const DEFAULTS = { enabled: false, editInClassTime: false, projectName: '', java: { compliance: 12, windowBuilder: true }, csharp: { framework: 'v4.7.2', efModel: 'student' }, database: { engine: 'none', name: '' } };
const PROJECT_NAME = /^[\p{L}_][\p{L}\p{N}_]{0,63}$/u;

/** Result of opening a project: where it is, what to watch out for, and (Eclipse) the one-time import steps. */
export function renderOpenResult(host, result) {
  host._stopImport?.();
  host._stopImport = null;
  clear(host);
  const where = el('div', 'space-between external-ide-path');
  where.append(el('span', 'small-muted', `${result.launched ? `${IDE_LABEL[result.language]}를 열었습니다.` : result.reused ? '실행 중인 Eclipse 작업 공간을 사용합니다.' : '프로젝트 폴더를 준비했습니다.'} ${result.root}`),
    action('경로 복사', async () => { await navigator.clipboard?.writeText(result.root); toast('경로를 복사했습니다.', 'success'); }, 'button subtle compact'));
  host.append(where);
  for (const warning of result.warnings || []) host.append(el('p', 'warning-note', warning));
  if (result.imported) host.append(el('p', 'small-muted', '이 프로젝트는 이미 Eclipse 작업 공간에 있습니다.'));
  if (result.importing) {
    const note = el('p', 'small-muted', 'Eclipse가 프로젝트를 작업 공간에 등록하는 중입니다. Package Explorer에 나타나면 바로 편집하면 됩니다.');
    host.append(note);
    if (typeof api.onExternalIde === 'function') host._stopImport = api.onExternalIde(update => {
      if (update?.watchId !== result.root || !host.isConnected) return;
      if (update.imported) { note.textContent = '프로젝트를 Eclipse 작업 공간에 등록했습니다.'; host._stopImport?.(); host._stopImport = null; return; }
      if (update.guide) renderOpenResult(host, { ...result, importing: false, guide: update.guide });
    });
  }
  if (result.guide?.length) {
    host.append(el('h4', 'db-guide-heading', 'Eclipse에서 한 번 프로젝트 가져오기'));
    const steps = el('ol', 'db-guide-steps');
    for (const step of result.guide) steps.append(el('li', '', step));
    host.append(steps);
  }
}

export function showIdeEditing(host, workspace, ide) {
  const overlay = el('section', 'ide-editing-overlay');
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', `${ide}에서 편집 중`);
  const panel = el('div', 'ide-editing-dialog');
  const heading = el('h2', '', `${ide}에서 여는 중…`);
  heading.tabIndex = -1;
  const status = el('p', 'small-muted', '프로젝트와 IDE를 준비하고 있습니다.');
  status.setAttribute('role', 'status');
  const instructions = el('p', 'small-muted', `편집한 파일을 ${ide}에서 저장하면 아래에 표시됩니다. 작업을 마치면 저장하고 열려 있는 ${ide} 창을 모두 닫으세요. ClassTime이 최종 저장하면 [정답 확인]과 제출을 사용할 수 있습니다.`);
  const result = el('div', 'ide-editing-result');
  const paths = el('select', 'field-input');
  const preview = el('pre', 'ide-editing-code');
  preview.tabIndex = 0;
  preview.setAttribute('aria-label', 'IDE에서 저장한 파일 내용');
  const fileLabel = el('label', 'field');
  fileLabel.append(el('span', 'field-label', 'IDE에서 저장한 파일'), paths);
  fileLabel.hidden = preview.hidden = true;
  let files = new Map();
  let pinned = false;
  paths.addEventListener('change', () => { pinned = true; preview.textContent = files.get(paths.value) ?? ''; });
  panel.append(heading, status, instructions, result, fileLabel, preview);
  overlay.append(panel);
  const focused = document.activeElement;
  workspace.inert = true;
  host.append(overlay);
  heading.focus();
  const stopShortcuts = event => {
    if (!overlay.contains(event.target)) { event.preventDefault(); event.stopImmediatePropagation(); }
  };
  window.addEventListener('keydown', stopShortcuts, true);
  overlay.addEventListener('keydown', event => event.stopPropagation());
  return {
    opened(info) {
      heading.textContent = `${ide}에서 편집 중`;
      if (!files.size) status.textContent = 'IDE에서 저장한 파일을 확인하는 중…';
      renderOpenResult(result, info);
    },
    update(state) {
      if (state.finalizing) { status.textContent = 'IDE 종료를 확인했습니다. 프로젝트를 다시 읽고 학습 파일에 저장하는 중…'; return; }
      if (state.waitingForExit) { status.textContent = 'IDE 실행 상태를 확인하는 중입니다. 잠시 기다려 주세요.'; return; }
      if (state.error) { status.textContent = `저장 내용을 읽는 중 문제가 발생했습니다. 자동으로 다시 확인합니다. ${state.error}`; return; }
      if (!state.live) return;
      const selected = paths.value;
      const changed = state.live.find(file => files.get(file.path) !== file.content && /\.(java|cs)$/i.test(file.path)) ||
        state.live.find(file => files.get(file.path) !== file.content);
      files = new Map(state.live.map(file => [file.path, file.content]));
      clear(paths);
      for (const path of files.keys()) { const option = el('option', '', path); option.value = path; paths.append(option); }
      paths.value = pinned && files.has(selected) ? selected : changed?.path || (files.has(selected) ? selected : files.keys().next().value) || '';
      preview.textContent = files.get(paths.value) ?? '';
      fileLabel.hidden = preview.hidden = !files.size;
      status.textContent = changed ? `최근 반영된 파일 · ${changed.path}` : files.size ? 'IDE에서 삭제된 파일을 목록에 반영했습니다.' : '프로젝트에 표시할 파일이 없습니다.';
    },
    close() {
      window.removeEventListener('keydown', stopShortcuts, true);
      result._stopImport?.();
      overlay.remove();
      workspace.inert = false;
      if (focused?.isConnected) focused.focus();
    }
  };
}

/** One block per test result of an external-IDE check (C5): build/run output and the DB check difference. */
export function describeDetail(d) {
  const lines = [`${d.passed ? '통과' : '미통과'} · ${d.stage === 'compile' ? '빌드' : d.kind === 'gui' ? '화면 테스트' : '실행'}`];
  const problem = d.stderr || d.error;
  if (problem) lines.push(String(problem).trim());
  if (d.timedOut && d.kind !== 'gui') lines.push('시간 제한 안에 끝나지 않았습니다. 창(폼)을 띄우는 프로그램은 화면 테스트로 채점하세요.');
  if (d.gui) lines.push(describeGuiResult(d.gui));
  if (d.stage !== 'compile' && d.compareOutput !== false && d.kind !== 'gui') {
    if (d.stdout !== undefined) lines.push(`실제 출력: ${d.stdout}`);
    if (d.expectedOutput !== undefined) lines.push(`예상 출력: ${d.expectedOutput}`);
  }
  if (d.database) {
    lines.push(`DB 검사: ${d.database.passed ? '일치' : '불일치'}${d.database.message ? ` — ${d.database.message}` : ''}`);
    if (!d.database.passed && d.database.actual !== undefined) lines.push(`실제 결과:\n${d.database.actual}`, `기대 결과:\n${d.database.expected}`);
  }
  return lines.join('\n');
}
export function describeResult(result, { title = '', teacher = false } = {}) {
  const head = `${title}${result.passed ? '통과' : result.infrastructure ? (teacher ? '채점 환경 오류' : '채점 환경 오류 · 확인 횟수 복구') : '미통과'}${result.score === undefined ? '' : ` · ${result.score ?? '-'}점`}`;
  const summary = [head, result.error, ...(result.notes || []), ...(result.warnings || []).map(w => `경고: ${w}`)].filter(Boolean).join('\n');
  return [summary, ...(result.details || []).map(describeDetail)].join('\n\n');
}

/** Student: the project folder → ClassTime auto-save status and a manual rescan. */
function renderProjectSync(host, { sync, subscribe, problemId }) {
  const box = el('div', 'external-ide-sync');
  const line = el('p', 'small-muted'), notes = el('div', 'external-ide-sync-notes');
  const now = action('프로젝트 다시 읽기', async () => { now.disabled = true; try { show(await sync()); } catch (error) { show({ error: error.message }); } finally { now.disabled = false; } }, 'button subtle compact');
  line.append(skeletonText('프로젝트 저장 상태를 확인하는 중…', 'long'));
  const head = el('div', 'space-between'); head.append(line, now);
  box.append(head, notes);
  function show(state) {
    clear(notes);
    now.hidden = !state.exists && !state.error;
    if (state.error) { line.textContent = `프로젝트 폴더를 읽지 못했습니다: ${state.error}`; return; }
    if (state.cleaned) { line.textContent = '최종 저장과 임시 폴더 정리를 마쳤습니다. 정답을 확인하거나 다시 열어 편집할 수 있습니다.'; return; }
    if (!state.exists) { line.textContent = 'IDE를 열고 파일을 저장하면 ClassTime에도 자동으로 반영됩니다.'; return; }
    const at = state.project?.syncedAt ? new Date(state.project.syncedAt).toLocaleTimeString() : '';
    line.textContent = `IDE 저장 내용 자동 저장됨${at ? ` · ${at}` : ''}${state.project ? ` · 추가 파일 ${state.project.files}개` : ''}`;
    for (const warning of state.warnings || []) notes.append(el('p', 'warning-note', warning));
    if (state.project?.skipped?.length) notes.append(el('p', 'small-muted', `제출하지 않는 파일 ${state.project.skipped.length}개(이미지·DLL 등): ${state.project.skipped.slice(0, 5).map(s => s.path).join(', ')}${state.project.skipped.length > 5 ? ' …' : ''}`));
    if (state.changed && state.progress?.needsCheck) notes.append(el('p', 'small-muted', '코드가 바뀌었습니다. 제출 전에 [정답 확인]을 다시 누르세요.'));
  }
  const stop = subscribe?.(state => { if (state.problemId === problemId && box.isConnected) show(state); });
  sync().then(show, error => show({ error: error.message }));
  host.append(box);
  return stop;
}


// The locked package list is a teacher-provided contract. No network or package scripts run here.
function renderOfflineNuget(host, problem, { teacher = false, changed = () => {}, rerender = () => {}, disabled = false } = {}) {
  if (!problem.nugetPackages?.length) return;
  const panel = el('section', 'test-card');
  panel.append(el('h4', '', 'NuGet 오프라인 채점 환경'));
  const note = el('p', 'small-muted', '잠금 파일과 로컬 패키지 원본을 검사합니다. 인터넷 연결 없이 준비된 폴더를 옮길 수 있습니다.');
  const status = el('p', 'small-muted'); status.setAttribute('role', 'status');
  panel.append(note, status);
  const buttons = el('div', 'row-buttons');
  let busy = false;
  function lock() { return problem.files?.find(file => file.path === 'packages.lock.json' && file.readOnly); }
  async function perform(mode) {
    if (busy) return;
    const file = lock();
    if (!file) { status.textContent = '교사가 제공한 읽기 전용 packages.lock.json이 필요합니다.'; return; }
    busy = true;
    for (const button of buttons.querySelectorAll('button')) button.disabled = true;
    status.textContent = '패키지 검증 중…';
    try {
      const result = await api.invoke('externalide:nuget-offline', { mode, lockText: file.content, declared: problem.nugetPackages, framework: problem.externalIde?.csharp?.framework || 'v4.7.2' });
      status.textContent = result ? '검증 완료: ' + result.packages.map(pkg => pkg.id + ' ' + pkg.version).join(', ') : '취소했습니다.';
    } catch (error) { status.textContent = error.message || '오프라인 패키지를 준비하지 못했습니다.'; }
    finally { busy = false; for (const button of buttons.querySelectorAll('button')) button.disabled = disabled; }
  }
  if (teacher) {
    const choose = action('잠금 파일 가져오기', async () => {
      if (busy) return;
      try {
        const existing = problem.files?.find(file => file.path.toLowerCase() === 'packages.lock.json');
        if (existing && !await confirmAction('기존 잠금 파일을 바꿀까요?', '교체', { detail: '채점에 사용할 패키지 잠금 정보가 변경됩니다.' })) return;
        const content = await api.invoke('externalide:nuget-lock', { declared:problem.nugetPackages, framework:problem.externalIde?.csharp?.framework || 'v4.7.2' });
        if (content === null) return;
        if (existing) { existing.content = content; existing.readOnly = true; existing.path = 'packages.lock.json'; existing.allowStudentDelete = false; existing.allowStudentRename = false; }
        else {
          if (problem.files.length >= 100) throw new Error('파일 수 제한에 도달했습니다.');
          problem.files.push({ id: crypto.randomUUID(), path: 'packages.lock.json', content, readOnly: true, allowStudentDelete:false, allowStudentRename:false });
        }
        changed(); rerender();
      } catch (error) { status.textContent = error.message; }
    }, 'button subtle');
    buttons.append(choose);
    panel.append(el('p', 'small-muted', 'Visual Studio에서 복원한 packages.lock.json을 가져오세요. 배포 전 잠금 파일과 패키지 버전을 검사하세요.'));
  }
  for (const [label, mode] of [['환경 검사','check'], ['로컬 캐시 준비','prepare'], ['오프라인 폴더 가져오기','import'], ...(teacher ? [['오프라인 폴더 내보내기','export']] : [])]) {
    const button = action(label, () => perform(mode), 'button subtle compact'); button.disabled = disabled; buttons.append(button);
  }
  if (!lock()) status.textContent = 'PackageReference 방식은 교사의 잠금 파일이 필요합니다. 기존 packages.config / DLL 참조 프로젝트는 준비된 로컬 DLL로 채점할 수 있으며, 버전과 파일 해시는 채점 결과에 기록됩니다.';
  panel.append(buttons); host.append(panel);
}

/** Student: banner + [Eclipse/Visual Studio에서 열기]. */
export function renderExternalIdePanel(host, { problem, language, open, disabled = false, sync = null, subscribe = null, lastResult = null }) {
  const box = el('section', 'test-card external-ide-panel');
  const ide = IDE_LABEL[language] || '외부 IDE';
  box.append(el('h4', '', `${ide}에서 풀기`),
    el('p', 'small-muted', `이 문제는 ${ide}에서 풉니다.${problem.externalIde.editInClassTime ? ' ClassTime 편집기로도 수정할 수 있습니다.' : ' ClassTime 편집기는 읽기 전용입니다.'}`));
  const result = el('div', 'external-ide-result');
  const openIde = async () => {
    button.disabled = true;
    try { const opened = await open(); if (opened) renderOpenResult(result, opened); }
    finally { button.disabled = disabled; }
  };
  const button = action(`IDE 실행 · ${ide}`, openIde, 'button primary full');
  button.disabled = disabled;
  box.openIde = () => disabled || button.disabled ? undefined : openIde();
  box.append(button, result);
  if (language === 'csharp') renderOfflineNuget(box, problem, { disabled });
  if (lastResult?.error) box.append(el('p', 'warning-note', `최종 동기화에 문제가 있었습니다. ${lastResult.error}`));
  for (const warning of lastResult?.warnings || []) box.append(el('p', 'warning-note', warning));
  box.append(el('p', 'small-muted', 'IDE에서 파일을 저장하고 실행해 확인하세요. 저장한 내용은 ClassTime에서 볼 수 있습니다. IDE를 종료하면 최종 저장을 마친 뒤 [정답 확인]과 제출을 할 수 있습니다.'));
  let stop = null;
  if (sync) stop = renderProjectSync(box, { sync, subscribe, problemId: problem.id });
  host.append(box);
  box.stopSync = () => { stop?.(); result._stopImport?.(); };
  return box;
}

/** Teacher: the option and its sub-options in the problem properties. */
export function renderExternalIdeOptions(host, problem, { language, changed, rerender, preview }) {
  const section = el('section', 'test-card external-ide-options');
  section.append(el('h3', '', '외부 IDE 풀이'));
  const options = problem.externalIde ? { ...DEFAULTS, ...problem.externalIde, java: { ...DEFAULTS.java, ...problem.externalIde.java }, csharp: { ...DEFAULTS.csharp, ...problem.externalIde.csharp }, database: { ...DEFAULTS.database, ...problem.externalIde.database } } : structuredClone(DEFAULTS);
  const save = () => { problem.externalIde = structuredClone(options); changed(); };
  const checkbox = (title, value, onChange, disabled = false) => { const f = labeled(title); f.input.type = 'checkbox'; f.input.checked = value; f.input.disabled = disabled; f.input.addEventListener('change', () => { if (!disabled) onChange(f.input.checked); }); return f.wrap; };
  const select = (title, value, choices, onChange) => {
    const field = el('label', 'field'); field.append(el('span', 'field-label', title)); const input = el('select', 'field-input');
    for (const [v, label] of choices) { const o = el('option', '', label); o.value = v; input.append(o); }
    input.value = value;
    input.addEventListener('change', async () => {
      try { await onChange(input.value); }
      catch (error) { input.value = value; showError(error); }
    });
    field.append(input); return field;
  };
  const supported = Object.hasOwn(IDE_LABEL, language);
  const toggle = checkbox('외부 IDE로 풀이 허용', options.enabled, value => {
    if (value && !supported) return;
    if (!value && language === 'csharp' && options.csharp.projectType === 'windows-forms') { toast('C# 화면 프로젝트는 Visual Studio 실행 환경이 필요합니다.', 'info'); rerender(); return; }
    if (!value && problem.tests?.some(test => test.database)) { toast('DB 검사 테스트를 먼저 제거하세요. DB 연동에는 외부 IDE 설정이 필요합니다.', 'info'); rerender(); return; }
    if (!value && language === 'java' && options.java.projectType !== 'swing' && problem.tests?.some(test => test.type === 'gui')) { toast('화면 테스트가 있는 문제는 Java 화면 앱 유형을 선택하세요.', 'info'); rerender(); return; }
    if (value && problem.tests?.some(test => !['console', 'gui'].includes(test.type))) { toast('외부 IDE에서는 콘솔 및 화면 테스트만 지원합니다. 기존 메서드·단위 테스트를 먼저 정리하세요.', 'info'); rerender(); return; }
    options.enabled = value;
    // Keep the selected language explicit when enabling an IDE so a later workspace default
    // change cannot silently switch the problem to a different IDE.
    if (value) problem.settings.language = language;
    save(); rerender();
  }, (!supported && !options.enabled) || (language === 'csharp' && options.csharp.projectType === 'windows-forms'));
  section.append(toggle);
  if (!supported) {
    section.append(el('p', 'small-muted', '외부 IDE 풀이는 Java(Eclipse)와 C#(Visual Studio) 문제에서만 사용할 수 있습니다. 문제 언어를 먼저 변경하세요.'));
    host.append(section); return section;
  }
  const lang = language, ideName = IDE_LABEL[lang];
  section.append(el('p', 'small-muted external-ide-assignment', `사용 IDE: ${ideName} · ${lang === 'java' ? 'Java' : 'C#'} (문제 언어에 따라 자동 지정)`));
  if (!options.enabled) {
    if (lang === 'java' && options.java.projectType === 'swing') section.append(el('p', 'small-muted', 'Java 화면 앱은 ClassTime에서 작성·실행·채점합니다. Eclipse는 선택 사항입니다. 화면 실행은 기존 GUI 채점과 같은 낮은 무결성 격리 방식을 사용하며 일반 콘솔의 AppContainer와 격리 수준이 다릅니다.'));
    section.append(el('p', 'small-muted', `켜면 학생은 ${ideName}에서 문제를 풉니다. ClassTime이 프로젝트를 자동으로 준비합니다.`));
    host.append(section); return section;
  }
  const name = labeled('프로젝트 이름 · 빈 값은 문제 제목', options.projectName);
  name.input.maxLength = 64;
  name.input.addEventListener('change', () => {
    if (name.input.value && !PROJECT_NAME.test(name.input.value)) { toast('프로젝트 이름은 문자·숫자·밑줄만 쓰고 문자나 밑줄로 시작하세요.', 'error'); name.input.value = options.projectName; return; }
    options.projectName = name.input.value; save();
  });
  section.append(name.wrap, checkbox('ClassTime 편집기에서도 수정 허용', options.editInClassTime, value => { options.editInClassTime = value; save(); }));
  if (lang === 'java') {
    section.append(select('프로젝트 유형', options.java.projectType || '', [['', '기존 프로젝트 (자동 호환)'], ['console', '일반 Java 프로젝트 (콘솔)'], ['swing', 'Java 화면 앱 (Swing)']], async value => {
      if (value === 'console' && problem.tests?.some(test => test.type === 'gui')) throw new Error('화면 테스트를 먼저 제거하세요.');
      if (problem.files?.length && !await confirmAction('프로젝트 유형을 변경할까요?', '프로젝트 유형 변경', { detail: '기존 소스와 실행 클래스는 자동 변환하지 않습니다.' })) { rerender(); return; }
      if (value) options.java.projectType = value; else delete options.java.projectType;
      save(); rerender();
    }));
    const level = labeled('Java 버전 (준수 수준)', options.java.compliance); level.input.type = 'number'; level.input.min = 8; level.input.max = 99;
    level.input.addEventListener('change', () => { const v = Number(level.input.value); if (!Number.isInteger(v) || v < 8 || v > 99) { level.input.value = options.java.compliance; return; } options.java.compliance = v; save(); });
    section.append(level.wrap, checkbox('WindowBuilder 사용 (없으면 학생에게 안내)', options.java.windowBuilder, value => { options.java.windowBuilder = value; save(); }),
      el('p', 'small-muted', 'mysql-connector-j 같은 라이브러리는 "소스 파일 관리 › JAR 연결"로 넣으면 프로젝트의 lib 폴더와 빌드 경로에 들어갑니다.'));
  } else {
    section.append(select('.NET Framework', options.csharp.framework, [['v4.7.2', '4.7.2 (대회)'], ['v4.8', '4.8'], ['v4.8.1', '4.8.1']], value => { options.csharp.framework = value; save(); }),
      el('p', 'small-muted', '프로젝트 유형에 따라 콘솔 또는 화면 앱 기본 파일을 준비합니다. 같은 경로의 교사 파일이 우선합니다.'));
    section.append(select('프로젝트 유형', options.csharp.projectType || 'windows-forms', [['console', '콘솔 애플리케이션'], ['windows-forms', '화면 애플리케이션']], async value => {
      if (value === 'console' && problem.tests?.some(test => test.type === 'gui')) throw new Error('화면 테스트를 먼저 제거하세요.');
      if (problem.files?.length && !await confirmAction('프로젝트 유형을 변경할까요?', '프로젝트 유형 변경', { detail: '기존 소스 파일은 그대로 유지합니다. 기존 폼·진입점·참조는 직접 정리해야 합니다.' })) { rerender(); return; }
      options.csharp.projectType = value; save(); rerender();
    }));
  }
  section.append(select('사용할 DB', options.database.engine, [['none', '사용 안 함'], ['mysql', 'MySQL (localhost:3306)'], ['mssql', 'MSSQL (.\\SQLEXPRESS)']], async value => {
    // The structure was read from one server type; another engine needs its own definition.
    if (options.database.structure && value !== options.database.engine && !await confirmAction('DB 종류를 바꿀까요?', 'DB 종류 바꾸기', {
      detail: '확인한 구조와 데이터를 지웁니다. 정의 쿼리는 보존됩니다.', warning: true })) { rerender(); return; }
    if (value !== options.database.engine) { delete options.database.structure; delete options.database.data; }
    options.database.engine = value; save(); rerender();
  }));
  if (options.database.engine !== 'none') {
    if (lang === 'csharp') section.append(
      select('EF 모델', options.csharp.efModel, [['student', '학생이 직접 생성 (ADO.NET 엔티티 데이터 모델 마법사)'], ['provided', '교사가 준비한 모델 파일 제공']], value => { options.csharp.efModel = value; save(); rerender(); }),
      el('p', 'small-muted', options.csharp.efModel === 'provided' ? '이 옵션은 모델을 자동 생성하지 않습니다. 모델과 생성된 C# 소스, 연결 설정, 필요한 라이브러리를 준비하고 Visual Studio에서 빌드·채점을 확인하세요.' : '학생은 Visual Studio에서 데이터 모델을 직접 생성합니다.'));
    const sessionDb = 'CLASSTIME_SESSION_DB';
    const sessionMode = options.database.name === sessionDb;
    section.append(select('채점 DB 환경', sessionMode ? 'session' : 'named', [
      ['named', '기존 DB 이름 사용 (호환 모드)'], ['session', '채점 세션마다 독립 DB 생성']
    ], async value => {
      if ((value === 'session') === sessionMode) return;
      const detail = value === 'session'
        ? 'DB 이름을 CLASSTIME_SESSION_DB로 변경합니다. Java JDBC 또는 C# 연결 문자열에도 이 이름을 지정해야 합니다. 기존 소스와 실제 DB는 자동 변경하거나 삭제하지 않습니다.'
        : '독립 DB 연결을 해제합니다. 기존 과제에 맞는 DB 이름을 다시 입력하고 연결 문자열도 확인하세요. 실제 DB는 삭제하지 않습니다.';
      if (!await confirmAction('채점 DB 환경을 변경할까요?', '환경 변경', { detail, warning: true })) { rerender(); return; }
      options.database.name = value === 'session' ? sessionDb : '';
      save(); rerender();
    }));
    const db = labeled(sessionMode ? '외부 IDE 연결 이름 (고정)' : 'DB 이름', options.database.name); db.input.maxLength = 64;
    db.input.readOnly = sessionMode;
    if (sessionMode) {
      const help = el('p', 'small-muted', 'IDE에서 직접 실행할 때는 위 이름을 사용합니다. 정답 확인과 교사 채점에서는 복사된 코드의 연결 이름을 세션별 임시 DB 이름으로 변경합니다. 기존 연결 코드를 직접 확인하세요.');
      section.append(help);
    }
    db.input.addEventListener('change', () => { if (db.input.value && !/^[\p{L}\p{N}_]+$/u.test(db.input.value)) { toast('DB 이름은 문자·숫자·밑줄만 사용할 수 있습니다.', 'error'); db.input.value = options.database.name; return; } if (db.input.value === sessionDb) { toast('독립 DB는 위 채점 DB 환경에서 선택하세요.', 'info'); db.input.value = options.database.name; return; } options.database.name = db.input.value; save(); });
    const summary = el('p', 'small-muted', databaseSummary(options.database));
    section.append(db.wrap, summary, action('DB 정의·데이터 편집…', () => {
      if (!options.database.name) { toast('DB 이름을 먼저 정하세요.', 'error'); return; }
      openDbDesigner({ database: options.database, changed: () => { save(); summary.textContent = databaseSummary(options.database); } });
    }, 'button subtle'));
  }
  if (lang === 'csharp') renderOfflineNuget(section, problem, { teacher: true, changed, rerender });
  const result = el('div', 'external-ide-result');
  section.append(action(`${IDE_LABEL[lang]}에서 열어 보기 (교사 미리보기)`, async () => renderOpenResult(result, await preview()), 'button subtle'), result);
  host.append(section);
  return section;
}

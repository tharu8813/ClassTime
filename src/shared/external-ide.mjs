import { api, el, action, labeled, clear, toast, showError, confirmAction } from './dom.mjs';
import { openDbDesigner, databaseSummary } from './db-designer.mjs';
import { describeGuiResult } from './gui-scenario.mjs';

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
  where.append(el('span', 'small-muted', `${result.launched ? `${IDE_LABEL[result.language]}를 열었습니다.` : '프로젝트 폴더를 만들었습니다.'} ${result.root}`),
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

/** Student: the project folder → ClassTime auto-save status, and [지금 저장]. */
function renderProjectSync(host, { sync, subscribe, problemId }) {
  const box = el('div', 'external-ide-sync');
  const line = el('p', 'small-muted', '프로젝트 저장 상태를 확인하는 중…'), notes = el('div', 'external-ide-sync-notes');
  const now = action('지금 저장', async () => { now.disabled = true; try { show(await sync()); } catch (error) { show({ error: error.message }); } finally { now.disabled = false; } }, 'button subtle compact');
  const head = el('div', 'space-between'); head.append(line, now);
  box.append(head, notes);
  function show(state) {
    clear(notes);
    if (state.error) { line.textContent = `프로젝트 폴더를 읽지 못했습니다: ${state.error}`; return; }
    if (!state.exists) { line.textContent = '프로젝트를 열면 IDE에서 저장할 때마다 ClassTime에도 자동으로 저장됩니다.'; return; }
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

/** Student: banner + [Eclipse/Visual Studio에서 열기]. */
export function renderExternalIdePanel(host, { problem, language, open, disabled = false, sync = null, subscribe = null }) {
  const box = el('section', 'test-card external-ide-panel');
  const ide = IDE_LABEL[language] || '외부 IDE';
  box.append(el('h4', '', `${ide}에서 풀기`),
    el('p', 'small-muted', `이 문제는 대회와 같이 ${ide}에서 풉니다.${problem.externalIde.editInClassTime ? ' ClassTime 편집기로도 수정할 수 있습니다.' : ' ClassTime 편집기는 읽기 전용입니다.'}`));
  const result = el('div', 'external-ide-result');
  const button = action(`${ide}에서 열기`, async () => {
    button.disabled = true;
    try { renderOpenResult(result, await open()); }
    finally { button.disabled = disabled; }
  }, 'button primary full');
  button.disabled = disabled;
  box.append(button, result);
  box.append(el('p', 'small-muted', 'IDE에서 실행(F5)해 확인하고, 채점은 ClassTime의 [정답 확인]으로 합니다. 프로젝트 폴더의 소스·폼·리소스·프로젝트 파일이 채점과 제출에 쓰입니다.'));
  let stop = null;
  if (sync) stop = renderProjectSync(box, { sync, subscribe, problemId: problem.id });
  host.append(box);
  box.stopSync = () => stop?.();
  return box;
}

/** Teacher: the option and its sub-options in the problem properties. */
export function renderExternalIdeOptions(host, problem, { language, changed, rerender, preview }) {
  const section = el('section', 'test-card external-ide-options');
  section.append(el('h3', '', '외부 IDE 풀이 (Eclipse · Visual Studio)'));
  const options = problem.externalIde ? { ...DEFAULTS, ...problem.externalIde, java: { ...DEFAULTS.java, ...problem.externalIde.java }, csharp: { ...DEFAULTS.csharp, ...problem.externalIde.csharp }, database: { ...DEFAULTS.database, ...problem.externalIde.database } } : structuredClone(DEFAULTS);
  const save = () => { problem.externalIde = structuredClone(options); changed(); };
  const checkbox = (title, value, onChange) => { const f = labeled(title); f.input.type = 'checkbox'; f.input.checked = value; f.input.addEventListener('change', () => onChange(f.input.checked)); return f.wrap; };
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
  section.append(checkbox('외부 IDE로 풀이 허용', options.enabled, value => {
    options.enabled = value;
    if (value && !['java', 'csharp'].includes(language)) problem.settings.language = 'java';
    save(); rerender();
  }));
  if (!options.enabled) {
    section.append(el('p', 'small-muted', '켜면 학생은 Java 문제를 Eclipse, C# 문제를 Visual Studio에서 풉니다. ClassTime이 대회 형식의 프로젝트를 만들어 줍니다.'));
    host.append(section); return section;
  }
  const lang = ['java', 'csharp'].includes(language) ? language : 'java';
  section.append(select('IDE · 언어', lang, [['java', 'Eclipse · Java (Swing)'], ['csharp', 'Visual Studio · C# (WinForms)']], value => { problem.settings.language = value; changed(); rerender(); }));
  const name = labeled('프로젝트 이름 · 빈 값은 문제 제목', options.projectName);
  name.input.maxLength = 64;
  name.input.addEventListener('change', () => {
    if (name.input.value && !PROJECT_NAME.test(name.input.value)) { toast('프로젝트 이름은 문자·숫자·밑줄만 쓰고 문자나 밑줄로 시작하세요.', 'error'); name.input.value = options.projectName; return; }
    options.projectName = name.input.value; save();
  });
  section.append(name.wrap, checkbox('ClassTime 편집기에서도 수정 허용', options.editInClassTime, value => { options.editInClassTime = value; save(); }));
  if (lang === 'java') {
    const level = labeled('Java 버전 (준수 수준)', options.java.compliance); level.input.type = 'number'; level.input.min = 8; level.input.max = 99;
    level.input.addEventListener('change', () => { const v = Number(level.input.value); if (!Number.isInteger(v) || v < 8 || v > 99) { level.input.value = options.java.compliance; return; } options.java.compliance = v; save(); });
    section.append(level.wrap, checkbox('WindowBuilder 사용 (없으면 학생에게 안내)', options.java.windowBuilder, value => { options.java.windowBuilder = value; save(); }),
      el('p', 'small-muted', 'mysql-connector-j 같은 라이브러리는 "소스 파일 관리 › JAR 연결"로 넣으면 프로젝트의 lib 폴더와 빌드 경로에 들어갑니다.'));
  } else {
    section.append(select('.NET Framework', options.csharp.framework, [['v4.7.2', '4.7.2 (대회)'], ['v4.8', '4.8'], ['v4.8.1', '4.8.1']], value => { options.csharp.framework = value; save(); }),
      select('EF 모델', options.csharp.efModel, [['student', '학생이 직접 생성 (ADO.NET 엔티티 데이터 모델 마법사)'], ['provided', '미리 만들어 제공 (소스 파일에 포함)']], value => { options.csharp.efModel = value; save(); }),
      el('p', 'small-muted', '소스 파일이 없으면 Visual Studio의 Windows Forms 앱(.NET Framework) 기본 템플릿(Program.cs, Form1)을 만듭니다. 같은 경로의 파일을 추가하면 교사 파일이 우선합니다.'));
  }
  section.append(select('사용할 DB', options.database.engine, [['none', '사용 안 함'], ['mysql', 'MySQL (localhost:3306)'], ['mssql', 'MSSQL (.\\SQLEXPRESS)']], async value => {
    // The structure was read from one server type; another engine needs its own definition.
    if (options.database.structure && value !== options.database.engine && !await confirmAction('DB 종류를 바꿀까요?', 'DB 종류 바꾸기', {
      detail: '확인한 구조와 데이터를 지웁니다. 정의 쿼리는 보존됩니다.', warning: true })) { rerender(); return; }
    if (value !== options.database.engine) { delete options.database.structure; delete options.database.data; }
    options.database.engine = value; save(); rerender();
  }));
  if (options.database.engine !== 'none') {
    const db = labeled('DB 이름', options.database.name); db.input.maxLength = 64;
    db.input.addEventListener('change', () => { if (db.input.value && !/^[\p{L}\p{N}_]+$/u.test(db.input.value)) { toast('DB 이름은 문자·숫자·밑줄만 사용할 수 있습니다.', 'error'); db.input.value = options.database.name; return; } options.database.name = db.input.value; save(); });
    const summary = el('p', 'small-muted', databaseSummary(options.database));
    section.append(db.wrap, summary, action('DB 정의·데이터 편집…', () => {
      if (!options.database.name) { toast('DB 이름을 먼저 정하세요.', 'error'); return; }
      openDbDesigner({ database: options.database, changed: () => { save(); summary.textContent = databaseSummary(options.database); } });
    }, 'button subtle'));
  }
  const result = el('div', 'external-ide-result');
  section.append(action(`${IDE_LABEL[lang]}에서 열어 보기 (교사 미리보기)`, async () => renderOpenResult(result, await preview()), 'button subtle'), result);
  host.append(section);
  return section;
}

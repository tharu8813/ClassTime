import { api, el, action, clear, toast, badge, showError, formatWhen } from './shared/dom.mjs';
import { svgIcon } from './shared/icons.mjs';
import { scorePresentation, createReviewLoader, checkCaseLabel } from './shared/gradebook-ux.mjs';
import { createIdeShell } from './shared/ide-shell.mjs';
import { readIdeSettings } from './shared/ide-settings.mjs';
import { applySyntaxTheme, editorOptionsFor } from './shared/editor-style.mjs';

// 과제 확인 window: the same IDE frame students solve problems in (custom title bar, activity bar,
// side views, file tabs, bottom panel, status bar), read-only, for one submission.
const STATE = { correct: ['정답', 'success'], wrong: ['오답', 'danger'], unattempted: ['미풀이', ''], deferred: ['추후 채점', 'warn'], error: ['검증 불가', 'warn'] };
const LANG = { java: 'java', py: 'python', c: 'cpp', cpp: 'cpp', h: 'cpp', hpp: 'cpp', cs: 'csharp', sql: 'sql', js: 'javascript', json: 'json', xml: 'xml' };
const languageOf = path => LANG[String(path).split('.').pop().toLowerCase()] || 'plaintext';
const when = iso => formatWhen(iso);
const who = p => `${p.grade ? `${p.grade}학년 ` : ''}${p.className || '-'}반 ${p.number || '-'}번 ${p.name || ''}`.trim();

export async function renderReviewWindow(root, monaco, id) {
  let ide = null, editor = null, diff = null, models = [], openVersion = 0;
  const load = createReviewLoader((channel, payload) => api.invoke(channel, payload));
  const dispose = () => { editor?.dispose(); diff?.dispose(); editor = diff = null; models.forEach(m => m.dispose()); models = []; };

  async function open(submissionId) {
    const version = ++openVersion;
    const { detail, mine, history } = await load(submissionId);
    if (version !== openVersion) return;
    if (!mine) throw new Error('현재 워크스페이스의 제출 기록을 확인할 수 없습니다. 성적 관리에서 다시 열어 주세요.');
    const scoreTitle = scorePresentation({ ...detail, official: mine.official, scoreEligible: mine.scoreEligible ?? detail.scoreEligible });
    dispose(); ide?.dispose(); clear(root);
    ide = createIdeShell({ role: 'teacher', roleLabel: '과제 확인', views: ['explorer', 'run'], panels: ['tests', 'problems'],
      viewLabels: { explorer: '문제 목록', run: '제출·확인 이력' }, panelNames: { tests: '테스트 결과', problems: '채점 요약' } });
    root.append(ide.element);
    ide.setSubtitle(`${who(detail.profile)} · 제출 ${detail.sequence}`);
    document.title = `과제 확인 · ${detail.profile.name} · 제출 ${detail.sequence}`;
    const s = detail.summary;
    const exportFile = async () => {
      const saved = await api.invoke('teacher:submission-export', { id: submissionId });
      if (saved) toast(`제출 ${detail.sequence} 시점을 저장했습니다. 학생이 [제출 파일로 복원]으로 열면 그때로 돌아갑니다.`, 'success');
    };
    ide.setMenus([
      { label: '파일', items: [{ label: '이 시점 복원용 파일 저장', run: exportFile }, { separator: true }, { label: '창 닫기', shortcut: 'Ctrl+W', run: () => window.close() }] },
      { label: '보기', items: [
        { label: '명령 팔레트', shortcut: 'Ctrl+Shift+P', run: () => ide.openPalette() },
        { label: '사이드 패널 접기/펼치기', shortcut: 'Ctrl+B', run: () => ide.toggleSidebar() },
        { label: '하단 패널 접기/펼치기', shortcut: 'Ctrl+J', run: () => ide.togglePanel() },
        { separator: true },
        { label: '문제 목록', run: () => ide.showView('explorer') },
        { label: '제출·확인 이력', run: () => ide.showView('run') }
      ] },
      { label: '제출', items: history.map(r => ({ label: `제출 ${r.sequence} · ${when(r.receivedAt)}${Number.isFinite(r.score) ? ` · ${r.score}점` : ''}`, checked: r.id === submissionId,
        run: () => r.id === submissionId || open(r.id).catch(showError) })) }
    ]);
    ide.setStatus('student', detail.profile.name, { icon: 'user', title: who(detail.profile) });
    ide.setStatus('score', Number.isFinite(detail.score) ? `${scoreTitle} ${detail.score}${s ? ` / ${s.maxScore}` : ''}점` : '점수 미확정', { tone: Number.isFinite(detail.score) ? 'ok' : 'warn', icon: 'chart' });
    if (s) ide.setStatus('counts', `푼 문제 ${s.attempted}/${s.total} · 정답 ${s.correct} · 오답 ${s.wrong}`, { icon: 'checkCircle' });
    ide.setStatus('received', `접수 ${when(detail.receivedAt)}`, { side: 'right', icon: 'history' });
    ide.setStatus('readonly', '읽기 전용', { side: 'right', icon: 'lock' });

    // -- 채점 요약 (panel) --
    const summary = ide.clearPanel('problems');
    const grid = el('dl', 'review-summary');
    for (const [label, value] of [[scoreTitle, Number.isFinite(detail.score) ? `${detail.score}${s ? ` / ${s.maxScore}` : ''}점` : '미확정'],
      ['푼 문제', s ? `${s.attempted} / ${s.total}` : '—'], ['맞은 문제', s ? s.correct : '—'], ['틀린 문제', s ? s.wrong : '—'], ['미풀이', s ? s.unattempted : '—']]) {
      const item = el('div', 'review-summary-item'); item.append(el('dt', '', label), el('dd', '', String(value))); grid.append(item);
    }
    summary.append(grid, el('p', 'small-muted', '채점 요약은 교사의 최근 재채점 결과입니다. 학생 확인 기록 및 제출한 코드는 아래에서 별도로 볼 수 있습니다.'));
    if (detail.status !== 'verified' && Number.isFinite(detail.score)) summary.append(el('p', 'warning-note', '최근 검증을 완료하지 못했습니다. 표시된 점수는 이전 기록입니다.'));
    if ((mine.scoreEligible ?? detail.scoreEligible) === false) summary.append(el('p', 'warning-note', '이 제출의 채점 결과는 공식 성적에 반영되지 않습니다.'));
    // Prompt-injection check (core/ai-guard.cjs): instructions to an AI grader, or invisible characters, in the
    // student's work. Shown as text only; the official score never comes from an AI.
    if (detail.promptGuard?.length) {
      const guard = el('section', 'review-guard');
      guard.append(el('strong', '', `AI 지시문·숨은 문자 의심 ${detail.promptGuard.length}건`),
        el('p', 'small-muted', '학생이 쓴 코드·답안에 AI 채점자에게 보내는 지시문이나 화면에 보이지 않는 제어 문자가 있습니다. 공식 점수에는 영향이 없지만, 이 코드를 AI 도구로 검토할 때는 이 부분을 지시가 아닌 학생 작성 내용으로 다루세요.'));
      const list = el('ul');
      for (const item of detail.promptGuard) list.append(el('li', '', `${item.location} ${item.line}행 · ${item.label}: ${item.excerpt}`));
      guard.append(list); summary.append(guard);
      ide.setStatus('guard', `AI 지시문 의심 ${detail.promptGuard.length}건`, { tone: 'warn', icon: 'warning', title: '채점 요약 패널에서 위치를 확인하세요.' });
    }
    if (!s) summary.append(el('p', 'small-muted', '풀이 집계가 없습니다. 성적 관리에서 재채점하면 표시됩니다.'));

    // -- 문제 목록 (side view) --
    const explorer = ide.clearView('explorer');
    const problems = detail.lessons.flatMap(lesson => lesson.problems.map(problem => ({ ...problem, lesson: lesson.title })));
    const rows = new Map();
    for (const lesson of detail.lessons) {
      explorer.append(el('div', 'review-tree-group', lesson.title));
      for (const problem of lesson.problems) {
        const [label, tone] = STATE[problem.result?.state] || ['미채점', ''];
        const row = el('button', `review-tree-row state-${problem.result?.state || 'none'}`); row.type = 'button';
        const dot = el('span', 'review-dot');
        row.append(dot, el('span', 'review-tree-name', problem.title), badge(label, tone),
          el('span', 'review-tree-meta', problem.result ? `${problem.result.score ?? '—'} / ${problem.result.maxScore}점 · 확인 ${problem.attempts.length}회` : `배점 ${problem.points}점`));
        row.addEventListener('click', () => select(problem));
        rows.set(problem.id, row); explorer.append(row);
      }
    }
    const footer = el('div', 'review-side-actions');
    footer.append(action('이 시점 복원용 파일 저장', exportFile, 'button primary full', 'export'));
    explorer.append(footer);

    // -- 제출·확인 이력 (side view) --
    const timeline = ide.clearView('run');
    timeline.append(el('div', 'review-tree-group', '이 학생의 제출'));
    for (const r of history) {
      const row = el('button', `review-tree-row${r.id === submissionId ? ' active' : ''}`); row.type = 'button';
      row.append(svgIcon('file'), el('span', 'review-tree-name', `제출 ${r.sequence}`), el('span', 'review-tree-meta', `${when(r.receivedAt)} · ${Number.isFinite(r.score) ? `${r.score}점` : '미확정'}`));
      row.addEventListener('click', () => { if (r.id !== submissionId) open(r.id).catch(showError); });
      timeline.append(row);
    }
    const attemptsGroup = el('div', 'review-attempts'); timeline.append(attemptsGroup);

    // -- editor area --
    const toolbar = el('div', 'review-toolbar');
    const source = el('select', 'field-input'); source.setAttribute('aria-label', '풀이 시점');
    const compareWrap = el('label', 'review-check'), compare = el('input'); compare.type = 'checkbox';
    compareWrap.append(compare, el('span', '', '시작 코드와 비교'));
    const sourceHint = el('span', 'small-muted');
    toolbar.append(svgIcon('history'), source, compareWrap, sourceHint);
    const host = el('div', 'review-editor');
    ide.editorArea.append(toolbar, host);

    let current = null, sources = [], fileIndex = 0;
    function select(problem) {
      current = problem; fileIndex = 0;
      for (const [pid, row] of rows) row.classList.toggle('active', pid === problem.id);
      sources = [{ value: 'final', label: '제출한 코드', files: problem.files.map(f => ({ path: f.path, content: f.content ?? '' })) }];
      if (problem.project) sources.push({ value: 'project', label: '외부 IDE 프로젝트', files: problem.project });
      problem.attempts.forEach((a, i) => sources.push({ value: `attempt-${i}`, label: `확인 ${i + 1}회 · ${when(a.startedAt)} · ${a.score === null ? a.status === 'system-error' ? '실행 오류' : '점수 없음' : `${a.score}점`}${a.passed ? ' · 통과' : ''}`, files: a.files }));
      clear(source);
      for (const item of sources) { const option = el('option', '', item.label); option.value = item.value; source.append(option); }
      source.value = 'final';
      // Attempts of this problem in the history view.
      clear(attemptsGroup);
      attemptsGroup.append(el('div', 'review-tree-group', `「${problem.title}」 확인 기록`));
      if (!problem.attempts.length) attemptsGroup.append(el('p', 'small-muted review-empty', '학생이 [확인]을 누른 기록이 없습니다.'));
      problem.attempts.forEach((a, i) => {
        const row = el('button', `review-tree-row state-${a.passed ? 'correct' : a.score === null ? 'error' : 'wrong'}`); row.type = 'button';
        row.append(el('span', 'review-dot'), el('span', 'review-tree-name', `확인 ${i + 1}회`), el('span', 'review-tree-meta', `${when(a.startedAt)} · ${a.score ?? '—'}점${a.passed ? ' · 통과' : ''}`));
        row.addEventListener('click', () => { source.value = `attempt-${i}`; paint(); });
        attemptsGroup.append(row);
      });
      paintTests(problem);
      paint();
    }
    function paintTests(problem) {
      const panel = ide.clearPanel('tests');
      const [label, tone] = STATE[problem.result?.state] || ['미채점', ''];
      const head = el('div', 'review-tests-head'); head.append(el('strong', '', `${problem.lesson} · ${problem.title}`), badge(label, tone));
      if (problem.result) head.append(el('span', 'small-muted', `교사 채점 ${problem.result.score ?? '—'} / ${problem.result.maxScore}점`));
      panel.append(head);
      if (problem.result?.error) panel.append(el('p', 'warning-note', problem.result.error));
      const list = el('ul', 'gradebook-test-list');
      for (const d of problem.result?.details || []) list.append(el('li', d.passed ? 'ok' : 'fail', `${d.passed ? '✔' : '✘'} ${d.name || '테스트'} · ${checkCaseLabel(d)}${d.message ? ` · ${d.message}` : ''}`));
      if (list.children.length) panel.append(list);
      else if (!problem.result?.error) panel.append(el('p', 'small-muted', problem.result?.state === 'unattempted' ? '학생이 풀지 않은 문제라 실행하지 않았습니다.' : '테스트 결과가 없습니다.'));
    }
    function paint() {
      const chosen = sources.find(item => item.value === source.value) || sources[0];
      if (!chosen) return;
      fileIndex = Math.min(fileIndex, Math.max(0, chosen.files.length - 1));
      clear(ide.tabStrip);
      const tabs = el('div', 'file-tabs');
      chosen.files.forEach((file, i) => {
        const tab = action('', () => { fileIndex = i; paint(); }, `file-tab${i === fileIndex ? ' selected' : ''}`);
        tab.append(svgIcon('file'), el('span', 'file-tab-label', file.path));
        tabs.append(tab);
      });
      ide.tabStrip.append(tabs);
      const file = chosen.files[fileIndex];
      clear(ide.breadcrumb);
      ide.breadcrumb.append(el('span', '', `${current.lesson} › ${current.title}${file ? ` › ${file.path}` : ''} · ${chosen.label}`));
      dispose(); clear(host);
      if (!file) { compare.disabled = true; sourceHint.textContent = '표시할 파일 없음'; host.append(el('p', 'muted review-empty', '표시할 파일이 없습니다.')); return; }
      const language = languageOf(file.path), settings = readIdeSettings(), look = editorOptionsFor(settings, language);
      const base = { theme: applySyntaxTheme(monaco, settings), readOnly: true, automaticLayout: true, fontSize: look.fontSize, fontFamily: look.fontFamily,
        fontLigatures: look.fontLigatures, lineHeight: look.lineHeight };
      const starter = current.files.find(f => f.path === file.path)?.starter;
      compare.disabled = typeof starter !== 'string';
      sourceHint.textContent = compare.disabled ? '이 파일의 시작 코드가 없습니다.' : compare.checked ? '왼쪽: 시작 코드 · 오른쪽: 선택한 풀이 시점' : chosen.label;
      if (compare.checked && typeof starter === 'string') {
        diff = monaco.editor.createDiffEditor(host, { ...base, renderSideBySide: true });
        models = [monaco.editor.createModel(starter, language), monaco.editor.createModel(file.content, language)];
        diff.setModel({ original: models[0], modified: models[1] });
      } else {
        models = [monaco.editor.createModel(file.content, language)];
        editor = monaco.editor.create(host, { ...base, model: models[0], minimap: { enabled: true } });
      }
    }
    source.addEventListener('change', () => { fileIndex = 0; paint(); });
    compare.addEventListener('change', paint);
    if (problems.length) select(problems.find(p => p.result?.state && p.result.state !== 'unattempted') || problems[0]);
    else host.append(el('p', 'muted review-empty', '이 제출에는 문제가 없습니다.'));
  }
  window.addEventListener('keydown', event => {
    if (!ide || !event.ctrlKey || event.shiftKey || event.altKey) return;
    if (event.key === 'b') { event.preventDefault(); ide.toggleSidebar(); }
    if (event.key === 'j') { event.preventDefault(); ide.togglePanel(); }
    if (event.key === 'w') { event.preventDefault(); window.close(); }
  });
  await open(id);
}

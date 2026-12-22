import { bindContextMenu, menuAction, buttonMenuAction, buttonMenuActions, copyMenuAction, textMenuActions, visibleText } from './context-menu.mjs';
import { el, clear } from './dom.mjs';
import { crashNote, testLabel } from './check-result.mjs';
import { checkCaseLabel } from './gradebook-ux.mjs';
import { describeGuiResult } from './gui-scenario.mjs';

// Render only the result returned by student:check. In particular, never reconstruct
// withheld scores, expected answers or test details from the lesson's original tests.
const MAX = 4000;
function outputText(value) {
  const text = String(value ?? '');
  if (text === '') return '(출력 없음)';
  return text.length > MAX ? text.slice(0, MAX) + '\n… (이후 생략)' : text;
}
function field(label, value, kind = '') {
  const box = el('div', 'student-check-field' + (kind ? ' ' + kind : ''));
  box.append(el('div', 'student-check-field-label', label), el('pre', 'student-check-value', outputText(value)));
  return box;
}
export function renderCheckMessage(host, message, tone = 'idle') {
  clear(host);
  const status = el('div', 'student-check-message ' + tone, message);
  status.setAttribute('role', tone === 'error' ? 'alert' : 'status');
  host.append(status);
  host.scrollTop = 0;
}
export function renderStudentCheck(host, { result, tests = [], language = 'java', minimal = false, practice = false, theory = false, title = '' }) {
  clear(host);
  // Reading to the end is one step, not a set of tests: show only that it was recorded.
  if (theory && result.passed) {
    const done = el('section', 'student-check-summary pass'), heading = el('div', 'student-check-summary-heading');
    done.setAttribute('role', 'status');
    heading.append(el('strong', 'student-check-outcome', '읽기 완료'));
    if (Number.isFinite(result.score) && !practice) heading.append(el('span', 'student-check-score', result.score + '점'));
    done.append(heading); if (title) done.append(el('div', 'student-check-title', title));
    host.append(done);
    return;
  }
  const details = result.details || [];
  const tone = result.infrastructure ? 'environment' : result.passed ? 'pass' : 'fail';
  const summary = el('section', 'student-check-summary ' + tone);
  summary.setAttribute('role', 'status');
  const heading = el('div', 'student-check-summary-heading');
  heading.append(el('strong', 'student-check-outcome', result.requiredControls ? '필수 폼·컨트롤 검사 실패' : result.infrastructure ? '채점 환경 오류' : practice ? (result.passed ? '연습 통과' : '연습 미통과') : result.passed ? '정답입니다' : '미통과'));
  // A practice check never changes the recorded score, so do not show one that looks earned.
  if (result.score !== undefined && !practice) heading.append(el('span', 'student-check-score', Number.isFinite(result.score) ? result.score + '점' : '채점 불가'));
  summary.append(heading);
  if (title) summary.append(el('div', 'student-check-title', title));
  if (!minimal && details.length && !result.infrastructure) {
    const passed = details.filter(d => d.passed).length;
    const counts = el('div', 'student-check-counts');
    counts.append(el('span', 'pass', '통과 ' + passed), el('span', passed < details.length ? 'fail' : '', '미통과 ' + (details.length - passed)),
      el('span', '', '전체 ' + details.length));
    const bar = el('div', 'student-check-bar');
    bar.setAttribute('aria-hidden', 'true');
    const segment = el('span', 'student-check-bar-pass');
    segment.style.width = (passed / details.length * 100) + '%';
    bar.append(segment);
    summary.append(counts, bar);
  }
  if (result.infrastructure && !practice) summary.append(el('p', 'student-check-note', result.requiredControls ? '필수 폼·컨트롤을 확인한 뒤 다시 시도하세요. 확인 횟수가 복구됩니다.' : '채점 환경 문제로 정답 여부를 판단하지 못했습니다. 확인 횟수가 복구됩니다.'));
  if (practice) summary.append(el('p', 'student-check-note', '연습 확인 · 제출용 점수와 진도는 그대로입니다.'));
  if (result.quiz) summary.append(el('p', 'student-check-note', '맞힌 항목: ' + result.quiz.correct + ' / ' + result.quiz.total));
  if (result.error) summary.append(field('확인 오류', result.error, 'error'));
  for (const note of result.notes || []) summary.append(el('p', 'student-check-note', note));
  for (const warning of result.warnings || []) summary.append(field('경고', warning, 'error'));
  host.append(summary);
  bindContextMenu(summary, () => textMenuActions(summary, '채점 결과 요약 복사'));
  if (!details.length) {
    host.append(el('p', 'student-check-message idle', '표시할 상세 테스트 결과가 없습니다.'));
    return;
  }
  const list = el('div', 'student-check-list');
  const shownBuilds = new Set();
  // Only the first failing case opens: with a build error or many failing tests, every card open at once
  // buries the first thing to fix under repeated output. The rest stay one click away.
  let failureOpened = false;
  const testsById = new Map(tests.map(test => [test.id, test]));
  details.forEach((d, index) => {
    const test = testsById.get(d.id);
    const card = el('details', 'student-check-case ' + (d.passed ? 'pass' : 'fail'));
    const header = el('summary', 'student-check-case-heading');
    const label = d.stage === 'answer' ? (d.label || '답안') :
      d.stage === 'compile' ? '빌드' : d.kind === 'gui' || test?.type === 'gui' ? '화면 테스트' : testLabel(test, index, language);
    header.append(el('span', 'student-check-number', String(index + 1).padStart(2, '0')),
      el('span', 'student-check-case-label', label), el('strong', 'student-check-case-status', checkCaseLabel(d)));
    card.append(header);
    bindContextMenu(card, () => [menuAction(card.open ? '상세 결과 접기' : '상세 결과 펼치기', () => { card.open = !card.open; }), ...textMenuActions(card, '표시된 테스트 결과 복사')]);
    const body = el('div', 'student-check-case-body');
    const error = d.error || d.stderr;
    if (error) {
      if (d.stage === 'compile' && shownBuilds.has(error)) body.append(el('p', 'student-check-note', '앞선 테스트와 같은 빌드 오류입니다.'));
      else body.append(field(d.stage === 'compile' ? '빌드 오류' : '오류 내용', error, 'error'));
      if (d.stage === 'compile') shownBuilds.add(error);
    }
    const reasons = [];
    if (d.timedOut) reasons.push('시간 제한을 초과했습니다.');
    if (d.memoryLimited) reasons.push('메모리 제한을 초과했습니다.');
    if (d.overflow) reasons.push('출력 크기 제한을 초과했습니다.');
    if (d.canceled) reasons.push('실행이 중지되었습니다.');
    if (crashNote(d.exitCode)) reasons.push('비정상 종료: ' + crashNote(d.exitCode));
    else if (Number.isFinite(d.exitCode) && d.exitCode !== 0) reasons.push('종료 코드: ' + d.exitCode);
    for (const reason of reasons) body.append(el('p', 'student-check-reason', reason));
    if (!minimal && d.stage !== 'compile' && d.stage !== 'answer' && d.compareOutput !== false && d.kind !== 'gui' && test?.type !== 'gui'
      && (d.expectedOutput !== undefined || d.stdout !== undefined)) {
      // Only show input when the returned feedback already exposes the expected output.
      // Do not display hidden/private test input or fall back to test.expectedOutput.
      if (d.expectedOutput !== undefined && test?.type === 'console' && test.visibility !== 'hidden' && typeof test.input === 'string') {
        const input = field('입력값', test.input);
        if (test.input === '') input.children[1].textContent = '(입력 없음)';
        body.append(input);
      }
      const comparison = el('div', 'student-check-comparison');
      if (d.expectedOutput !== undefined) comparison.append(field('예상 출력', d.expectedOutput, 'expected'));
      if (d.stdout !== undefined) comparison.append(field('실제 출력', d.stdout, d.passed ? 'expected' : 'actual'));
      body.append(comparison);
    }
    if (!minimal && d.gui) body.append(field('화면 테스트 결과', describeGuiResult(d.gui)));
    if (!minimal && d.database) {
      body.append(el('p', 'student-check-note', 'DB 검사: ' + (d.database.passed ? '일치' : '불일치') + (d.database.message ? ' · ' + d.database.message : '')));
      if (!d.database.passed && d.database.actual !== undefined) {
        const comparison = el('div', 'student-check-comparison');
        if (d.database.expected !== undefined) comparison.append(field('기대 DB 결과', d.database.expected, 'expected'));
        comparison.append(field('실제 DB 결과', d.database.actual, 'actual'));
        body.append(comparison);
      }
    }
    const explained = body.children.length > 0;
    if (!explained) body.append(el('p', 'student-check-note', d.passed ? '테스트를 통과했습니다.' : '추가로 표시할 상세 결과가 없습니다.'));
    card.append(body);
    card.open = !d.passed && explained && !failureOpened;
    if (card.open) failureOpened = true;
    list.append(card);
  });
  host.append(list);
  host.scrollTop = 0;
}

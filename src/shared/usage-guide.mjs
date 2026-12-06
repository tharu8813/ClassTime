// In-app help: the role's workflow, screen layout, key terms and shortcuts.
// Home screens show the workflow as numbered steps; the 도움말 menu opens the full guide.
import { el, action, createDialog, removeDialog } from './dom.mjs';
import { svgIcon } from './icons.mjs';
import { readIdeSettings } from './ide-settings.mjs';

export const USAGE_GUIDE = Object.freeze({
  student: {
    title: 'ClassTime Student 사용 방법',
    summary: '선생님이 보낸 수업 파일(.classtime)을 열어 문제를 풀고, 제출 파일(.classresult)을 만들어 선생님께 전달합니다.',
    steps: [
      ['수업 파일 열기', '선생님께 받은 .classtime 파일을 엽니다. 처음 열 때 이름·학년·반·번호와 비밀번호를 정합니다.'],
      ['문제 풀기', '왼쪽 문제 목록에서 문제를 고르고 코드를 작성합니다. [실행]으로 출력을 보고 [정답 확인]으로 채점합니다.'],
      ['제출 파일 만들기', '상단의 [제출 파일 만들기]로 .classresult 파일을 만들어 선생님께 전달합니다.']
    ],
    layout: [
      ['왼쪽 막대', '문제 목록 · 프로젝트 탐색기(여러 파일 문제) · 학습 기록(실행·제출 기록, 복원) · 문제 도구'],
      ['가운데', '코드 편집기와 실행·정답 확인 버튼. 객관식 문제는 답안 선택 화면이 나옵니다.'],
      ['오른쪽', '문제 설명과 클리오 AI 튜터. [설명 / AI 패널 전환]으로 바꾸고, [문제 설명 팝업]으로 따로 띄울 수 있습니다.'],
      ['아래 패널', '콘솔(프로그램 입출력) · 테스트 결과 · 진단(컴파일 오류). Ctrl+J로 접고 펼칩니다.']
    ],
    terms: [
      ['실행', '내 코드를 실행해 출력만 확인합니다. 횟수 제한이 없고 점수에 반영되지 않습니다.'],
      ['정답 확인', '선생님이 만든 테스트로 채점합니다. 남은 횟수가 표시되며, 모두 쓰면 점수에 반영되지 않는 연습 확인으로 바뀝니다.'],
      ['공식 채점 / 추후 채점', '평가 문제는 앱에서 정답을 알려주지 않습니다. 제출 파일을 받은 선생님이 채점합니다.'],
      ['자동 저장', '작성한 코드는 수업 파일에 자동으로 저장됩니다. 상태 표시줄에서 저장 상태를 확인하세요.'],
      ['처음부터 다시 풀기', '현재 문제의 코드를 시작 상태로 되돌립니다. 이미 사용한 정답 확인 횟수는 돌아오지 않습니다.'],
      ['집중 모드', '문제 목록과 패널을 숨겨 편집기를 넓게 씁니다. 다시 누르면 원래대로 돌아옵니다.']
    ],
    shortcuts: [['run', '실행'], ['check', '정답 확인'], ['stop', '실행 중지'], ['save', '저장'], ['format', '코드 정리'], ['palette', '명령 팔레트'], [null, '사이드바 표시/숨기기', 'Ctrl+B'], [null, '아래 패널 표시/숨기기', 'Ctrl+J']]
  },
  teacher: {
    title: 'ClassTime Editor 사용 방법',
    summary: '교사용 원본(.classworkspace)에서 문제와 채점 테스트를 만들고, 학생용 수업 파일(.classtime)로 배포한 뒤 학생 제출 파일(.classresult)을 채점합니다.',
    steps: [
      ['새 워크스페이스', '[새 워크스페이스]로 교사용 원본을 만들고 수업과 문제를 추가합니다.'],
      ['문제·테스트 작성', '문제 속성 · 시작 코드 · 채점 테스트 탭을 차례로 채웁니다. 코드 문제는 테스트가 있어야 배포됩니다.'],
      ['수업 파일 배포', '[학생 화면 미리보기]로 확인한 뒤 [학생용 수업 파일 만들기]로 .classtime 파일을 배포합니다.'],
      ['제출물 채점', '[성적 관리]에서 학생의 .classresult 파일을 가져와 채점하고 CSV로 저장합니다.']
    ],
    layout: [
      ['왼쪽 막대', '수업과 문제 · 프로젝트 탐색기 · 워크스페이스 설정 · 저장 이력 · 실행 환경 팩'],
      ['가운데', '선택한 문제의 문제 속성 · 시작 코드 · 채점 테스트 탭. 위쪽에 미리보기와 배포 버튼이 있습니다.'],
      ['위쪽 탭', '[워크스페이스]는 수업 편집, [성적 관리]는 학생 제출물 채점과 성적표입니다.'],
      ['문제 옆 ⚠ 표시', '채점 테스트가 없거나 배포에 필요한 항목이 빠진 문제입니다. 마우스를 올리면 이유가 보입니다.']
    ],
    terms: [
      ['.classworkspace', '교사용 원본입니다. 정답·비공개 테스트가 들어 있으므로 학생에게 주지 마세요.'],
      ['.classtime', '학생에게 배포하는 수업 파일입니다. 학생의 코드와 진도도 이 파일에 저장됩니다.'],
      ['.classresult', '학생이 만든 제출 파일입니다. 성적 관리에서 가져와 채점합니다.'],
      ['공개 / 비공개 테스트', '공개 테스트는 학생이 결과를 볼 수 있고, 비공개 테스트는 채점에만 쓰입니다.'],
      ['채점 방식', '학습(학생이 정답 확인으로 바로 채점), 과제(공개 테스트로 연습하고 교사가 공식 채점), 평가(학생은 답안만 제출하고 교사가 채점) 중에서 고릅니다.']
    ],
    shortcuts: [['save', '저장'], ['run', '실행'], ['stop', '실행 중지'], ['format', '코드 정리'], ['palette', '명령 팔레트'], [null, '탐색기 표시/숨기기', 'Ctrl+B'], [null, '패널 표시/숨기기', 'Ctrl+J']]
  }
});

function guideFor(role) { return USAGE_GUIDE[role === 'student' ? 'student' : 'teacher']; }

/** Numbered workflow steps for a home screen. `onHelp` adds a link to the full guide. */
export function renderWorkflowSteps(role, { onHelp } = {}) {
  const guide = guideFor(role);
  const section = el('section', 'workflow-steps');
  section.setAttribute('aria-label', '사용 순서');
  const header = el('div', 'workflow-steps-header');
  header.append(el('h2', '', '이렇게 사용해요'));
  if (onHelp) header.append(action('자세한 사용 방법', onHelp, 'button subtle compact', 'info'));
  const list = el('ol', 'workflow-step-list');
  for (const [index, [label, detail]] of guide.steps.entries()) {
    const item = el('li', 'workflow-step');
    item.append(el('span', 'workflow-step-number', String(index + 1)), el('strong', '', label), el('p', '', detail));
    list.append(item);
  }
  section.append(header, list);
  return section;
}

function definitionList(rows, className) {
  const list = el('dl', className);
  for (const [term, detail] of rows) list.append(el('dt', '', term), el('dd', '', detail));
  return list;
}

let openGuide = null;
/** Full usage guide dialog. Extra footer actions come from the caller (e.g. reopen the startup wizard). */
export function openUsageGuide(role, { extraActions = [] } = {}) {
  if (openGuide?.isConnected) { openGuide.focus(); return openGuide; }
  const guide = guideFor(role);
  const previous = document.activeElement;
  const dialog = createDialog('usage-guide-dialog', { labelledBy: 'usage-guide-title' });
  openGuide = dialog;
  const header = el('header', 'usage-guide-header');
  const title = el('h2', '', guide.title); title.id = 'usage-guide-title'; title.tabIndex = -1;
  const close = action('', () => dialog.close(), 'button subtle icon-only compact', 'close');
  close.setAttribute('aria-label', '도움말 닫기'); close.title = '닫기 (Esc)';
  header.append(title, close);
  const body = el('div', 'usage-guide-body');
  body.append(el('p', 'usage-guide-summary', guide.summary));
  const section = (heading, icon, content) => {
    const part = el('section', 'usage-guide-section');
    const h = el('h3', '', heading); h.prepend(svgIcon(icon));
    part.append(h, content); body.append(part);
  };
  const steps = el('ol', 'workflow-step-list compact');
  for (const [index, [label, detail]] of guide.steps.entries()) {
    const item = el('li', 'workflow-step');
    item.append(el('span', 'workflow-step-number', String(index + 1)), el('strong', '', label), el('p', '', detail));
    steps.append(item);
  }
  section('사용 순서', 'checkCircle', steps);
  section('화면 구성', 'panel', definitionList(guide.layout, 'usage-guide-terms'));
  section('알아두면 좋은 용어', 'book', definitionList(guide.terms, 'usage-guide-terms'));
  const keys = readIdeSettings().shortcuts;
  const shortcutRows = guide.shortcuts.map(([key, label, fixed]) => [label, fixed || keys[key] || '']).filter(([, value]) => value);
  const shortcutList = el('dl', 'usage-guide-shortcuts');
  for (const [label, value] of shortcutRows) {
    const keysNode = el('dd');
    for (const [i, part] of value.split('+').entries()) { if (i) keysNode.append('+'); keysNode.append(el('kbd', '', part)); }
    shortcutList.append(el('dt', '', label), keysNode);
  }
  section('단축키', 'settings', shortcutList);
  body.append(el('p', 'small-muted', '단축키는 앱 설정 → 단축키에서 바꿀 수 있습니다. 명령 팔레트에서는 모든 기능을 이름으로 검색해 실행할 수 있습니다.'));
  const footer = el('footer', 'usage-guide-footer');
  for (const { label, icon, run } of extraActions) footer.append(action(label, () => { dialog.close(); run(); }, 'button subtle', icon));
  footer.append(action('닫기', () => dialog.close(), 'button primary'));
  dialog.append(header, body, footer);
  dialog.addEventListener('keydown', event => event.stopPropagation());
  dialog.addEventListener('close', () => { openGuide = null; removeDialog(dialog, previous); }, { once: true });
  document.body.append(dialog);
  dialog.showModal();
  title.focus();
  return dialog;
}

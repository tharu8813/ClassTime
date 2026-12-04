import { el, toast } from './dom.mjs';
import { svgIcon } from './icons.mjs';
import { isQuiz } from './quiz.mjs';

// 문제 작성 > AI (docs/AI_ASSIST.md). The teacher's approval for the student AI tutor ([학생 AI 질문 허용],
// problem.aiHelp) and quick requests that open the floating AI 도우미 (src/shared/ai-assistant.mjs) with the
// request ready; the AI 도우미 itself reads and changes the workspace.
const CODE_ASKS = [
  ['문제 설명 다듬기', 'book', '지금 보고 있는 문제의 설명을 학생이 이해하기 쉽게 다듬어 줘. 입력·출력 형식과 제한도 분명히 적어 줘.'],
  ['힌트 쓰기', 'info', '지금 보고 있는 문제에 답을 알려 주지 않는 단계별 힌트를 써 줘.'],
  ['예제 입출력', 'terminal', '지금 보고 있는 문제에 예제 입출력 2~3개를 추가해 줘.'],
  ['시작 코드', 'code', '지금 보고 있는 문제의 학생 시작 코드를 만들어 줘. 정답 로직은 넣지 마.'],
  ['채점 테스트', 'checkCircle', '지금 보고 있는 문제에 경계값을 포함한 채점 테스트를 추가하고, 그 테스트를 통과하는 테스트 기준 코드도 작성해 줘. 기대 출력은 기준 코드와 정확히 맞춰 줘.'],
  ['문제 검토', 'search', '지금 보고 있는 문제를 검토해서 설명·테스트·시작 코드의 문제점을 알려 줘. 고치기 전에 먼저 물어봐 줘.']
];
const QUIZ_ASKS = [
  ['문제 설명 다듬기', 'book', '지금 보고 있는 문제의 설명을 학생이 이해하기 쉽게 다듬어 줘.'],
  ['문항·정답 만들기', 'checkCircle', '지금 보고 있는 퀴즈 문제의 문항과 정답을 만들어 줘.'],
  ['힌트 쓰기', 'info', '지금 보고 있는 문제에 정답을 직접 알려 주지 않는 힌트를 써 줘.'],
  ['문제 검토', 'search', '지금 보고 있는 문제를 검토해서 모호한 점이나 정답 오류를 알려 줘. 고치기 전에 먼저 물어봐 줘.']
];
const THEORY_ASKS = [QUIZ_ASKS[0], ['문제 검토', 'search', '지금 보고 있는 이론 본문을 검토해서 설명이 모호하거나 틀린 부분을 알려 줘. 고치기 전에 먼저 물어봐 줘.']];
export const askAiAssistant = prompt => globalThis.dispatchEvent?.(new CustomEvent('classtime:ai-assistant', { detail: { prompt } }));

export function renderAiAuthoring(host, { problem, changed, card }) {
  const box = card('AI', '오른쪽 위 [AI 도우미]가 워크스페이스 전체를 읽고 수업·문제를 추가·수정·삭제할 수 있습니다.', 'authoring-ai');
  // Teacher approval for the student tutor.
  const allowLine = el('label', 'ai-allow');
  const allow = el('input'); allow.type = 'checkbox'; allow.checked = problem.aiHelp === true;
  allow.addEventListener('change', () => {
    if (allow.checked) problem.aiHelp = true; else delete problem.aiHelp;
    changed();
    toast(allow.checked ? '학생이 이 문제에서 AI 도우미에게 질문할 수 있습니다. 학생용 수업 파일을 다시 배포하면 적용됩니다.' : '이 문제에서 학생 AI 질문을 막았습니다.', 'success');
  });
  const allowText = el('span', 'ai-allow-text');
  allowText.append(el('strong', '', '학생 AI 질문 허용 (교사 승인)'),
    el('span', 'small-muted', '켜면 학생이 이 문제에서만 별도 창으로 AI에게 질문할 수 있습니다. 어떤 AI·모델을 쓸지는 학생이 자기 계정으로 직접 고릅니다. AI는 정답·풀이 코드를 알려 주지 않고, 질문 기록은 학생의 학습 기록에 남습니다.'));
  allowLine.append(allow, allowText);
  const asks = el('div', 'ai-quick-asks');
  for (const [label, icon, prompt] of problem.type === 'theory' ? THEORY_ASKS : isQuiz(problem) ? QUIZ_ASKS : CODE_ASKS) {
    const button = el('button', 'ai-quick-ask'); button.type = 'button';
    button.append(svgIcon(icon), el('span', '', label));
    button.addEventListener('click', () => askAiAssistant(prompt));
    asks.append(button);
  }
  box.append(allowLine, el('p', 'small-muted ai-quick-title', 'AI 도우미에게 맡기기'), asks);
}

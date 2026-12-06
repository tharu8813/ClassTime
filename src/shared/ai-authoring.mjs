import { el, labeled, toast } from './dom.mjs';

// Problem-specific, public instructions for the student tutor.
export function renderAiAuthoring(host, { problem, changed, card }) {
  const box = card('학생 클리오 AI', '이 문제에서 학생이 클리오 AI를 사용할 수 있는지 설정합니다.', 'authoring-ai');
  const allowLine = el('label', 'ai-allow');
  const allow = el('input'); allow.type = 'checkbox'; allow.checked = problem.aiHelp === true;
  allow.addEventListener('change', () => {
    if (allow.checked) problem.aiHelp = true; else delete problem.aiHelp;
    changed();
    toast(allow.checked ? '학생이 이 문제에서 클리오 AI에게 질문할 수 있습니다. 학생용 수업 파일을 다시 배포하면 적용됩니다.' : '이 문제에서 학생 AI 질문을 막았습니다.', 'success');
  });
  const allowText = el('span', 'ai-allow-text');
  allowText.append(el('strong', '', '학생 AI 질문 허용 (교사 승인)'),
    el('span', 'small-muted', '일반 연습 문제에서 힌트와 설명을 제공하려면 켜세요. 평가 문제에서 Clio 질문을 제한하려면 끄세요. AI는 정답·완성 풀이 대신 학습을 돕고 질문 기록은 학생의 학습 기록에 남습니다. 이 설정은 ClassTime 내부 AI에 적용되며 외부 AI 사용까지 차단하지 않습니다.'));
  allowLine.append(allow, allowText);
  box.append(allowLine);

  const guidance = card('학생 클리오 AI 측 추가 요청', '학생이 이 문제에서 질문할 때마다 AI가 참고하는 교사의 지도 지침입니다. 학생에게 공개되므로 정답이나 개인정보를 적지 마세요.');
  const field = labeled('추가 요청', problem.aiTutorGuidance || '', true);
  field.input.rows = 5;
  field.input.maxLength = 2000;
  field.input.placeholder = '예: 반복문을 중심으로 설명하고, 학생이 먼저 직접 생각하도록 한 단계씩 힌트를 제공하세요.';
  field.input.addEventListener('input', () => {
    const value = field.input.value;
    if (value.trim()) problem.aiTutorGuidance = value; else delete problem.aiTutorGuidance;
    changed();
  });
  guidance.append(field.wrap, el('p', 'small-muted', '최대 2,000자 · 기본 정답 보호 규칙은 유지됩니다. 변경 사항은 학생용 수업 파일을 다시 배포하면 적용됩니다.'));
}

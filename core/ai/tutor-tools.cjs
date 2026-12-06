'use strict';

// Shared vocabulary for the student's composer and the trusted tutor request.
const ANNOTATION_TOOLS = Object.freeze([
  {
    "id": "diagnosis",
    "token": "@진단",
    "label": "AI 진단",
    "hint": "의심되는 코드 위치와 확인할 원인을 표시합니다.",
    "category": "코드 분석"
  },
  {
    "id": "relation",
    "token": "@연결",
    "label": "코드 관계",
    "hint": "선언·사용 및 호출·정의 위치를 순서대로 표시합니다.",
    "category": "코드 분석"
  },
  {
    "id": "flow",
    "token": "@흐름",
    "label": "실행 흐름",
    "hint": "개념적 실행 순서를 번호와 설명으로 표시합니다.",
    "category": "코드 분석"
  },
  {
    "id": "question",
    "token": "@질문",
    "label": "인라인 질문",
    "hint": "생각해 볼 질문을 코드에 붙입니다.",
    "category": "학습"
  },
  {
    "id": "bookmark",
    "token": "@북마크",
    "label": "코드 북마크",
    "hint": "복습할 코드 위치를 저장합니다.",
    "category": "학습"
  },
  {"id":"focus","token":"@집중","label":"코드 집중","hint":"관련 코드만 강조하고 나머지를 흐리게 표시합니다.","category":"코드 분석"},
  {"id":"hint","token":"@힌트","label":"단계별 힌트","hint":"코드에 연결된 힌트를 한 단계씩 확인합니다.","category":"학습"},
  {"id":"checklist","token":"@체크리스트","label":"학습 체크리스트","hint":"코드 위치와 연결된 자기 점검 목록을 만듭니다.","category":"학습"},
  {"id":"trace","token":"@변수","label":"변수 변화 시각화","hint":"간단한 정수 코드의 단계별 계산을 시각화합니다.","category":"시각화"},
  {"id":"structure","token":"@구조","label":"코드 구조도","hint":"클래스·메서드 등 코드 구조를 카드로 정리합니다.","category":"시각화"},
  {"id":"concept","token":"@개념","label":"개념 툴팁","hint":"코드 용어에 마우스를 올리면 개념을 설명합니다.","category":"학습"},
  {"id":"error-trace","token":"@오류추적","label":"오류 원인 추적","hint":"현재 진단 메시지와 관련 코드 위치를 연결합니다.","category":"코드 분석"},
  {"id":"compare","token":"@비교","label":"코드 수정 전후 비교","hint":"직전 질문 이후 바뀐 코드의 실제 차이를 확인합니다.","category":"시각화"},
  {"id":"understanding","token":"@이해도","label":"이해도 확인","hint":"작성한 코드에 대한 자기 설명 질문을 만듭니다.","category":"복습"},
  {"id":"review","token":"@복습","label":"맞춤형 복습","hint":"현재 코드와 질문에서 확인할 개념을 정리합니다.","category":"복습"},
  {"id":"practice","token":"@연습","label":"유사 연습 문제","hint":"현재 과제와 다른 짧은 연습 문제를 만듭니다.","category":"복습"}
].map(Object.freeze));
const TOOL_MENTIONS = Object.freeze([
  Object.freeze({ id: 'comment', token: '@주석', hint: '편집 가능한 코드에 설명 주석을 추가합니다.' }),
  Object.freeze({ id: 'highlight', token: '@하이라이트', hint: '관련 코드의 줄이나 일부를 강조합니다.' }),
  Object.freeze({ id: 'note', token: '@하이라이트+메모', hint: '관련 코드를 강조하고 팝업 메모를 붙입니다.' }),
  ...ANNOTATION_TOOLS
]);

const tokens = new Map(TOOL_MENTIONS.map(tool => [tool.token, tool.id]));
tokens.set('@메모', 'note');

function parseToolMentions(text) {
  const found = new Set();
  for (const match of String(text ?? '').matchAll(/(?:^|\s)(@하이라이트\+메모|@하이라이트|@주석|@메모|@진단|@연결|@흐름|@질문|@북마크|@집중|@힌트|@체크리스트|@변수|@구조|@개념|@오류추적|@비교|@이해도|@복습|@연습)(?=$|[\s.,!?;:])/gu)) {
    found.add(tokens.get(match[1]));
  }
  return [...found];
}

function toolMentionQuery(text, caret) {
  const before = String(text ?? '').slice(0, caret);
  const match = before.match(/(?:^|\s)@([가-힣ㄱ-ㅎㅏ-ㅣa-zA-Z+]*)$/u);
  if (!match) return null;
  const query = match[1].toLowerCase();
  const items = TOOL_MENTIONS.filter(tool => tool.token.slice(1).includes(query) || tool.label?.includes(query) || tool.category?.includes(query) ||
    (tool.id === 'note' && '메모'.includes(query)));
  return items.length ? { start: before.length - query.length - 1, items } : null;
}

const STUDY_KINDS = Object.freeze(['hint','checklist','trace','structure','compare','understanding','review','practice']);
module.exports = { TOOL_MENTIONS, ANNOTATION_TOOLS, STUDY_KINDS, parseToolMentions, toolMentionQuery };

'use strict';

// Shared vocabulary for the student's composer and the trusted tutor request.
const TOOL_MENTIONS = Object.freeze([
  Object.freeze({ id: 'comment', token: '@주석', hint: '편집 가능한 코드에 설명 주석을 추가합니다.' }),
  Object.freeze({ id: 'highlight', token: '@하이라이트', hint: '관련 코드의 줄이나 일부를 강조합니다.' }),
  Object.freeze({ id: 'note', token: '@하이라이트+메모', hint: '관련 코드를 강조하고 팝업 메모를 붙입니다.' })
]);

const tokens = new Map(TOOL_MENTIONS.map(tool => [tool.token, tool.id]));
tokens.set('@메모', 'note');

function parseToolMentions(text) {
  const found = new Set();
  for (const match of String(text ?? '').matchAll(/(?:^|\s)(@하이라이트\+메모|@하이라이트|@주석|@메모)(?=$|[\s.,!?;:])/gu)) {
    found.add(tokens.get(match[1]));
  }
  return [...found];
}

function toolMentionQuery(text, caret) {
  const before = String(text ?? '').slice(0, caret);
  const match = before.match(/(?:^|\s)@([가-힣ㄱ-ㅎㅏ-ㅣa-zA-Z+]*)$/u);
  if (!match) return null;
  const query = match[1].toLowerCase();
  const items = TOOL_MENTIONS.filter(tool => tool.token.slice(1).includes(query) ||
    (tool.id === 'note' && '메모'.includes(query)));
  return items.length ? { start: before.length - query.length - 1, items } : null;
}

module.exports = { TOOL_MENTIONS, parseToolMentions, toolMentionQuery };

'use strict';
// Only application-bundled, allowlisted skills may be loaded. Never accept a path,
// workspace attachment, or user-authored skill as executable instructions.
const fs = require('node:fs');
const path = require('node:path');
const CATALOG = Object.freeze([
  {
    "id": "learning-guide",
    "role": "common",
    "description": "개념 설명, 디버깅, 학습 힌트"
  },
  {
    "id": "code-highlight",
    "role": "student",
    "description": "기존 코드 위치 강조"
  },
  {
    "id": "code-note",
    "role": "student",
    "description": "코드 위치에 연결한 팝업 메모"
  },
  {
    "id": "code-comment",
    "role": "student",
    "description": "편집 가능한 코드에 설명 주석 작성"
  },
  {
    "id": "workspace-management",
    "role": "teacher",
    "description": "수업·워크스페이스 추가, 수정, 삭제, 이동"
  },
  {
    "id": "problem-authoring",
    "role": "teacher",
    "description": "문제 작성, 설정, 시작 코드, 퀴즈"
  },
  {
    "id": "test-authoring",
    "role": "teacher",
    "description": "채점 테스트, 예제, 기준 코드"
  },
  {
    "id": "external-ide",
    "role": "teacher",
    "description": "Java Eclipse 및 C# Visual Studio 프로젝트 설정"
  },
  {
    "id": "author-description",
    "role": "teacher",
    "description": "교사 빠른 작성: description",
    "quickOnly": true
  },
  {
    "id": "author-hint",
    "role": "teacher",
    "description": "교사 빠른 작성: hint",
    "quickOnly": true
  },
  {
    "id": "author-examples",
    "role": "teacher",
    "description": "교사 빠른 작성: examples",
    "quickOnly": true
  },
  {
    "id": "author-starter",
    "role": "teacher",
    "description": "교사 빠른 작성: starter",
    "quickOnly": true
  },
  {
    "id": "author-solution",
    "role": "teacher",
    "description": "교사 빠른 작성: solution",
    "quickOnly": true
  },
  {
    "id": "author-tests",
    "role": "teacher",
    "description": "교사 빠른 작성: tests",
    "quickOnly": true
  },
  {
    "id": "author-test-code",
    "role": "teacher",
    "description": "교사 빠른 작성: testCode",
    "quickOnly": true
  },
  {
    "id": "author-quiz",
    "role": "teacher",
    "description": "교사 빠른 작성: quiz",
    "quickOnly": true
  },
  {
    "id": "author-review",
    "role": "teacher",
    "description": "교사 빠른 작성: review",
    "quickOnly": true
  }
].map(Object.freeze));
const MAX_SKILLS = 8;
const MARKER = '[[CLIO_SKILLS:';
function available(role, canFocus = true, quickAuthoring = false) {
  if (role !== 'teacher' && role !== 'student') throw new Error('Invalid Clio skill role');
  return CATALOG.filter(s => quickAuthoring ? role === 'teacher' && s.quickOnly : !s.quickOnly && (s.role === 'common' || (s.role === role && (role !== 'student' || canFocus))));
}
function createSession(role, { canFocus = true, quickAuthoring = false } = {}) {
  const entries = available(role, canFocus, quickAuthoring);
  const allowed = new Map(entries.map(s => [s.id, s]));
  const loaded = new Map();
  return Object.freeze({
    catalog: () => entries.filter(s => !loaded.has(s.id)).map(s => s.id + ': ' + s.description).join('\n'),
    allowed: () => entries.map(s => s.id),
    has: id => loaded.has(id),
    load(ids) {
      const added = [], rejected = [];
      for (const id of Array.isArray(ids) ? ids.slice(0, MAX_SKILLS) : []) {
        if (typeof id !== 'string' || !allowed.has(id)) { rejected.push('지원하지 않는 Skill'); continue; }
        if (loaded.has(id)) continue;
        if (loaded.size >= MAX_SKILLS) { rejected.push('Skill 한도 초과'); continue; }
        const body = fs.readFileSync(path.join(__dirname, 'skills', id, 'SKILL.md'), 'utf8');
        if (body.length > 16000) throw new Error('Clio Skill is too large: ' + id);
        loaded.set(id, body);
        added.push(id);
      }
      return { added, rejected };
    },
    prompt: () => [...loaded].map(([id, body]) => '[Clio Skill: ' + id + ']\n' + body).join('\n\n'),
    names: () => [...loaded.keys()]
  });
}
// The existing provider-neutral text/JSON reply is also a discovery channel.
// A discovery response is internal only, never shown to the student or executed.
function parseDiscovery(reply) {
  const text = String(reply ?? '').trim();
  if (!text.includes(MARKER)) return null;
  const match = /^\[\[CLIO_SKILLS:([a-z][a-z-]*(?:\s*,\s*[a-z][a-z-]*)*)\]\]$/.exec(text);
  return match ? match[1].split(',').map(s => s.trim()).slice(0, MAX_SKILLS) : [];
}
module.exports = { createSession, parseDiscovery };

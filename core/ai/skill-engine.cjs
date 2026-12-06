'use strict';
// Only application-bundled, allowlisted skills may be loaded. Never accept a path,
// workspace attachment, or user-authored skill as executable instructions.
const fs = require('node:fs');
const path = require('node:path');
const { estimateTokens } = require('./context.cjs');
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
  {"id":"code-diagnosis","role":"student","description":"의심되는 코드 위치와 확인할 원인을 표시합니다."},
  {"id":"code-relation","role":"student","description":"선언·사용 및 호출·정의 위치를 순서대로 표시합니다."},
  {"id":"code-flow","role":"student","description":"개념적 실행 순서를 번호와 설명으로 표시합니다."},
  {"id":"code-question","role":"student","description":"생각해 볼 질문을 코드에 붙입니다."},
  {"id":"code-bookmark","role":"student","description":"복습할 코드 위치를 저장합니다."},
  {"id":"code-focus","role":"student","description":"관련 코드만 강조하고 나머지를 흐리게 표시합니다."},
  {"id":"code-hint","role":"student","description":"코드에 연결된 힌트를 한 단계씩 확인합니다."},
  {"id":"code-checklist","role":"student","description":"코드 위치와 연결된 자기 점검 목록을 만듭니다."},
  {"id":"code-trace","role":"student","description":"간단한 정수 코드의 단계별 계산을 시각화합니다."},
  {"id":"code-structure","role":"student","description":"클래스·메서드 등 코드 구조를 카드로 정리합니다."},
  {"id":"code-concept","role":"student","description":"코드 용어에 마우스를 올리면 개념을 설명합니다."},
  {"id":"code-error-trace","role":"student","description":"현재 진단 메시지와 관련 코드 위치를 연결합니다."},
  {"id":"code-compare","role":"student","description":"직전 질문 이후 바뀐 코드의 실제 차이를 확인합니다."},
  {"id":"code-understanding","role":"student","description":"작성한 코드에 대한 자기 설명 질문을 만듭니다."},
  {"id":"code-review","role":"student","description":"현재 코드와 질문에서 확인할 개념을 정리합니다."},
  {"id":"code-practice","role":"student","description":"현재 과제와 다른 짧은 연습 문제를 만듭니다."},
  {
    "id": "workspace-management",
    "role": "teacher",
    "description": "수업·워크스페이스 추가, 수정, 삭제, 이동"
  },
  {
    "id": "problem-authoring",
    "role": "teacher",
    "description": "문제 작성, 프로젝트 파일·폴더·권한, 라이브러리, 설정, 퀴즈"
  },
  {
    "id": "test-authoring",
    "role": "teacher",
    "description": "채점 테스트, 예제, 기준 코드, 평가 운영 모드·본인 확인"
  },
  {
    "id": "external-ide",
    "role": "teacher",
    "description": "Java Eclipse 및 C# Visual Studio 프로젝트·DB 설정"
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
const MAX_SKILL_TOKENS = 12000;
const section = (id, spec) => '[Clio Skill: ' + id + ']\n' + spec.body;
const skillTokens = entries => estimateTokens([...entries].map(([id, spec]) => section(id, spec)).join('\n\n'));
const MARKER = '[[CLIO_SKILLS:';
const cache = new Map();
// Restricted YAML front matter for bundled immutable files. The catalog
// remains the authorization boundary; metadata cannot grant new roles.
function metadata(id) {
  if (cache.has(id)) return cache.get(id);
  const entry = CATALOG.find(s => s.id === id);
  if (!entry) throw new Error('Unknown Clio Skill: ' + id);
  const text = fs.readFileSync(path.join(__dirname, 'skills', id, 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
  if (text.length > 16000) throw new Error('Clio Skill is too large: ' + id);
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  if (!match) throw new Error('Invalid Skill metadata: ' + id);
  const fields = Object.create(null);
  for (const line of match[1].split('\n')) {
    const parsed = /^([a-z]+):\s*(.*)$/.exec(line);
    if (!parsed || Object.hasOwn(fields, parsed[1])) throw new Error('Invalid Skill field: ' + id);
    fields[parsed[1]] = parsed[2];
  }
  const array = key => {
    const value = /^\[([^\]]*)\]$/.exec(fields[key] || '');
    if (!value) throw new Error('Invalid Skill array: ' + id + '/' + key);
    const list = value[1].trim() ? value[1].split(',').map(v => v.trim()) : [];
    if (list.some(v => !/^[a-z][a-z0-9_-]*$/.test(v)) || new Set(list).size !== list.length) throw new Error('Invalid Skill list: ' + id);
    return Object.freeze(list);
  };
  const roles = array('roles'), dependencies = array('dependencies'), tools = array('tools');
  const expected = entry.role === 'common' ? ['teacher','student'] : [entry.role];
  if (fields.name !== id || !/^\d+\.\d+\.\d+$/.test(fields.version || '') || roles.length !== expected.length || !expected.every(role => roles.includes(role))) throw new Error('Invalid Skill identity: ' + id);
  const result = Object.freeze({ id, version: fields.version, roles, dependencies, tools, body: match[2].trim() });
  cache.set(id, result);
  return result;
}
function bindingsFor(role) {
  const result = Object.create(null);
  for (const entry of available(role)) {
    for (const tool of metadata(entry.id).tools) {
      if (Object.hasOwn(result, tool)) throw new Error('Duplicate Clio tool binding: ' + tool);
      result[tool] = entry.id;
    }
  }
  return Object.freeze(result);
}
function available(role, canFocus = true, quickAuthoring = false) {
  if (role !== 'teacher' && role !== 'student') throw new Error('Invalid Clio skill role');
  return CATALOG.filter(s => quickAuthoring ? role === 'teacher' && s.quickOnly : !s.quickOnly && (s.role === 'common' || (s.role === role && (role !== 'student' || canFocus))));
}
function createSession(role, { canFocus = true, quickAuthoring = false, maxSkillTokens = MAX_SKILL_TOKENS } = {}) {
  if (!Number.isSafeInteger(maxSkillTokens) || maxSkillTokens < 1 || maxSkillTokens > MAX_SKILL_TOKENS) throw new Error('Invalid Skill token budget');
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
        const pending = new Map(), visiting = new Set();
        const resolve = name => {
          if (!allowed.has(name)) throw new Error('Skill dependency not allowed: ' + name);
          if (loaded.has(name) || pending.has(name)) return;
          if (visiting.has(name)) throw new Error('Circular Skill dependency: ' + name);
          visiting.add(name);
          const spec = metadata(name);
          for (const dep of spec.dependencies) resolve(dep);
          visiting.delete(name);
          pending.set(name, spec);
        };
        try {
          resolve(id);
          if (loaded.size + pending.size > MAX_SKILLS) { rejected.push('Skill 한도 초과'); continue; }
          if (skillTokens([...loaded, ...pending]) > maxSkillTokens) { rejected.push('Skill 토큰 한도 초과'); continue; }
          for (const [name, spec] of pending) { loaded.set(name, spec); added.push(name); }
        } catch { rejected.push('Skill 로드 실패: ' + id); }
      }
      return { added, rejected };
    },
    prompt: () => [...loaded].map(([id, spec]) => section(id, spec)).join('\n\n'),
    manifest: () => [...loaded].map(([id, spec]) => ({ id, version: spec.version, dependencies: [...spec.dependencies], estimatedTokens: estimateTokens(section(id, spec)) })),
    usage: () => ({ estimatedTokens: skillTokens(loaded), budget: maxSkillTokens }),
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
module.exports = { createSession, parseDiscovery, metadata, bindingsFor };

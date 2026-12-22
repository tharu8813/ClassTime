'use strict';
// 강의 운영(교사 온라인 관리)과 학생별 문제 목록 정리: 수업(교시) 순서로 묶기, 상태 집계, 왼쪽 메뉴 배지.
const test = require('node:test');
const assert = require('node:assert/strict');

const workspace = {
  lessons: [
    { id: 'L1', title: '1교시 입문', problems: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] },
    { id: 'L2', title: '2교시 반복문', problems: [{ id: 'd' }, { id: 'e' }] },
    { id: 'L3', title: '3교시 비어 있음', problems: [{ id: 'f' }] }
  ]
};

const item = (problemId, extra = {}) => ({ problemId: `cloud-${problemId}`, localProblemId: problemId, problemTitle: `문제 ${problemId}`, state: 'not_started', officialPassed: null, ...extra });

test('학생 문제 목록을 강의의 수업·문제 순서로 묶고 번호를 붙인다', async () => {
  const { groupLiveProblems } = await import('../src/shared/live-learning-ui.mjs');
  // The server returns them in any order; unknown problems (deleted, not synced) go last by title.
  const items = [item('e'), item('zz', { localProblemId: null, problemTitle: '나중 문제' }), item('b'), item('d'), item('a'),
    item('yy', { localProblemId: null, problemTitle: '가 문제' })];
  const groups = groupLiveProblems(items, workspace);
  assert.deepEqual(groups.map(group => group.title), ['1교시 입문', '2교시 반복문', '기타 문제'], 'empty lessons are left out');
  assert.deepEqual(groups[0].items.map(entry => [entry.item.localProblemId, entry.number]), [['a', '1-1'], ['b', '1-2']]);
  assert.deepEqual(groups[1].items.map(entry => [entry.item.localProblemId, entry.number]), [['d', '2-1'], ['e', '2-2']]);
  assert.deepEqual(groups[2].items.map(entry => [entry.item.problemTitle, entry.number]), [['가 문제', ''], ['나중 문제', '']]);
});

test('워크스페이스가 없으면 한 묶음으로 보여 준다', async () => {
  const { groupLiveProblems } = await import('../src/shared/live-learning-ui.mjs');
  const groups = groupLiveProblems([item('b'), item('a')], null);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].title, '문제');
});

test('문제 상태를 정답·오답·채점 대기·푸는 중·시작 전으로 하나씩 센다', async () => {
  const { liveProblemStatus, countLiveProblems } = await import('../src/shared/live-learning-ui.mjs');
  const items = [
    item('a', { state: 'locally_passed' }),
    item('b', { officialPassed: false }),
    item('c', { deferredGrading: true, draftRevision: 3, liveGrade: { passed: true, reviewedRevision: 2 } }), // 고친 뒤 다시 채점 대기
    item('d', { deferredGrading: true, draftRevision: 3, liveGrade: { passed: false, reviewedRevision: 3 } }),
    item('e', { state: 'in_progress', draftRevision: 1 }),
    item('f')
  ];
  assert.deepEqual(items.map(liveProblemStatus), ['correct', 'wrong', 'pending', 'wrong', 'working', 'not_started']);
  assert.deepEqual(countLiveProblems(items), { all: 6, correct: 1, wrong: 2, pending: 1, working: 1, not_started: 1 });
});

test('강의 운영 왼쪽 메뉴 배지는 게시 상태와 승인 대기 수를 보인다', async () => {
  const { onlineMenuBadges, onlineManagePageFor, ONLINE_MANAGE_PAGES, ONLINE_MANAGE_LABELS } = await import('../src/teacher-online-manage.mjs');
  assert.deepEqual(onlineMenuBadges(null), {});
  const live = onlineMenuBadges({ isLive: true, hasUnpublishedChanges: false, pendingStudents: 3 });
  assert.equal(live['online-publish'].text, '게시 중');
  assert.equal(live['online-publish'].tone, 'ok');
  assert.deepEqual([live['online-students'].text, live['online-students'].tone], ['3', 'warn']);
  const changed = onlineMenuBadges({ isLive: true, hasUnpublishedChanges: true, pendingStudents: 0 });
  assert.equal(changed['online-publish'].text, '반영 전');
  assert.equal(changed['online-students'], null);
  // Every page has a label, and links between tabs land on the page that owns the tab.
  for (const id of ONLINE_MANAGE_PAGES) assert.ok(ONLINE_MANAGE_LABELS[id], id);
  assert.equal(onlineManagePageFor('join-code'), 'online-students');
  assert.equal(onlineManagePageFor('publish'), 'online-publish');
  assert.equal(onlineManagePageFor('nothing'), null);
});

test('온라인 성적표 열은 강의의 수업·문제 순서로 놓는다', async () => {
  const { orderByLecture } = await import('../src/shared/cloud-grading-ui.mjs');
  const problems = [
    { id: 'c-e', localProblemId: 'e', title: '반복 2' }, { id: 'c-x', localProblemId: null, title: '나중' },
    { id: 'c-a', localProblemId: 'a', title: '입문 1' }, { id: 'c-d', localProblemId: 'd', title: '반복 1' },
    { id: 'c-y', localProblemId: null, title: '가장 먼저 이름' }, { id: 'c-b', localProblemId: 'b', title: '입문 2' }
  ];
  assert.deepEqual(orderByLecture(problems, workspace).map(p => p.title), ['입문 1', '입문 2', '반복 1', '반복 2', '가장 먼저 이름', '나중']);
  assert.deepEqual(orderByLecture(problems, null).map(p => p.title).slice(0, 2), ['가장 먼저 이름', '나중'], 'no workspace: by title');
});

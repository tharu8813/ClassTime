'use strict';
// 객관식 · 빈칸 채우기 · 단답형 problems (core/quiz.cjs): model, instant grading, sealed distribution,
// the student's attempts and the teacher's official re-grade of a signed .classresult.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createWorkspace, normalizeWorkspace, resolveSettings } = require('../core/workspace.cjs');
const { gradeQuiz, sealQuiz, quizIssue, answerFileId, parseBlankSource, blankSource } = require('../core/quiz.cjs');
const { createDistribution, readDistribution } = require('../core/package-engine.cjs');
const classtimeFile = require('../core/classtime-file.cjs');
const { newSession, updateCodes, beginAttempt, finishAttempt, availability, sources, updateSession, feedback } = require('../core/learning.cjs');
const { createSubmission, readSubmission } = require('../core/submission.cjs');
const { verifySubmission } = require('../core/gradebook.cjs');

function quizWorkspace() {
  const w = createWorkspace('퀴즈 수업');
  w.settings = { attemptLimit: 2 };
  w.lessons.push({ id: 'L1', title: '1차시', settings: {}, problems: [
    { id: 'choice1', title: '자료형 고르기', description: '정수형은?', type: 'choice', points: 10, settings: {}, files: [], tests: [],
      quiz: { multiple: false, shuffle: true, options: [{ id: 'a', text: 'int', correct: true }, { id: 'b', text: 'String', correct: false }, { id: 'c', text: 'double', correct: false }] } },
    { id: 'multi1', title: '모두 고르기', description: '', type: 'choice', points: 10, settings: {}, files: [], tests: [],
      quiz: { multiple: true, options: [{ id: 'a', text: '1', correct: true }, { id: 'b', text: '2', correct: true }, { id: 'c', text: '3', correct: false }] } },
    { id: 'blank1', title: '반복문 빈칸', description: '', type: 'blank', points: 20, settings: { partialCredit: true }, files: [], tests: [],
      quiz: { template: 'for (int i = {{}}; i {{}} n; i++)', code: true, blanks: [{ answers: ['0'] }, { answers: ['<', '!='] }] } },
    { id: 'short1', title: '출력 함수', description: '', type: 'short', points: 5, settings: {}, files: [], tests: [],
      quiz: { answers: ['System.out.println', 'println'], caseSensitive: true } },
    { id: 'code1', title: '코드 문제', description: '', type: 'console', points: 10, settings: {}, tests: [],
      files: [{ id: 'f1', path: 'Main.java', content: 'class Main {}', readOnly: false }] }
  ] });
  return normalizeWorkspace(w);
}
const answer = values => JSON.stringify({ values });
const problemOf = (w, id) => w.lessons.flatMap(l => l.problems).find(p => p.id === id);
const settingsOf = (w, id) => resolveSettings(w, w.lessons[0], problemOf(w, id));

test('이론 문제는 배포 후 읽기 완료를 기록하면 통과하고 같은 점수로 재채점된다', async () => {
  const raw = quizWorkspace();
  raw.lessons[0].problems.unshift({ id: 'theory1', type: 'theory', title: '변수란?', description: '변수는 값을 담습니다.',
    points: 15, settings: {}, files: [], tests: [] });
  const teacher = normalizeWorkspace(raw);
  const { workspace, distribution } = await readDistribution((await createDistribution(teacher, 1)).buffer);
  const problem = problemOf(workspace, 'theory1'), settings = settingsOf(workspace, problem.id);
  const session = newSession({ id: 'reader', name: '학생', className: '1', number: '1' }, workspace, distribution);
  assert.equal(gradeQuiz(problem, sources(session, problem)[0].content, settings).passed, false);
  updateCodes(session, { [answerFileId(problem)]: answer(['read']) });
  const attempt = beginAttempt(session, problem.id);
  const result = gradeQuiz(problem, attempt.files[0].content, settings);
  finishAttempt(session, problem.id, attempt.id, result);
  assert.equal(result.passed, true);
  assert.equal(result.score, 15);
  assert.equal(session.progress[problem.id].currentPassed, true);
  assert.deepEqual(gradeQuiz(problemOf(teacher, problem.id), attempt.files[0].content, settings), result);
});

test('문제 형식 모델: 객관식·빈칸·단답형을 검증하고 기존 코드 문제와 함께 읽는다', () => {
  const w = quizWorkspace();
  assert.deepEqual(w.lessons[0].problems.map(p => p.type), ['choice', 'choice', 'blank', 'short', 'console']);
  assert.equal(problemOf(w, 'code1').quiz, undefined, '코드 문제에는 quiz가 생기지 않음');
  assert.deepEqual(problemOf(w, 'blank1').quiz.blanks, [{ answers: ['0'] }, { answers: ['<', '!='] }]);
  const bad = mutate => { const raw = structuredClone(quizWorkspace()); mutate(raw.lessons[0].problems); return () => normalizeWorkspace(raw); };
  assert.throws(bad(ps => { ps[0].files = [{ id: 'x', path: 'A.java', content: '', readOnly: false }]; }), /소스 파일/);
  assert.throws(bad(ps => { ps[0].tests = [{ id: 't', type: 'console', input: '', expectedOutput: '', weight: 1, required: true }]; }), /채점 테스트/);
  assert.throws(bad(ps => { ps[2].quiz.template = 'x = {{}};'; }), /빈칸 표시/);
  assert.throws(bad(ps => { delete ps[3].quiz; }), /문제 형식 설정/);
  assert.throws(bad(ps => { ps[0].quiz.options[1].id = 'a'; }), /객관식 보기/);
  assert.throws(bad(ps => { ps[0].type = 'essay'; }), /문제 유형/);
  // Unfinished answers can be saved while the teacher edits; publishing reports them.
  const draft = structuredClone(quizWorkspace()); draft.lessons[0].problems[0].quiz.options.forEach(o => { o.correct = false; });
  assert.match(quizIssue(normalizeWorkspace(draft).lessons[0].problems[0]), /정답을 하나 이상/);
  assert.equal(quizIssue(problemOf(w, 'blank1')), null);
});

test('빈칸 편집 표기 {{정답|별해}} ⇄ 저장 형식', () => {
  const parsed = parseBlankSource('a = {{0}}; b {{ < | != }} c; {{}}');
  assert.equal(parsed.template, 'a = {{}}; b {{}} c; {{}}');
  assert.deepEqual(parsed.blanks, [{ answers: ['0'] }, { answers: ['<', '!='] }, { answers: [] }]);
  assert.equal(blankSource(parsed), 'a = {{0}}; b {{<|!=}} c; {{}}');
});

test('즉시 채점: 정답 원문과 봉인된 해시가 같은 결과를 내고 부분 점수·대소문자 정책을 따른다', () => {
  const w = quizWorkspace();
  const cases = [
    ['choice1', ['a'], 10], ['choice1', ['b'], 0], ['choice1', ['a', 'b'], 0], ['choice1', [], 0],
    ['multi1', ['b', 'a'], 10], ['multi1', ['a'], 0], ['multi1', ['a', 'b', 'c'], 0],
    ['blank1', ['0', ' != '], 20], ['blank1', ['0', 'x'], 10], ['blank1', ['', ''], 0],
    ['short1', ['  System.out.println '], 5], ['short1', ['system.out.println'], 0], ['short1', ['println'], 5]
  ];
  for (const [id, values, score] of cases) {
    const problem = problemOf(w, id), sealed = { ...problem, quiz: sealQuiz(problem) };
    const plain = gradeQuiz(problem, answer(values), settingsOf(w, id)), hidden = gradeQuiz(sealed, answer(values), settingsOf(w, id));
    assert.equal(plain.score, score, `${id} ${JSON.stringify(values)}`);
    assert.deepEqual(hidden, plain, `${id}: 봉인된 정답으로도 같은 결과`);
    assert.equal(plain.passed, score === problem.points);
  }
  const blank = gradeQuiz(problemOf(w, 'blank1'), answer(['0', 'x']), settingsOf(w, 'blank1'));
  assert.deepEqual(blank.details.map(d => [d.label, d.passed]), [['1번 빈칸', true], ['2번 빈칸', false]]);
  assert.deepEqual(blank.quiz, { correct: 1, total: 2 });
  assert.equal(gradeQuiz(problemOf(w, 'choice1'), 'not json', settingsOf(w, 'choice1')).score, 0, '깨진 답안은 무응답');
  // A problem without an answer is a setup error: it does not use up the student's check.
  const broken = { ...problemOf(w, 'short1'), quiz: { ...problemOf(w, 'short1').quiz, answers: [] } };
  const result = gradeQuiz(broken, answer(['x']), settingsOf(w, 'short1'));
  assert.equal(result.infrastructure, true); assert.equal(result.score, null); assert.match(result.error, /문제 설정 오류/);
});

test('배포: .classtime에는 정답 원문 없이 해시만 들어가고, 봉인되지 않은 수업 파일은 거부한다', async () => {
  const w = quizWorkspace();
  const encoded = await createDistribution(w, 1);
  const lesson = await readDistribution(encoded.buffer);
  const text = JSON.stringify(lesson.workspace);
  for (const problem of lesson.workspace.lessons[0].problems.filter(p => p.quiz)) assert.equal(problem.quiz.sealed, true);
  assert.ok(!text.includes('"correct"') && !text.includes('System.out.println') && !text.includes('"answers"'), '정답 원문이 배포본에 없음');
  assert.equal(problemOf(lesson.workspace, 'blank1').quiz.template, 'for (int i = {{}}; i {{}} n; i++)');
  assert.deepEqual(problemOf(lesson.workspace, 'choice1').quiz.options.map(o => o.text), ['int', 'String', 'double']);
  const fresh = classtimeFile.encodeFresh({ workspace: lesson.workspace, distribution: lesson.distribution });
  assert.ok(!fresh.includes(Buffer.from('System.out.println')));
  assert.throws(() => classtimeFile.encodeFresh({ workspace: w, distribution: lesson.distribution }), /정답이 그대로/);
  // The same problem keeps the same key in the next distribution, so an update does not reset progress.
  const again = await readDistribution((await createDistribution(w, 2)).buffer);
  assert.deepEqual(problemOf(again.workspace, 'blank1').quiz, problemOf(lesson.workspace, 'blank1').quiz);
});

test('학생 흐름: 답안 파일·확인 횟수·진도·업데이트·서명 제출·교사 재채점이 그대로 동작한다', async () => {
  const teacher = quizWorkspace();
  const lesson = await readDistribution((await createDistribution(teacher, 1)).buffer);
  const session = newSession({ id: 'student-1', name: '홍길동', className: '3', number: '7' }, lesson.workspace, lesson.distribution);
  const id = problemOf(lesson.workspace, 'blank1');
  assert.equal(session.codes[answerFileId(id)], '{"values":[]}', '빈 답안 파일로 시작');
  assert.deepEqual(sources(session, id).map(f => f.path), ['answer.json']);

  // Wrong, then right: every official check is counted and the result is graded with the sealed key.
  const check = (problemId, values) => {
    updateCodes(session, { [`answer.${problemId}`]: answer(values) });
    const attempt = beginAttempt(session, problemId), problem = problemOf(session.workspace, problemId);
    const result = gradeQuiz(problem, attempt.files[0].content, settingsOf(session.workspace, problemId));
    finishAttempt(session, problemId, attempt.id, result); return result;
  };
  assert.equal(check('blank1', ['1', '<']).passed, false);
  assert.equal(check('blank1', ['0', '<']).passed, true);
  assert.equal(availability(session, 'blank1').remaining, 0);
  assert.equal(session.progress.blank1.currentPassed, true);
  assert.equal(session.progress.blank1.bestScore, 20);
  updateCodes(session, { 'answer.blank1': answer(['0', '>']) });
  assert.equal(session.progress.blank1.currentPassed, false, '답을 바꾸면 재확인 필요');
  assert.equal(session.progress.blank1.needsCheck, true);
  assert.equal(availability(session, 'blank1').bonus, true, '통과 뒤 답을 바꾸면 추가 확인 1회');
  assert.equal(check('blank1', ['0', '!=']).passed, true);
  assert.equal(check('choice1', ['a']).passed, true);
  assert.throws(() => updateCodes(session, { 'answer.nope': '{}' }), /알 수 없는 파일/);

  // A course update with the same answers keeps the progress; a changed answer key asks for a re-check.
  const same = updateSession(session, lesson.workspace, lesson.distribution);
  assert.equal(same.progress.choice1.currentPassed, true);
  assert.equal(same.codes['answer.choice1'], answer(['a']));
  const changed = structuredClone(teacher); problemOf(changed, 'choice1').quiz.options.forEach(o => { o.correct = o.id === 'b'; });
  const next = await readDistribution((await createDistribution(changed, 2)).buffer);
  assert.equal(updateSession(session, next.workspace, next.distribution).progress.choice1.currentPassed, false);

  // The signed .classresult carries the answers; the teacher's re-grade uses the plaintext answers.
  const pair = require('node:crypto').generateKeyPairSync('ed25519');
  const keys = { publicKey: pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), signingKey: pair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64') };
  const signer = { id: 'student-1', publicKey: keys.publicKey, sign: fields => classtimeFile.sign({ signingKey: keys.signingKey }, fields) };
  const encoded = await createSubmission(session, signer);
  const imported = await readSubmission(encoded.buffer);
  assert.equal(imported.session.codes['answer.short1'], '{"values":[]}');
  assert.equal(imported.session.codes['answer.blank1'], answer(['0', '!=']));
  assert.equal(imported.signer.publicKey, keys.publicKey, '서명 확인');
  const verification = await verifySubmission({ id: encoded.manifest.id, session: imported.session, manifest: encoded.manifest }, teacher,
    { judge: async () => ({ available: true, score: 0, passed: false, details: [] }) });
  const scores = Object.fromEntries(verification.problems.map(p => [p.problemId, p.score]));
  assert.deepEqual({ choice1: scores.choice1, multi1: scores.multi1, blank1: scores.blank1, short1: scores.short1 }, { choice1: 10, multi1: 0, blank1: 20, short1: 0 });
  assert.equal(verification.problems.find(p => p.problemId === 'blank1').result.details.length, 2);
  assert.ok(verification.problems.find(p => p.problemId === 'blank1').sourceHash);
});

test('학생 미리보기: 퀴즈는 실행 없이 채점되고 기본 피드백에 맞힌 항목이 남는다', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { WorkspaceStore } = require('../core/workspace-store.cjs');
  const { registerPreviewHandlers } = require('../electron/preview-ipc.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-quiz-preview-')), filename = path.join(root, 'w.classworkspace');
  try {
    const w = quizWorkspace();
    const store = new WorkspaceStore(filename, { create: true }); store.save(w, 0); store.close();
    const handlers = new Map();
    registerPreviewHandlers({ handle: (name, handler) => handlers.set(name, handler) }, { getFilename: () => filename }, () => ({}), () => ({ webContents: { id: 7 }, on() {} }));
    await handlers.get('workspace:preview')({ sender: { getOwnerBrowserWindow: () => null } }, { problemId: 'choice1' });
    const event = { sender: { id: 7 } };
    const preview = handlers.get('preview:current')(event);
    assert.equal(problemOf(preview.workspace,'choice1').quiz.sealed,true);
    assert.doesNotMatch(JSON.stringify(preview.workspace), /"correct"|"answers"|System\.out\.println/);
    handlers.get('preview:save')(event, { codes: { 'answer.choice1': answer(['a']), 'answer.blank1': answer(['0', 'x']) } });
    const choice = await handlers.get('preview:check')(event, { problemId: 'choice1' });
    assert.equal(choice.result.passed, true);
    assert.equal(choice.session.progress.choice1.used, 1);
    const blank = await handlers.get('preview:check')(event, { problemId: 'blank1' });
    assert.equal(blank.result.passed, false);
    assert.equal(blank.result.quiz.correct, 1);
    assert.equal(blank.result.details.filter(d => d.stage === 'answer').length, 2);
    await assert.rejects(() => handlers.get('preview:run')(event, { problemId: 'short1' }), /실행하지 않습니다/);
    const graded = gradeQuiz(problemOf(w, 'blank1'), answer(['0', 'x']), settingsOf(w, 'blank1'));
    assert.equal(feedback(graded, 'basic').details.filter(d => d.stage === 'answer').length, 2);
    assert.equal(feedback(graded, 'minimal').details.length, 0);
    assert.equal(feedback(graded, 'minimal').score, undefined);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('객관식·빈칸·단답 평가 배포에는 정답 원문과 검증 해시가 없으며 교사 원본으로만 채점한다', async () => {
  const teacher=quizWorkspace();
  for(const problem of teacher.lessons[0].problems.filter(p=>p.quiz)) { problem.assessmentMode='assessment'; problem.aiHelp=true; }
  const lesson=await readDistribution((await createDistribution(teacher)).buffer);
  for(const p of lesson.workspace.lessons[0].problems.filter(p=>p.quiz)) {
    assert.equal(p.quiz.withheld,true); assert.equal(p.aiHelp,undefined);
    assert.doesNotMatch(JSON.stringify(p.quiz),/"(?:correct|answers|key|keys)"\s*:/);
    assert.equal(gradeQuiz(p,answer(['a']),settingsOf(lesson.workspace,p.id)).available,false);
  }
  const session=newSession({id:'s',name:'학생',className:'1',number:'1'},lesson.workspace,lesson.distribution);
  assert.equal(availability(session,'choice1').canCheck,false);
  assert.throws(()=>beginAttempt(session,'choice1'),/정답 확인/);
  updateCodes(session,{'answer.choice1':answer(['a']),'answer.multi1':answer(['b','a']),'answer.blank1':answer(['0','<']),'answer.short1':answer(['println'])});
  const imported=await readSubmission((await createSubmission(session)).buffer);
  const result=await verifySubmission({id:imported.manifest.id,...imported},teacher);
  assert.equal(result.score,45);
  assert.equal(result.status,'verified');
  const invalid=structuredClone(lesson.workspace);invalid.lessons[0].problems[0].quiz.key='a'.repeat(64);
  assert.throws(()=>normalizeWorkspace(invalid),/정답이 포함/);
  const nonPrivate=structuredClone(lesson.workspace);nonPrivate.lessons[0].problems[0].quiz=sealQuiz({...teacher.lessons[0].problems[0],assessmentMode:'learning'});
  assert.throws(()=>classtimeFile.encodeFresh({workspace:nonPrivate,distribution:lesson.distribution}),/검증용 해시/);
  const archive=structuredClone(session);archive.archived=[{problem:teacher.lessons[0].problems[0]}];
  const exported=await readSubmission((await createSubmission(archive)).buffer);
  assert.equal(exported.session.archived[0].problem.quiz.withheld,true);
});

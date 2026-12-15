'use strict';
const { resolveSettings, isInternalSwing } = require('./workspace.cjs');
const { isQuiz } = require('./quiz.cjs');
const { compare } = require('./java-engine.cjs');

function referencePlan(workspace) {
  const checks = [], skipped = [], databaseChecks = [];
  for (const lesson of workspace.lessons) for (const problem of lesson.problems) {
    if (isQuiz(problem) || problem.deferredGrading) continue;
    const settings = resolveSettings(workspace, lesson, problem);
    const item = { lessonId: lesson.id, problemId: problem.id, label: lesson.title + ' → ' + problem.title };
    const database = problem.externalIde?.database;
    const hasDb = ['mysql','mssql'].includes(database?.engine);
    if (hasDb) {
      databaseChecks.push({...item, lesson, problem, definition:database});
      skipped.push({...item, reason:'DB 연결 코드 실행은 별도 교사 확인 필요 (구조·초기 데이터만 자동 검증)'});
      continue;
    }
    if (!Object.keys(problem.referenceCode || {}).length) { skipped.push({...item, reason: '교사 완성 코드 없음'}); continue; }
    if (problem.tests.some(test => test.database)) {
      skipped.push({...item, reason:'DB 설정이 없는 검사 쿼리: 교사 확인 필요'}); continue;
    }
    if (!problem.tests.length) { skipped.push({...item, reason: '테스트 없음'}); continue; }
    const files = problem.files.map(file => ({...file, content: Object.hasOwn(problem.referenceCode, file.id) ? problem.referenceCode[file.id] : file.content}));
    checks.push({ ...item, lesson, problem, settings, files, external:!!problem.externalIde?.enabled, gui:isInternalSwing(problem,settings.language)||problem.tests.some(t=>t.type==='gui') });
  }
  return { checks, skipped, databaseChecks };
}
function detailMap(result, tests) {
  if (!Array.isArray(result?.details) || result.details.length !== tests.length) throw new Error('테스트별 채점 결과를 확인할 수 없습니다.');
  const byId = new Map(result.details.map(detail => [detail.id, detail]));
  if (byId.size !== tests.length || tests.some(t => !byId.has(t.id))) throw new Error('테스트 결과 ID가 일치하지 않습니다.');
  return byId;
}
function changedOutcome(first, second, tests, settings) {
  if (first.passed !== second.passed || first.score !== second.score || first.available !== second.available) return true;
  if (first.runtime?.version !== second.runtime?.version || first.runtime?.toolchainId !== second.runtime?.toolchainId) return true;
  const a = detailMap(first, tests), b = detailMap(second, tests);
  return tests.some(test => {
    const x=a.get(test.id), y=b.get(test.id);
    const gui = value => JSON.stringify((value?.steps||[]).map(step=>[step.action,step.target,step.passed,step.actual??null,step.message??null]));
    return ['passed','stage','exitCode','timedOut','overflow','canceled'].some(key => x[key] !== y[key]) ||
      (test.type === 'gui' && gui(x.gui)!==gui(y.gui)) ||
      (test.type === 'console' && !compare(x.stdout || '', y.stdout || '', settings.comparison));
  });
}
/** A console test with nothing to compare: usually the teacher has not filled in the expected output yet. */
const expectsNoOutput = test => test.type === 'console' && test.compareOutput !== false && !String(test.expectedOutput ?? '').trim();
// One reference run may not wait forever: a stuck runtime or isolation helper would otherwise leave the
// teacher with no file and no message. The budget covers a cold first build plus every test at its limit.
function runBudgetMs(problem, settings) {
  const perTest = Number.isFinite(settings?.timeLimitMs) ? settings.timeLimitMs : 10_000;
  return 180_000 + (problem.tests?.length || 0) * perTest * 2;
}
async function runWithBudget(run, options, budgetMs) {
  const controller = new AbortController(), outer = options.signal;
  let timer, forward;
  // Stopping the publish ends the wait at once, even if the runtime ignores the abort.
  const expired = new Promise((_, reject) => {
    forward = () => { controller.abort(); reject(new Error('배포 전 검증을 취소했습니다.')); };
    if (outer?.aborted) forward(); else outer?.addEventListener?.('abort', forward, { once: true });
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`실행 시간 초과(${Math.round(budgetMs / 60_000)}분): 실행 환경이 응답하지 않습니다. 앱 설정 > 실행 환경에서 해당 언어를 검사한 뒤 다시 배포하세요.`));
    }, budgetMs);
  });
  try { return await Promise.race([run({ ...options, signal: controller.signal }), expired]); }
  finally { clearTimeout(timer); outer?.removeEventListener?.('abort', forward); }
}
async function validateReferences(workspace, { run, validateDatabase, signal, onProgress = () => {} } = {}) {
  const { checks, skipped, databaseChecks } = referencePlan(workspace), results = [], issues = [], databases=[];
  const total = databaseChecks.length + checks.length;
  let done = 0;
  const progress = label => { try { onProgress({ done, total, label }); } catch { /* progress is advisory */ } };
  for(const item of databaseChecks){
    const {lessonId,problemId,label,problem,definition}=item;
    const base={lessonId,problemId,label};
    progress(label);
    try{
      if(signal?.aborted)throw Error('배포 전 검증을 취소했습니다.');
      if(!validateDatabase)throw Error('DB 검증 환경을 먼저 준비하세요.');
      const result=await validateDatabase(definition,{tests:problem.tests,signal});
      if(result?.status!=='passed'||result.scope!=='schema-and-seed')throw Error('DB 구조·초기 데이터 검증 불가');
      databases.push({...base,...result});
    }catch(error){
      issues.push({...base,section:'tests',message:label+' → '+error.message});
      databases.push({...base,status:'failed'});
      if(signal?.aborted)break;
    }
    done++;
  }
  for (const item of checks) {
    const {lessonId,problemId,label,lesson,problem,settings,files,external,gui} = item;
    const base = {lessonId,problemId,label};
    progress(label);
    try {
      if (signal?.aborted) throw new Error('배포 전 검증을 취소했습니다.');
      const budget = runBudgetMs(problem, settings);
      const first = await runWithBudget(run, {workspace,lesson,problem,settings,files,external,gui,signal}, budget);
      if (signal?.aborted) throw new Error('배포 전 검증을 취소했습니다.');
      const second = await runWithBudget(run, {workspace,lesson,problem,settings,files,external,gui,signal}, budget);
      if (signal?.aborted) throw new Error('배포 전 검증을 취소했습니다.');
      for (const r of [first,second]) {
        if (!r?.available || r.infrastructure || r.details?.some(t=>t.error || t.canceled)) throw new Error('실행 환경 또는 채점 오류: 교사 완성 코드 검증 불가');
        detailMap(r,problem.tests);
      }
      if (changedOutcome(first,second,problem.tests,settings)) throw new Error('반복 채점 결과 불일치: 비결정적 테스트 또는 실행 환경을 확인하세요.');
      const byId = detailMap(first,problem.tests);
      const required = problem.tests.some(test=>test.required) ? problem.tests.filter(test=>test.required) : problem.tests;
      if (!first.passed || !required.every(test=>byId.get(test.id).passed === true)) {
        const failed = problem.tests.map((test,index)=>({test,index})).filter(({test})=>byId.get(test.id).passed !== true)
          .map(({test,index})=>`${index+1}번${expectsNoOutput(test) ? '(예상 출력이 비어 있음)' : ''}`);
        throw new Error('교사 완성 코드가 필수 테스트 또는 통과 기준을 충족하지 못했습니다.' +
          (failed.length ? ` 통과하지 못한 테스트: ${failed.slice(0,10).join(', ')}${failed.length>10 ? ` 외 ${failed.length-10}개` : ''}` : ''));
      }
      results.push({...base, status:'passed', runs:2, score:first.score, runtime:first.runtime ? {language:first.runtime.language, version:first.runtime.version, toolchainId:first.runtime.toolchainId} : null,
        optionalFailed:problem.tests.filter(test=>!test.required && !byId.get(test.id).passed).length});
    } catch(error) {
      issues.push({...base, section:'tests', message:label + ' → ' + error.message});
      results.push({...base,status:'failed'});
      if (signal?.aborted) break;
    }
    done++;
  }
  progress(null);
  return { results, skipped, issues, databases };
}
module.exports = { referencePlan, validateReferences, runWithBudget };

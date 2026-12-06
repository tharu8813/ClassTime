'use strict';

const guard = require('./tutor-guard.cjs');
const { randomUUID } = require('node:crypto');
const { traceIntegerSnippet, normalizeTutorDiagnostics, compareStudentChanges } = require('./tutor-visuals.cjs');
const { runModel } = require('./request.cjs');
const { isQuiz } = require('../quiz.cjs');
const { parseToolMentions, ANNOTATION_TOOLS, MAX_ANNOTATION_PROPOSALS } = require('./tutor-tools.cjs');
const { createSession, parseDiscovery } = require('./skill-engine.cjs');
const { STUDENT, studentSchema, studentProposed } = require('./tool-registry.cjs');
const { routeMode, studentSkills, fallbackSkills } = require('./skill-router.cjs');
const { createUsageTracker } = require('./context.cjs');

function spaceLongReply(reply) {
  if (reply.length < 120 || reply.includes('\n')) return reply;
  const sentences = reply.split(/(?<=[가-힣][.!?])\s+(?=\S)/u);
  if (sentences.length < 3) return reply;
  const paragraphs = [sentences[0]];
  for (let index = 1; index < sentences.length; index += 2) paragraphs.push(sentences.slice(index, index + 2).join(' '));
  return paragraphs.join('\n\n');
}

// Host-computed tools whose result cannot exist without host-side data.
const UNAVAILABLE = Object.freeze({
  compare: '직전 질문과 비교할 수 있는 작은 코드 변경 구간이 없어요. 같은 대화에서 질문한 뒤 코드를 수정하고 다시 비교해 주세요.',
  trace: '현재 코드에서는 지원되는 정수 계산 범위를 찾지 못했어요. 실제 실행값은 제공하지 않습니다.',
  'error-trace': '현재 확인할 수 있는 진단 위치가 없어요. 프로그램 실행 또는 컴파일 후 다시 확인해 주세요.'
});
const MAX_REVIEW_READS = 2;

// A complete, unmasked visible file must contain at least one bounded change.
function compareAvailable(item, visibleFiles) {
  if (item.codeSelection?.excluded || !Array.isArray(item.previousFiles)) return false;
  return visibleFiles.some(file => {
    const complete = item.files?.find(candidate => candidate.path === file.path);
    return typeof complete?.content === 'string' && file.content === complete.content.replace(/\r\n?/g, '\n') &&
      compareStudentChanges(item.previousFiles, visibleFiles, file.path, guard.codeFocus).length > 0;
  });
}

/** Student: generate, independently review, and publish only an approved candidate. */
async function tutorAsk(service, { item, history, question, override = {}, signal, onProgress = () => {}, onText = () => {}, onClearDraft = () => {}, onNotice = () => {}, onSkill = () => {}, onRequest = () => {}, requestLimits }) {
  signal?.throwIfAborted();
  const screened = guard.screenQuestion(question);
  if (screened.blocked) return { reply: screened.reason, blocked: true, injection: !!screened.injection };
  const warning = notice => {
    onNotice(notice);
    return { reply: '', notice };
  };

  onProgress('질문을 살펴보고 있습니다…');
  item = guard.withTutorSelection(item);
  history = guard.tutorHistory(history);
  const requested = new Set(parseToolMentions(question));
  const visibleFiles = guard.tutorFiles(item.files, item.activeFile, item.codeSelection?.file);
  const diagnostics = requested.has('error-trace') ? normalizeTutorDiagnostics(item.diagnostics, visibleFiles).filter(d => guard.codeFocus({file:d.file,startLine:d.line}, visibleFiles, true)) : [];
  const context = guard.tutorContext({ ...item, diagnostics });
  const canFocus = !isQuiz(item.problem) && !!visibleFiles.length;
  const explicit = requested.size > 0;
  if (explicit && !canFocus) return warning(guard.CODE_ACTION_NOTICE);
  // @오류추적 without diagnostics and @비교 without a real change can never produce
  // a card; answer with the fixed host notice instead of paying for model calls.
  if (explicit) {
    const hostless = [...requested].filter(id => (id === 'error-trace' && !diagnostics.length) || (id === 'compare' && !compareAvailable(item, visibleFiles)));
    if (hostless.length === requested.size) {
      const reply = UNAVAILABLE[hostless[0]];
      onText(reply);
      return { reply };
    }
  }
  const target = service.resolve(override);
  const wantsNote = canFocus && !explicit && /메모장?(?:을|를|도)?\s*(?:팝업으로\s*)?(?:(?:한\s*번|하나)\s*(?:더\s*)?)?(?:(?:추가|표시|작성)해|붙여|띄워|써|해\s*(?:줘|주세요)|부탁해)(?!\s*(?:지\s*)?말)/.test(question);
  const wantsNotePerHighlight = wantsNote && /각각|하나씩|마다/.test(question);
  const noteGuidance = '[ClassTime 안내] 현재 코드에서 연결할 줄을 고르고 highlights의 note에 짧은 설명을 채우세요. 여러 위치마다 요청받았으면 각각 채우세요. TODO 완료를 기다리거나 줄 번호를 다시 묻지 마세요.';
  const instructions = [
    requested.has('comment') ? 'comments에 검증 가능한 설명 주석을 하나 이상 지정하세요.' : '',
    requested.has('highlight') ? 'highlights에 note가 빈 강조 위치를 하나 이상 지정하세요.' : '',
    requested.has('note') ? 'highlights에 note가 채워진 강조 위치를 하나 이상 지정하세요.' : '',
    ...ANNOTATION_TOOLS.filter(tool => requested.has(tool.id)).map(tool => `annotations에 kind가 ${tool.id}인 유효한 위치를 지정하세요.`),
    '학생이 지정한 도구만 사용하세요. 위치가 없으면 선택 코드, 앞 대화와 현재 파일에서 기존 줄을 고르세요. 정답 보호 규칙은 그대로 적용됩니다.'
  ].filter(Boolean).join(' ');
  const ask = explicit ? question.trim() + '\n\n[ClassTime 도구 요청] ' + instructions
    : wantsNote ? question.trim() + '\n\n' + noteGuidance : question.trim();
  const skills = createSession('student', { canFocus });
  const routing = routeMode(target);
  const usageTracker = createUsageTracker({ maxRequests: 12, ...requestLimits });
  const allowedTools = canFocus ? (explicit ? [...requested] : Object.keys(STUDENT).filter(id => !['error-trace','compare'].includes(id))) : [];
  const allowedSkills = id => !Object.values(STUDENT).includes(id) || allowedTools.some(tool => STUDENT[tool] === id);
  const loadSkills = (ids, reason) => {
    const selection = skills.load(ids.filter(allowedSkills));
    if (selection.added.length) onSkill({ names: selection.added, reason });
    return selection;
  };
  if (explicit) {
    loadSkills([...requested].map(id => STUDENT[id]), 'explicit');
    if ([...requested].some(id => !skills.has(STUDENT[id]))) return warning(guard.CODE_ACTION_NOTICE);
  }
  else if (wantsNote) loadSkills(['code-note', 'code-highlight'], 'explicit');
  else if (routing !== 'autonomous') loadSkills(studentSkills(question, { canFocus, mode: routing, history }), routing);
  let discovery = !explicit;
  const messages = [...history, { role: 'user', content: ask }];
  let discoveryRounds = 0, repairRounds = 0;
  const maxAttempts = 3;
  let feedback = '', finalNotice = guard.NO_REPLY_NOTICE;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    signal?.throwIfAborted();
    let loading = target.provider === 'ollama' && attempt === 1;
    const writing = attempt === 1 ? '답변을 작성하고 있습니다…' : `답변을 다시 작성하고 있습니다… (${attempt}/${maxAttempts})`;
    const modelReady = () => {
      if (!loading) return;
      loading = false;
      onProgress(writing);
    };
    onProgress(loading ? '로컬 AI 모델을 불러오는 중…' : writing);
    const request = {
      system: guard.tutorSystemPrompt(context, canFocus, item.problem.aiTutorGuidance, skills, discovery, allowedTools),
      messages: feedback ? [...messages, { role: 'user', content: '[ClassTime 재작성 요청] ' + feedback + ' 정답은 제외하고 질문에 직접 도움이 되는 새로운 힌트를 작성하세요.' }] : [...messages],
      schema: canFocus ? studentSchema(guard.CODE_REPLY_SCHEMA, skills, allowedTools) : null, maxTokens: 8000, signal,
      onStreamStart: modelReady,
      onWait: onProgress,
      // Receive stream chunks to maintain provider timeouts, but never send unreviewed drafts to the renderer.
      onText() { modelReady(); }
    };
    onRequest(usageTracker.add(request, 'answer'));
    const result = await runModel(service, target, request);
    usageTracker.record(result);
    signal?.throwIfAborted();
    const reply = result?.refused ? '' : String((canFocus ? result?.json?.reply : result?.text) ?? '').trim();
    const selectionIds = parseDiscovery(reply);
    if (selectionIds !== null) {
      if (discovery) {
        const selection = loadSkills(selectionIds, 'model');
        discoveryRounds++;
        if (!selection.added.length || discoveryRounds >= 2) {
          loadSkills(fallbackSkills(skills, studentSkills(question, { canFocus, mode: routing, history })), 'fallback');
          discovery = false;
        }
        messages.push({ role: 'assistant', content: canFocus ? JSON.stringify({ reply, ...Object.fromEntries(request.schema.required.filter(key => key !== 'reply').map(key => [key, []])) }) : reply });
        messages.push({ role: 'user', content: '[ClassTime 안내] 로드된 Skill: ' + skills.names().join(', ') + '. 동일 Skill을 다시 요청하지 말고 원래 학생 질문에 답하세요.' });
        attempt--;
        continue;
      }
      // A local or compatibility model may emit the old marker even when disabled.
      // Load the bounded allowed set once, then use the ordinary rewrite budget.
      loadSkills(fallbackSkills(skills), 'fallback');
      feedback = 'Skill 탐색 요청 대신 원래 학생 질문에 답하세요.';
      continue;
    }
    if (!reply || reply.includes(guard.ANSWER_ONLY) || reply.includes(guard.NO_REPLY)) {
      feedback = '거절 표시나 빈 응답 대신 답을 직접 공개하지 않는 학습 도움을 제공하세요.';
      continue;
    }
    // Providers without reliable structured output can return undeclared fields.
    // The host loads only the permitted matching skills before independent review.
    const needed = canFocus ? studentProposed(result.json).filter(tool => allowedTools.includes(tool)).map(tool => STUDENT[tool]).filter(id => !skills.has(id)) : [];
    if (needed.length) {
      if (++repairRounds > 3) return warning(guard.CODE_ACTION_NOTICE);
      const selection = loadSkills(needed, 'tool-fallback');
      if (needed.some(id => !skills.has(id))) return warning(guard.CODE_ACTION_NOTICE);
      messages.push({ role: 'user', content: '[Clio Skill 재생성] 새로 로드한 지침: ' + selection.added.join(', ') + '. 이전 답변과 도구 제안은 표시되지 않았습니다. 원래 질문에 맞게 새 답변과 도구 위치를 작성하세요.' });
      attempt--;
      continue;
    }
    // Do not silently drop the end of an annotation group or omit requested tools.
    if (canFocus && Array.isArray(result.json?.annotations) && result.json.annotations.length > MAX_ANNOTATION_PROPOSALS) {
      finalNotice = guard.CODE_ACTION_NOTICE;
      feedback = `전체 코드 표시 제안은 최대 ${MAX_ANNOTATION_PROPOSALS}개로 줄이고 각 스킬의 필수 항목을 유지하세요.`;
      continue;
    }
    const proposals = key => canFocus && Array.isArray(result.json?.[key]) ? result.json[key].slice(0, key === 'annotations' ? MAX_ANNOTATION_PROPOSALS : 8) : [];
    const highlights = proposals('highlights').flatMap(proposal => {
      const focus = guard.codeFocus(proposal, visibleFiles, true);
      if (!focus) return [];
      const note = typeof proposal.note === 'string' ? proposal.note.trim() : '';
      return [note && note.length <= 500 ? { ...focus, note } : focus];
    }).filter(focus => allowedTools.includes(focus.note ? 'note' : 'highlight') && skills.has(STUDENT[focus.note ? 'note' : 'highlight']));
    const comments = (!allowedTools.includes('comment') || !skills.has(STUDENT.comment) ? [] : proposals('comments')).map(proposal => guard.codeComment(proposal?.text, guard.codeFocus(proposal?.location, visibleFiles), item)).filter(Boolean);
    // Atomic, read-only groups; all displayed annotations are independently reviewed.
    const annotations = [];
    const rawAnnotations = proposals('annotations');
    for (const tool of ANNOTATION_TOOLS) {
      if (!allowedTools.includes(tool.id) || !skills.has(STUDENT[tool.id])) continue;
      const group = rawAnnotations.filter(entry => entry?.kind === tool.id);
      const seen = new Set();
      const study = ['hint', 'checklist'].includes(tool.id);
      const validated = group.map(entry => {
        const focus = guard.codeFocus(entry, visibleFiles, true);
        const note = typeof entry.note === 'string' ? entry.note.trim() : '';
        if (!focus || !note || note.length > 450 || guard.checkReply(note, item)) return null;
        const key = JSON.stringify([focus.file, focus.startLine, focus.startColumn, focus.endLine, focus.endColumn]);
        if (!study && seen.has(key)) return null;
        seen.add(key);
        return { ...focus, note };
      });
      const numbered = tool.id === 'relation';
      const max = { focus: 1, hint: 4, checklist: 6, trace: 1, 'error-trace': 6, compare: 1 }[tool.id] ?? 8;
      if (validated.length < (numbered || study ? 2 : 1) || validated.length > max || validated.some(focus => !focus)) continue;
      const groupId = randomUUID();
      if (tool.id === 'error-trace' && !validated.some(focus => diagnostics.some(d => d.file === focus.file && d.line >= focus.startLine && d.line <= focus.endLine))) continue;
      if (tool.id === 'compare') {
        const focus = validated[0];
        const completeFile = item.files?.find(file => file.path === focus.file);
        const visibleFile = visibleFiles.find(file => file.path === focus.file);
        // Do not compare masked or truncated snapshots.
        if (item.codeSelection?.excluded || typeof completeFile?.content !== 'string' ||
            visibleFile?.content !== completeFile.content.replace(/\r\n?/g, '\n')) continue;
        const changes = compareStudentChanges(item.previousFiles, visibleFiles, focus.file, guard.codeFocus);
        for(const [order,change] of changes.entries()) {
          const {focus:anchor,...diff}=change;
          annotations.push({...anchor,...diff,kind:'compare',groupId,order,
            note:change.changeType==='delete'?'삭제된 코드입니다. 현재 위치는 인접한 줄을 가리킵니다.':'직전 질문 이후 변경된 코드입니다. 동작이 어떻게 달라졌는지 확인해 보세요.'});
        }
        continue;
      }
      if (tool.id === 'trace') {
        const focus = validated[0];
        const file = visibleFiles.find(f => f.path === focus.file);
        if (group[0].text || !file) continue;
        const steps = traceIntegerSnippet(focus.source, item.settings?.language);
        if (!steps) continue;
        const anchors = steps.map((step, index) => {
          const location = guard.codeFocus({ file: focus.file, startLine: focus.startLine + step.line - 1 }, visibleFiles, true);
          if (!location) return null;
          const note = Object.entries(step.values).map(([name, value]) => `${name} = ${value}`).join(' · ');
          return { ...location, kind: 'trace', groupId, order: index, note, values: step.values };
        });
        if (anchors.every(Boolean)) annotations.push(...anchors);
        continue;
      }
      validated.forEach((focus, index) => annotations.push({ ...focus, kind: tool.id, groupId, order: index,
        note: numbered ? `${index + 1}. ${focus.note}` : focus.note }));
    }
    highlights.push(...annotations);
    const missingNote = wantsNote && (!highlights.some(focus => focus.note && !focus.kind) ||
      (wantsNotePerHighlight && highlights.some(focus => !focus.kind && !focus.note)));
    const missingTool = explicit && (
      (requested.has('comment') && !comments.length) ||
      (requested.has('highlight') && !highlights.some(focus => !focus.note && !focus.kind)) ||
      (requested.has('note') && !highlights.some(focus => focus.note && !focus.kind)) ||
      ANNOTATION_TOOLS.some(tool => requested.has(tool.id) && !annotations.some(focus => focus.kind === tool.id) && !(['trace', 'error-trace', 'compare'].includes(tool.id))));
    // A progressive hint must not be disclosed early via the free-form reply.
    const unavailable = UNAVAILABLE[['compare', 'trace', 'error-trace'].find(id => requested.has(id) && !annotations.some(focus => focus.kind === id))] || '';
    const publicReply = unavailable || (annotations.some(focus => focus.kind === 'compare') ? '직전 질문 당시의 코드와 현재 코드를 비교했어요. 실제 변경 내용이며 정답 여부를 판정하지 않습니다.' : annotations.some(focus => focus.kind === 'hint')
      ? '단계별 힌트를 준비했어요. 하나씩 확인하며 스스로 생각해 보세요.' : annotations.some(focus => focus.kind === 'trace')
        ? '선택한 정수 코드의 제한된 단계별 계산을 준비했어요. 실제 프로그램 실행값은 아닙니다.' : spaceLongReply(reply));
    const candidate = { reply: publicReply, ...(highlights.length ? { highlights } : {}), ...(comments.length ? { comments } : {}) };
    const local = guard.checkReply(reply, item);
    // Candidates that cannot be published under the host's existing checks
    // do not need a second paid or local inference call. Every publishable
    // candidate still requires independent review of all visible content.
    if (!local && !missingNote && !missingTool) {
      onProgress('답변이 적절한지 검토하고 있습니다…');
      const reviewRequest = {
        system: guard.tutorReviewPrompt(context),
        messages: [{ role: 'user', content: JSON.stringify({ question, history: history.slice(-8), candidate }) }],
        schema: guard.REVIEW_SCHEMA, maxTokens: 2048, signal,
        onWait: text => onProgress('답변 검토 · ' + text),
        onText() {}
      };
      // Local models occasionally emit malformed review JSON. Re-ask the same
      // review once; still fail closed if it remains unreadable.
      let decision = null;
      for (let read = 1; read <= MAX_REVIEW_READS && !decision; read++) {
        onRequest(usageTracker.add(reviewRequest, 'review'));
        const reviewed = await runModel(service, target, reviewRequest);
        usageTracker.record(reviewed);
        signal?.throwIfAborted();
        const json = reviewed?.json;
        if (!reviewed?.refused && typeof json?.approved === 'boolean' && typeof json?.reason === 'string') decision = json;
      }
      if (!decision) throw new Error('AI 답변 검토 결과를 읽을 수 없습니다. 검토되지 않은 답변은 표시하지 않았습니다.');
      if (decision.approved) {
        onProgress('답변 검토 완료');
        onText(candidate.reply);
        return candidate;
      }
    }
    if (missingNote || missingTool || local === guard.HIGHLIGHT_WORDING) {
      finalNotice = guard.CODE_ACTION_NOTICE;
      feedback = '요청한 도구를 유효한 실제 파일 위치에 지정하세요. 학생에게 직접 실행하라고 안내하지 마세요.';
    } else {
      finalNotice = guard.REVIEW_NOTICE;
      // Do not forward arbitrary reviewer text as instructions, or expose rejected content.
      feedback = '현재 문제의 실제 정답이나 완성 풀이를 직접 밝히지 말고, 개념과 관련 문법, 오류 원인, 구체적인 다음 단계 위주로 설명하세요.';
    }
  }
  return warning(finalNotice);
}

module.exports = { tutorAsk };

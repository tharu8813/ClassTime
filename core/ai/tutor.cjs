'use strict';

const guard = require('./tutor-guard.cjs');
const { runModel, jsonStringSoFar } = require('./request.cjs');
const { isQuiz } = require('../quiz.cjs');
const { parseToolMentions } = require('./tutor-tools.cjs');

function spaceLongReply(reply) {
  if (reply.length < 120 || reply.includes('\n')) return reply;
  const sentences = reply.split(/(?<=[가-힣][.!?])\s+(?=\S)/u);
  if (sentences.length < 3) return reply;
  const paragraphs = [sentences[0]];
  for (let index = 1; index < sentences.length; index += 2) paragraphs.push(sentences.slice(index, index + 2).join(' '));
  return paragraphs.join('\n\n');
}

/** Student: generate once for an approved problem. Return either a reply or a warning. */
async function tutorAsk(service, { item, history, question, override = {}, signal, onProgress = () => {}, onText = () => {}, onClearDraft = () => {}, onNotice = () => {} }) {
  signal?.throwIfAborted();
  const screened = guard.screenQuestion(question);
  if (screened.blocked) return { reply: screened.reason, blocked: true, injection: !!screened.injection };
  const warning = notice => {
    onNotice(notice);
    return { reply: '', notice };
  };
  if (screened.seeking) return warning(guard.ANSWER_NOTICE);

  onProgress('질문을 살펴보고 있습니다…');
  item = guard.withTutorSelection(item);
  const context = guard.tutorContext(item);
  const canFocus = !isQuiz(item.problem) && !!item.files?.length;
  const requested = new Set(parseToolMentions(question));
  const explicit = requested.size > 0;
  if (explicit && !canFocus) return warning(guard.CODE_ACTION_NOTICE);
  const target = service.resolve(override);
  const wantsNote = canFocus && !explicit && /메모장?(?:을|를|도)?\s*(?:팝업으로\s*)?(?:(?:한\s*번|하나)\s*(?:더\s*)?)?(?:(?:추가|표시|작성)해|붙여|띄워|써|해\s*(?:줘|주세요)|부탁해)(?!\s*(?:지\s*)?말)/.test(question);
  const wantsNotePerHighlight = wantsNote && /각각|하나씩|마다/.test(question);
  const noteGuidance = '[ClassTime 안내] 현재 코드에서 연결할 줄을 고르고 highlights의 note에 짧은 설명을 채우세요. 여러 위치마다 요청받았으면 각각 채우세요. TODO 완료를 기다리거나 줄 번호를 다시 묻지 마세요.';
  const instructions = [
    requested.has('comment') ? 'comments에 검증 가능한 설명 주석을 하나 이상 지정하세요.' : 'comments는 비우세요.',
    requested.has('highlight') ? 'highlights에 note가 빈 강조 위치를 하나 이상 지정하세요.' : '',
    requested.has('note') ? 'highlights에 note가 채워진 강조 위치를 하나 이상 지정하세요.' : '',
    !requested.has('highlight') && !requested.has('note') ? 'highlights는 비우세요.' : '',
    '학생이 지정한 도구만 사용하세요. 위치가 없으면 선택 코드, 앞 대화와 현재 파일에서 기존 줄을 고르세요. 정답 보호 규칙은 그대로 적용됩니다.'
  ].filter(Boolean).join(' ');
  const ask = explicit ? question.trim() + '\n\n[ClassTime 도구 요청] ' + instructions
    : wantsNote ? question.trim() + '\n\n' + noteGuidance : question.trim();
  const messages = [...history, { role: 'user', content: ask }];
  let draft = '', draftBlocked = false;
  const clearDraft = () => {
    if (draft) onClearDraft();
    draft = '';
  };
  let loading = target.provider === 'ollama';
  const writing = '답변을 작성하고 있습니다…';
  const modelReady = () => {
    if (!loading) return;
    loading = false;
    onProgress(writing);
  };
  onProgress(loading ? '로컬 AI 모델을 불러오는 중…' : writing);
  const result = await runModel(service, target, {
    system: guard.tutorSystemPrompt(context, canFocus), messages,
    schema: canFocus ? guard.CODE_REPLY_SCHEMA : null, maxTokens: 8000, signal,
    onStreamStart: modelReady,
    onText(snapshot) {
      modelReady();
      const text = canFocus ? jsonStringSoFar(snapshot, 'reply') : snapshot;
      const trimmed = text?.trim();
      if (draftBlocked || !trimmed || text === draft) return;
      if (guard.ANSWER_ONLY.startsWith(trimmed) || guard.NO_REPLY.startsWith(trimmed)) return;
      if (trimmed.includes(guard.ANSWER_ONLY) || trimmed.includes(guard.NO_REPLY) || guard.checkReply(text, item)) {
        draftBlocked = true;
        clearDraft();
        return;
      }
      draft = text;
      onText(text);
    }
  });
  signal?.throwIfAborted();
  const reply = result.refused ? '' : String((canFocus ? result.json?.reply : result.text) ?? '').trim();
  const problem = guard.checkReply(reply, item);
  if (reply.includes(guard.ANSWER_ONLY) || reply.includes(guard.NO_REPLY) || problem) {
    clearDraft();
    return warning(reply.includes(guard.ANSWER_ONLY) ? guard.ANSWER_NOTICE
      : problem === guard.HIGHLIGHT_WORDING ? guard.CODE_ACTION_NOTICE : guard.NO_REPLY_NOTICE);
  }

  const proposals = key => canFocus && Array.isArray(result.json?.[key]) ? result.json[key].slice(0, 8) : [];
  const highlights = proposals('highlights').flatMap(proposal => {
    const focus = guard.codeFocus(proposal, item.files, true);
    if (!focus) return [];
    const note = typeof proposal.note === 'string' ? proposal.note.trim() : '';
    return [note && note.length <= 500 && !guard.checkReply(note, item) ? { ...focus, note } : focus];
  }).filter(focus => !explicit || (focus.note ? requested.has('note') : requested.has('highlight')));
  const comments = (explicit && !requested.has('comment') ? [] : proposals('comments')).map(proposal => guard.codeComment(proposal?.text, guard.codeFocus(proposal?.location, item.files), item)).filter(Boolean);
  const missingNote = wantsNote && (!highlights.some(focus => focus.note) ||
    (wantsNotePerHighlight && highlights.some(focus => !focus.note)));
  const missingTool = explicit && (
    (requested.has('comment') && !comments.length) ||
    (requested.has('highlight') && !highlights.some(focus => !focus.note)) ||
    (requested.has('note') && !highlights.some(focus => focus.note)));
  if (missingNote || missingTool) {
    clearDraft();
    return warning(guard.CODE_ACTION_NOTICE);
  }
  return { reply: spaceLongReply(reply), ...(highlights.length ? { highlights } : {}), ...(comments.length ? { comments } : {}) };
}

module.exports = { tutorAsk };

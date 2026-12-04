'use strict';

const guard = require('./tutor-guard.cjs');
const { runModel } = require('./request.cjs');
const { isQuiz } = require('../quiz.cjs');

function spaceLongReply(reply) {
  if (reply.length < 120 || reply.includes('\n')) return reply;
  const sentences = reply.split(/(?<=[가-힣][.!?])\s+(?=\S)/u);
  if (sentences.length < 3) return reply;
  const paragraphs = [sentences[0]];
  for (let index = 1; index < sentences.length; index += 2) paragraphs.push(sentences.slice(index, index + 2).join(' '));
  return paragraphs.join('\n\n');
}

/**
 * Student: one tutor question. `item` comes from the open .classtime (never from the page).
 * history: earlier [{ role, content }] of this pop-up. Returns { reply, blocked?, guarded? }.
 */
async function tutorAsk(service, { item, history, question, override = {}, signal, onProgress = () => {}, onText = () => {}, onClearDraft = () => {}, onNotice = () => {} }) {
  signal?.throwIfAborted();
  const screened = guard.screenQuestion(question);
  if (screened.blocked) return { reply: screened.reason, blocked: true, injection: !!screened.injection };
  // A request for the answer, or to confirm one, is still answered with a hint, and the chat shows why the answer itself stays hidden.
  const notice = screened.seeking ? { notice: guard.ANSWER_NOTICE } : {};
  if (notice.notice) onNotice(notice.notice);
  onProgress('질문을 살펴보고 있습니다…');
  const target = service.resolve(override);
  item = guard.withTutorSelection(item);
  const context = guard.tutorContext(item);
  const canFocus = !isQuiz(item.problem) && !!item.files?.length;
  const wantsNote = canFocus && /메모장?(?:을|를|도)?\s*(?:팝업으로\s*)?(?:(?:한\s*번|하나)\s*(?:더\s*)?)?(?:(?:추가|표시|작성)해|붙여|띄워|써|해\s*(?:줘|주세요)|부탁해)(?!\s*(?:지\s*)?말)/.test(question);
  const wantsNotePerHighlight = wantsNote && /각각|하나씩|마다/.test(question);
  const noteGuidance = '현재 코드에서 연결할 줄을 고르고 highlights의 note에 짧은 설명을 채우세요. 여러 위치마다 요청받았으면 각각 채우세요. TODO 완료를 기다리거나 줄 번호를 다시 묻지 마세요.';
  const system = guard.tutorSystemPrompt(context, canFocus);
  const ask = [question.trim(), ...(screened.seeking ? [guard.SEEKING_NOTE] : []),
    ...(wantsNote ? [`[ClassTime 안내] ${noteGuidance}`] : [])].join('\n\n');
  const messages = [...history, { role: 'user', content: ask }];
  let correction = '';
  for (let round = 0; round < 2; round++) {
    let draftBlocked = false;
    const retryingNote = correction?.problem === '요청한 팝업 메모가 빠졌습니다';
    onProgress(retryingNote ? '코드에 붙일 메모를 다시 준비하고 있습니다…'
      : round ? '안전한 표현으로 다시 답변을 작성하고 있습니다…' : '답변을 작성하고 있습니다…');
    const result = await runModel(service, target, { system, messages: correction ? [...messages, { role: 'user', content: correction.note }] : messages,
      schema: canFocus ? guard.CODE_REPLY_SCHEMA : null, maxTokens: 8000, signal, onText: canFocus ? undefined : text => {
        // A quiz draft may repeat the student's current answer before the final review.
        if (item.answerValues?.some(Boolean)) return;
        if (draftBlocked || !text.trim()) return;
        if (guard.checkReply(text, item)) {
          draftBlocked = true;
          onClearDraft();
          return;
        }
        onText(text);
      } });
    signal?.throwIfAborted();
    const reply = result.refused ? '' : String((canFocus ? result.json?.reply : result.text) ?? '').trim();
    onProgress('답변 내용을 확인하고 있습니다…');
    const proposals = key => canFocus && Array.isArray(result.json?.[key]) ? result.json[key].slice(0, 8) : [];
    const highlights = proposals('highlights').flatMap(proposal => {
      const focus = guard.codeFocus(proposal, item.files, true);
      if (!focus) return [];
      const note = typeof proposal.note === 'string' ? proposal.note.trim() : '';
      return [note && note.length <= 500 && !guard.checkReply(note, item) ? { ...focus, note } : focus];
    });
    const comments = proposals('comments').map(proposal => guard.codeComment(proposal?.text, guard.codeFocus(proposal?.location, item.files), item)).filter(Boolean);
    let problem = result.refused ? 'AI가 답하지 않음' : guard.checkReply(reply, item);
    const missingNote = wantsNote && (!highlights.some(focus => focus.note) ||
      (wantsNotePerHighlight && highlights.some(focus => !focus.note)));
    if (!problem && missingNote) problem = '요청한 팝업 메모가 빠졌습니다';
    if (!problem) {
      // Second look: the same service grades the reply against the rules (low effort: a short classification).
      onProgress('학습 안내 기준에 맞는지 확인하고 있습니다…');
      const review = await runModel(service, { ...target, effort: 'low' }, { system: guard.reviewPrompt(context),
        messages: [{ role: 'user', content: guard.reviewMessage(question, reply, comments, highlights) }],
        schema: guard.REVIEW_SCHEMA, maxTokens: 4000, signal }).catch(() => null);
      signal?.throwIfAborted();
      if (!review || review.refused || review.json?.verdict !== 'ok') problem = '검토를 통과하지 못함';
    }
    if (!problem) {
      if (draftBlocked) onClearDraft();
      onProgress('답변을 마무리하고 있습니다…');
      return { reply: spaceLongReply(reply), ...notice, ...(highlights.length ? { highlights } : {}), ...(comments.length ? { comments } : {}) };
    }
    onClearDraft();
    const guidance = missingNote ? `${noteGuidance} 정답과 풀이 공개는 계속 제한하세요.` : problem === guard.HIGHLIGHT_WORDING
      ? '화면 조작 안내는 빼고, 요청받은 주석과 강조를 응답 필드로 지정하세요.'
      : '학생이 실제로 물은 내용에 맞춰 다시 답하세요. 정답, 풀이 코드와 정오 판정은 피하세요.';
    correction = { problem, note: `[ClassTime 안내] 방금 답변은 학생에게 보여 줄 수 없습니다(${problem}). ${guidance} 학생에게는 이 안내를 언급하지 마세요.` };
  }
  onProgress('안전한 학습 안내를 준비하고 있습니다…');
  const reply = correction?.problem === '요청한 팝업 메모가 빠졌습니다' ? '이번에는 코드에 붙일 메모를 만들지 못했어요.'
    : correction?.problem === guard.HIGHLIGHT_WORDING ? '지금은 요청한 코드 동작을 완료하지 못했어요.' : guard.SAFE_REPLY;
  return { reply, guarded: true, ...notice };
}

module.exports = { tutorAsk };

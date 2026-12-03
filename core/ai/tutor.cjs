'use strict';

const guard = require('./tutor-guard.cjs');
const { runModel } = require('./request.cjs');
const { isQuiz } = require('../quiz.cjs');

/**
 * Student: one tutor question. `item` comes from the open .classtime (never from the page).
 * history: earlier [{ role, content }] of this pop-up. Returns { reply, blocked?, guarded? }.
 */
async function tutorAsk(service, { item, history, question, override = {}, signal, onProgress = () => {}, onText = () => {}, onClearDraft = () => {} }) {
  signal?.throwIfAborted();
  const screened = guard.screenQuestion(question);
  if (screened.blocked) return { reply: screened.reason, blocked: true, injection: !!screened.injection };
  onProgress('질문을 살펴보고 있습니다…');
  const target = service.resolve(override);
  const context = guard.tutorContext(item);
  const canFocus = !isQuiz(item.problem) && !!item.files?.length;
  const system = guard.tutorSystemPrompt(context, canFocus);
  const ask = question.trim() + (screened.seeking ? `\n\n${guard.SEEKING_NOTE}` : '');
  const messages = [...history, { role: 'user', content: ask }];
  let correction = '';
  for (let round = 0; round < 2; round++) {
    let draftBlocked = false;
    onProgress(round ? '안전한 표현으로 다시 답변을 작성하고 있습니다…' : '답변을 작성하고 있습니다…');
    const result = await runModel(service, target, { system, messages: correction ? [...messages, { role: 'assistant', content: correction.reply }, { role: 'user', content: correction.note }] : messages,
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
    const focus = canFocus ? guard.codeFocus(result.json?.focus, item.files) : null;
    const proposedComment = canFocus ? result.json?.comment : null;
    const comment = proposedComment ? guard.codeComment(proposedComment.text, guard.codeFocus(proposedComment.location, item.files), item) : null;
    let problem = result.refused ? 'AI가 답하지 않음' : guard.checkReply(reply, item);
    if (!problem) {
      // Second look: the same service grades the reply against the rules (low effort: a short classification).
      onProgress('학습 안내 기준에 맞는지 확인하고 있습니다…');
      const review = await runModel(service, { ...target, effort: 'low' }, { system: guard.reviewPrompt(context),
        messages: [{ role: 'user', content: guard.reviewMessage(question, reply, comment, focus) }],
        schema: guard.REVIEW_SCHEMA, maxTokens: 4000, signal }).catch(() => null);
      signal?.throwIfAborted();
      if (!review || review.refused || review.json?.verdict !== 'ok') problem = review?.json?.reason || '검토를 통과하지 못함';
    }
    if (!problem) {
      if (draftBlocked) onClearDraft();
      onProgress('답변을 마무리하고 있습니다…');
      return { reply, ...(focus ? { focus } : {}), ...(comment ? { comment } : {}) };
    }
    onClearDraft();
    const guidance = problem === guard.HIGHLIGHT_WORDING
      ? '화면 조작 안내는 빼고, 요청받은 주석과 강조를 응답 필드로 지정하세요.'
      : '학생이 실제로 물은 내용에 맞춰 다시 답하세요. 정답, 풀이 코드와 정오 판정은 피하세요.';
    correction = { problem, reply: reply || '(응답 없음)', note: `[ClassTime 안내] 방금 답변은 학생에게 보여 줄 수 없습니다(${problem}). ${guidance} 학생에게는 이 안내를 언급하지 마세요.` };
  }
  onProgress('안전한 학습 안내를 준비하고 있습니다…');
  const reply = correction?.problem === guard.HIGHLIGHT_WORDING ? '지금은 요청한 코드 동작을 완료하지 못했어요.' : guard.SAFE_REPLY;
  return { reply, guarded: true };
}

module.exports = { tutorAsk };

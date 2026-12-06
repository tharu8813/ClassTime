'use strict';
// AI 도우미 transcripts on this PC (docs/AI_ASSIST.md). Kept for 7 days, per owner, separate from
// ai-settings.json so a chat never sits in the credential file or in a lesson.
const { STUDY_KINDS } = require('./tutor-tools.cjs');
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 30;
const MAX_MESSAGES = 40;
const MAX_CHARS = 8000;
const MAX_ENTRIES = 197; // 16 rounds of up to 11 entries, plus 5 extra instructions
const OWNER = /^(teacher|student:[0-9a-f-]{36})$/;
const NOTICES = Object.freeze(['answer-seeking', 'no-reply', 'code-action-failed', 'review-failed']);
const LEGACY_TUTOR_WARNINGS = new Map([
  ['이번에는 바로 도움이 될 답변을 만들지 못했어요. 막힌 부분이나 오류 메시지가 있으면 그 지점부터 같이 볼게요.', 'no-reply'],
  ['이번에는 코드에 붙일 메모를 만들지 못했어요.', 'code-action-failed'],
  ['지금은 요청한 코드 동작을 완료하지 못했어요.', 'code-action-failed']
]);

function cleanText(value, max = MAX_CHARS) {
  const text = String(value ?? '').slice(0, max);
  return text.trim() ? text : '';
}

function normalizeTutorCard(entry) {
  if (!STUDY_KINDS.includes(entry?.kind) || !Array.isArray(entry.items)) return null;
  const items = entry.items.slice(0,8).map(item => {
    if (!item || item.kind !== entry.kind || typeof item.groupId !== 'string' || !/^[a-f0-9-]{36}$/i.test(item.groupId)
      || !Number.isInteger(item.order) || item.order < 0 || item.order >= 8
      || typeof item.file !== 'string' || !item.file || item.file.length > 512
      || typeof item.source !== 'string' || !item.source.trim() || item.source.length > 800
      || typeof item.note !== 'string' || !item.note.trim() || item.note.length > 500
      || !['startLine','startColumn','endLine','endColumn'].every(key => Number.isSafeInteger(item[key]) && item[key] > 0 && item[key] <= 10000000)
      || item.endLine < item.startLine || item.endLine >= item.startLine+5
      || (item.endLine === item.startLine && item.endColumn <= item.startColumn)) return null;
    const {kind,groupId,order,file,source,note,startLine,startColumn,endLine,endColumn} = item;
    const clean = {kind,groupId,order,file,source,note,startLine,startColumn,endLine,endColumn};
    if (kind === 'trace') {
      const values = Object.entries(item.values || {});
      if (!values.length || values.length > 5 || values.some(([name,value]) => !/^[A-Za-z_][A-Za-z0-9_]{0,29}$/.test(name) || !Number.isInteger(value) || value < -2147483648 || value > 2147483647)) return null;
      clean.values = Object.fromEntries(values);
    }
    if (kind === 'compare') {
      if (typeof item.before !== 'string' || item.before.length > 800) return null;
      clean.before = item.before;
      if (item.after !== undefined) {
        if (typeof item.after !== 'string' || item.after.length > 800 || !['insert','delete','replace'].includes(item.changeType) ||
          ![item.oldLine,item.newLine].every(n=>Number.isSafeInteger(n)&&n>0&&n<=10000000) ||
          (item.changeType==='delete' ? !item.before || item.after!=='' : item.after!==item.source || (item.changeType==='insert' ? item.before!=='' : !item.before))) return null;
        Object.assign(clean,{after:item.after,changeType:item.changeType,oldLine:item.oldLine,newLine:item.newLine});
      }
    }
    return clean;
  });
  if (!items.length || items.some(item => !item) || items.some((item,index) => item.groupId !== items[0].groupId || item.order !== index)) return null;
  return {type:'tutor-card',kind:entry.kind,items};
}
function tutorCardEntries(highlights) {
  const list = Array.isArray(highlights) ? highlights : [];
  return STUDY_KINDS.map(kind => normalizeTutorCard({kind,items:list.filter(item => item?.kind === kind)})).filter(Boolean);
}
function normalizeEntry(entry) {
  if (entry?.type === 'tutor-card') return normalizeTutorCard(entry);
  if (entry?.type === 'skill') {
    const names = Array.isArray(entry.names) ? [...new Set(entry.names.filter(name => typeof name === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(name)))].slice(0, 11) : [];
    return names.length ? { type: 'skill', names, reason: ['model','explicit','assisted','automatic','fallback','tool-fallback'].includes(entry.reason) ? entry.reason : 'model' } : null;
  }
  if (entry?.type === 'guidance') {
    const text = cleanText(entry.text, 2000);
    return text ? { type: 'guidance', text, status: entry.status === 'applied' ? 'applied' : 'interrupted' } : null;
  }
  if (entry?.type === 'qa' && Array.isArray(entry.questions)) {
    const questions = entry.questions.slice(0, 4).filter(item => item?.id && item.prompt)
      .map(item => {
        const question = { id: cleanText(item.id, 150), prompt: cleanText(item.prompt, 800) };
        if (Array.isArray(item.options) && item.options.length) question.options = item.options.slice(0, 8).map(option => cleanText(option, 200));
        return question;
      });
    const answers = Array.isArray(entry.answers) ? entry.answers.slice(0, 4).filter(item => item?.id)
      .map(item => ({ id: cleanText(item.id, 150), text: cleanText(item.text, 4000) })) : [];
    return questions.length ? { type: 'qa', questions, answers } : null;
  }
  if (entry?.type !== 'step' || !['read', 'change', 'delete'].includes(entry.kind) || typeof entry.label !== 'string') return null;
  const status = ['done', 'rejected', 'failed', 'skipped'].includes(entry.status) ? entry.status : 'interrupted';
  const step = { type: 'step', op: cleanText(entry.op, 40), kind: entry.kind, label: cleanText(entry.label, 200), status };
  if (status === 'done' && entry.kind !== 'read' && Number.isSafeInteger(entry.checkpoint) && entry.checkpoint > 0 && typeof entry.checkpointWorkspaceId === 'string' && entry.checkpointWorkspaceId) {
    step.checkpoint = entry.checkpoint;
    step.checkpointWorkspaceId = cleanText(entry.checkpointWorkspaceId, 150);
    if (entry.checkpointBatch === true) step.checkpointBatch = true;
  }
  if (entry.caption) step.caption = cleanText(entry.caption, 200);
  if (entry.error) step.error = cleanText(entry.error, 500);
  if (Array.isArray(entry.items)) step.items = entry.items.slice(0, 12).map(item => cleanText(item, 500)).filter(Boolean);
  if (Array.isArray(entry.diff)) step.diff = entry.diff.slice(0, 24).map(item => ({
    label: cleanText(item?.label, 80), before: item?.before == null ? null : cleanText(item.before, 4000),
    after: item?.after == null ? null : cleanText(item.after, 4000)
  }));
  const target = entry.target;
  if (status === 'done' && target?.workspaceId && target.id && ['problem', 'lesson'].includes(target.kind)) {
    step.target = { workspaceId: cleanText(target.workspaceId, 150), kind: target.kind, id: cleanText(target.id, 150) };
  }
  return step;
}

function normalizeMessage(message) {
  if (!message || (message.role !== 'user' && message.role !== 'assistant')) return null;
  const content = cleanText(message.content);
  const notice = message.role === 'assistant' && NOTICES.includes(message.notice) ? message.notice : null;
  if (!content && !notice) return null;
  const result = { role: message.role, content };
  if (message.role === 'assistant') {
    if (typeof message.turnId === 'string' && message.turnId) result.turnId = cleanText(message.turnId, 150);
    if (message.failed === true || !content) result.failed = true;
    if (notice) result.notice = notice;
    if (Number.isSafeInteger(message.checkpoint) && message.checkpoint > 0) result.checkpoint = message.checkpoint;
    if (message.outcome && typeof message.outcome === 'object') {
      result.outcome = {};
      for (const key of ['applied', 'failed', 'rejected', 'read', 'skipped']) {
        if (Number.isSafeInteger(message.outcome[key])) result.outcome[key] = message.outcome[key];
      }
      if (typeof message.outcome.saved === 'boolean') result.outcome.saved = message.outcome.saved;
    }
    const entries = Array.isArray(message.entries) ? message.entries.slice(-MAX_ENTRIES).map(normalizeEntry).filter(Boolean) : [];
    if (entries.length) result.entries = entries;
  }
  return result;
}

function normalizeSession(session, now) {
  if (!session || typeof session.id !== 'string' || !session.id) return null;
  const workspaceId = typeof session.workspaceId === 'string' && cleanText(session.workspaceId, 150);
  const messages = (Array.isArray(session.messages) ? session.messages : []).map(message => {
    if (workspaceId && workspaceId.startsWith('tutor:') && message?.role === 'assistant') {
      const notice = LEGACY_TUTOR_WARNINGS.get(message.content);
      if (notice) return normalizeMessage({ role: 'assistant', content: '', notice: message.notice === 'answer-seeking' ? message.notice : notice });
    }
    return normalizeMessage(message);
  }).filter(Boolean).slice(-MAX_MESSAGES);
  if (!messages.length) return null;
  const updatedAt = Number(session.updatedAt);
  if (!Number.isFinite(updatedAt) || updatedAt > now + 60_000 || updatedAt < now - KEEP_MS) return null;
  const first = messages.find(message => message.role === 'user');
  const title = cleanText(session.title, 80) || cleanText(String(first?.content || '').replace(/\s+/g, ' '), 40) || '새 대화';
  return { id: session.id, title, updatedAt, messages, ...(workspaceId ? { workspaceId } : {}) };
}

function prune(sessions, now = Date.now()) {
  return (Array.isArray(sessions) ? sessions : [])
    .map(session => normalizeSession(session, now))
    .filter(Boolean)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_SESSIONS);
}

function load(raw, now = Date.now()) {
  const owners = {};
  const source = raw && typeof raw === 'object' ? raw.owners : null;
  if (source && typeof source === 'object') {
    for (const [owner, bucket] of Object.entries(source)) {
      if (!OWNER.test(owner)) continue;
      const sessions = prune(bucket?.sessions, now);
      if (sessions.length) owners[owner] = { sessions };
    }
  }
  return { version: 1, owners };
}

function upsert(doc, { owner, id, workspaceId, turnId, user, assistant, entries, failed, checkpoint, outcome, notice, now = Date.now() }) {
  const next = load(doc, now);
  if (!OWNER.test(owner) || typeof id !== 'string' || !id) return next;
  const bucket = next.owners[owner] || { sessions: [] };
  const previous = bucket.sessions.find(session => session.id === id);
  const messages = [...(previous?.messages || [])];
  const assistantMessage = normalizeMessage({ role: 'assistant', content: assistant, entries, failed, turnId, checkpoint, outcome, notice });
  const existing = turnId ? messages.findIndex(message => message.turnId === turnId) : -1;
  if (existing >= 0) messages[existing] = assistantMessage;
  else messages.push(normalizeMessage({ role: 'user', content: user }), assistantMessage);
  if (!messages.length) return next;
  const title = previous?.title || cleanText(String(user || '').replace(/\s+/g, ' '), 40) || '새 대화';
  const session = { id, title, updatedAt: now, messages, workspaceId: workspaceId || previous?.workspaceId };
  const sessions = prune([session, ...bucket.sessions.filter(item => item.id !== id)], now);
  if (sessions.length) next.owners[owner] = { sessions };
  else delete next.owners[owner];
  return next;
}

function list(doc, owner, activeId, workspaceId) {
  return (doc?.owners?.[owner]?.sessions || []).filter(session => workspaceId === undefined || !session.workspaceId || workspaceId === session.workspaceId).map(session => ({
    id: session.id, title: session.title, updatedAt: session.updatedAt, active: session.id === activeId,
    ...(session.workspaceId ? { workspaceId: session.workspaceId } : {})
  }));
}

function read(doc, owner, id) {
  return doc?.owners?.[owner]?.sessions?.find(session => session.id === id) || null;
}

function modelHistory(messages) {
  return messages.filter((message, index) => message.role === 'assistant' ? !message.failed : !messages[index + 1]?.failed)
    .map(({ role, content, entries = [] }) => {
      const notes = [];
      for (const entry of entries) {
        if (entry.type === 'step' && entry.kind !== 'read' && entry.status === 'done') {
          notes.push(`적용한 변경: ${entry.op} ${entry.label}${entry.caption ? ` · ${entry.caption}` : ''}`);
        } else if (entry.type === 'guidance' && entry.status === 'applied') {
          notes.push(`작업 중 교사 지시: ${entry.text}`);
        } else if (entry.type === 'qa' && entry.answers.length) {
          for (const question of entry.questions) {
            notes.push(`교사 답변: ${question.prompt} → ${entry.answers.find(answer => answer.id === question.id)?.text || '(무응답)'}`);
          }
        }
      }
      return { role, content: notes.length ? `${content}\n\n${notes.join('\n')}` : content };
    });
}

module.exports = { KEEP_MS, load, upsert, list, read, prune, modelHistory, tutorCardEntries };

'use strict';
// AI 도우미 transcripts on this PC (docs/AI_ASSIST.md). Kept for 7 days, per owner, separate from
// ai-settings.json so a chat never sits in the credential file or in a lesson.
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 30;
const MAX_MESSAGES = 40;
const MAX_CHARS = 8000;
const OWNER = /^(teacher|student:[0-9a-f-]{36})$/;

function cleanText(value, max = MAX_CHARS) {
  const text = String(value ?? '').slice(0, max);
  return text.trim() ? text : '';
}

function normalizeMessage(message) {
  if (!message || (message.role !== 'user' && message.role !== 'assistant')) return null;
  const content = cleanText(message.content);
  return content ? { role: message.role, content } : null;
}

function normalizeSession(session, now) {
  if (!session || typeof session.id !== 'string' || !session.id) return null;
  const messages = (Array.isArray(session.messages) ? session.messages : []).map(normalizeMessage).filter(Boolean).slice(-MAX_MESSAGES);
  if (!messages.length) return null;
  const updatedAt = Number(session.updatedAt);
  if (!Number.isFinite(updatedAt) || updatedAt > now + 60_000 || updatedAt < now - KEEP_MS) return null;
  const first = messages.find(message => message.role === 'user');
  const title = cleanText(session.title, 80) || cleanText(String(first?.content || '').replace(/\s+/g, ' '), 40) || '새 대화';
  return { id: session.id, title, updatedAt, messages };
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

function upsert(doc, { owner, id, user, assistant, now = Date.now() }) {
  const next = load(doc, now);
  if (!OWNER.test(owner) || typeof id !== 'string' || !id) return next;
  const bucket = next.owners[owner] || { sessions: [] };
  const previous = bucket.sessions.find(session => session.id === id);
  const messages = [...(previous?.messages || []),
    normalizeMessage({ role: 'user', content: user }),
    normalizeMessage({ role: 'assistant', content: assistant })].filter(Boolean).slice(-MAX_MESSAGES);
  if (!messages.length) return next;
  const title = previous?.title || cleanText(String(user || '').replace(/\s+/g, ' '), 40) || '새 대화';
  const session = { id, title, updatedAt: now, messages };
  const sessions = prune([session, ...bucket.sessions.filter(item => item.id !== id)], now);
  if (sessions.length) next.owners[owner] = { sessions };
  else delete next.owners[owner];
  return next;
}

function list(doc, owner, activeId) {
  return (doc?.owners?.[owner]?.sessions || []).map(session => ({
    id: session.id, title: session.title, updatedAt: session.updatedAt, active: session.id === activeId
  }));
}

function read(doc, owner, id) {
  return doc?.owners?.[owner]?.sessions?.find(session => session.id === id) || null;
}

module.exports = { KEEP_MS, load, upsert, list, read, prune };

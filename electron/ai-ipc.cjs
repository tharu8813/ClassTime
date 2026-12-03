'use strict';
// Optional AI features (docs/AI_ASSIST.md). Each person (the teacher, or each student's
// .classtime profile) with their own accounts:
//   - ChatGPT plan: OpenAI's official Sign in with ChatGPT (core/ai/chatgpt-auth.cjs), in the system browser.
//   - Claude API / OpenAI API: an API key from the service's developer console.
// Credentials stay in the main process, encrypted with the operating system's protected storage (Electron safeStorage:
// DPAPI on Windows, Keychain on macOS) in userData/ai-settings.json — never in pages, logs, lesson or result files.
//   Teacher: ai:agent-* — the floating AI 도우미 reads and changes the open workspace (core/ai/agent.cjs), asking
//            the teacher before changes as the permission level (묻기 / 자동 / 항상) says.
//            ai:author — single proposals for the problem being edited (core/ai/authoring.cjs).
//   Student: ai:tutor-open opens the tutor pop-up for a problem the teacher approved (problem.aiHelp); the pop-up
//            asks through ai:tutor-* and every question goes through core/ai/tutor-guard.cjs.
const fsSync = require('node:fs'), path = require('node:path');
const { randomUUID } = require('node:crypto');
const { writeAtomic } = require('../core/atomic-file.cjs');
const providers = require('../core/ai/providers.cjs');
const chatgpt = require('../core/ai/chatgpt-auth.cjs');
const openrouter = require('../core/ai/openrouter-auth.cjs');
const cloudflare = require('../core/ai/cloudflare.cjs');
const guard = require('../core/ai/tutor-guard.cjs');
const { authoringRequest, normalizeProposal } = require('../core/ai/authoring.cjs');
const agent = require('../core/ai/agent.cjs');
const chats = require('../core/ai/chats.cjs');
const contextUsage = require('../core/ai/context.cjs');

const DEFAULT_PREFERENCES = Object.freeze({ provider: 'claude', effort: 'high',
  models: Object.freeze({ claude: providers.PROVIDERS.claude.defaultModel, openai: providers.PROVIDERS.openai.defaultModel,
    openrouter: providers.PROVIDERS.openrouter.defaultModel, cloudflare: cloudflare.MODEL, chatgpt: '' }) });
const mask = key => `${key.slice(0, Math.min(7, key.length - 4))}…${key.slice(-4)}`;
const OWNER = /^(teacher|student:[0-9a-f-]{36})$/;
const NOT_CONNECTED = 'ChatGPT에 연결하지 않았습니다. 앱 설정 > AI 도우미에서 [Continue with ChatGPT]로 연결하세요.';

/**
 * owner(): whose accounts are in use — 'teacher', or `student:<profile id>` of the open .classtime (null when no file
 * is open). A student's accounts belong to that password-protected profile, so on a shared PC another student does not
 * use them.
 */
function createAiService({ userData, safeStorage, role, owner = () => (role === 'teacher' ? 'teacher' : null),
  complete = providers.complete, listModels = providers.listModels, plan = chatgpt, router = openrouter,
  workersAi = null, completeWorkersAi = cloudflare.complete,
  openBrowser = async () => { throw new Error('브라우저를 열 수 없습니다.'); } }) {
  const filename = path.join(userData, 'ai-settings.json');
  const stored = { hostId: chatgpt.newHostId(), owners: {} };
  const sessionSecrets = new Map(); // `${owner}:${provider}` → secret, only when the protected store is unavailable
  const allowedProvider = id => providers.isProvider(id) && (id !== 'openrouter' || role === 'teacher');
  try {
    const saved = JSON.parse(fsSync.readFileSync(filename, 'utf8'));
    if (chatgpt.validHostId(saved.hostId)) stored.hostId = saved.hostId;
    for (const [key, value] of Object.entries(saved.owners || {})) {
      if (OWNER.test(key) && value && typeof value === 'object') stored.owners[key] = { preferences: normalizePreferences(value.preferences), accounts: value.accounts && typeof value.accounts === 'object' ? value.accounts : {} };
    }
  } catch { /* first run or unreadable: defaults */ }
  const canProtect = () => { try { return safeStorage?.isEncryptionAvailable() === true; } catch { return false; } };
  let saving = Promise.resolve();
  const save = () => (saving = saving.catch(() => {}).then(() => writeAtomic(filename, JSON.stringify(stored))));
  const locks = new Map();

  function currentOwner({ required = true } = {}) {
    const key = owner();
    if (!key || !OWNER.test(key)) { if (required) throw new Error('수업 파일을 열고 내 학생 정보로 로그인한 뒤 AI 계정을 연결하세요.'); return null; }
    return key;
  }
  const record = key => (stored.owners[key] ||= { preferences: structuredClone(DEFAULT_PREFERENCES), accounts: {} });
  function normalizePreferences(value = {}) {
    const result = structuredClone(DEFAULT_PREFERENCES);
    if (allowedProvider(value?.provider)) result.provider = value.provider;
    if (providers.EFFORT_IDS.includes(value?.effort)) result.effort = value.effort;
    for (const id of Object.keys(providers.PROVIDERS)) {
      try { if (value?.models?.[id]) result.models[id] = providers.checkModel(value.models[id], id); } catch { /* keep default */ }
    }
    return result;
  }
  // ---- secrets -------------------------------------------------------------------------------------------
  function readSecret(key, provider) {
    const memory = sessionSecrets.get(`${key}:${provider}`); if (memory) return memory;
    const account = stored.owners[key]?.accounts?.[provider];
    if (!account?.secret || !canProtect()) return null;
    try { return safeStorage.decryptString(Buffer.from(account.secret, 'base64')); } catch { return null; }
  }
  function writeSecret(key, provider, secret, info) {
    const accounts = record(key).accounts, { secret: _old, thisRunOnly: _flag, ...rest } = info || {};
    if (canProtect()) { accounts[provider] = { ...rest, secret: safeStorage.encryptString(secret).toString('base64') }; sessionSecrets.delete(`${key}:${provider}`); }
    else { accounts[provider] = { ...rest, thisRunOnly: true }; sessionSecrets.set(`${key}:${provider}`, secret); }
  }
  const planRecord = key => { const secret = readSecret(key, 'chatgpt'); try { return secret ? JSON.parse(secret) : null; } catch { return null; } };

  function status() {
    const key = currentOwner({ required: false }), mine = key ? record(key) : { preferences: structuredClone(DEFAULT_PREFERENCES), accounts: {} };
    return {
      role, owner: key ? (key === 'teacher' ? 'teacher' : 'student') : null, protectedStore: canProtect(),
      preferences: structuredClone(mine.preferences), efforts: providers.EFFORTS, usageUrl: chatgpt.AUTH.usage,
      providers: Object.entries(providers.PROVIDERS).filter(([id]) => allowedProvider(id)).map(([id, info]) => {
        const account = mine.accounts[id], loggedIn = !!(key && (id === 'cloudflare' ? workersAi : readSecret(key, id)));
        return { id, label: info.label, kind: info.kind, keyHint: info.keyHint || '', consoleUrl: info.consoleUrl || '',
          models: id === 'chatgpt' ? (account?.models || []) : info.models, loggedIn,
          account: loggedIn ? { hint: account?.hint || '', email: account?.email || '', name: account?.name || '', at: account?.at || null,
            thisRunOnly: !!account?.thisRunOnly, planUsage: account?.planUsage === true, welcomed: account?.welcomed === true } : null };
      })
    };
  }
  async function login({ provider, apiKey: key } = {}) {
    const who = currentOwner();
    if (!providers.isProvider(provider) || providers.PROVIDERS[provider].kind !== 'key') throw new Error('지원하지 않는 AI 서비스입니다.');
    const value = typeof key === 'string' ? key.trim() : '';
    if (value.length < 20 || value.length > 400 || /\s/.test(value)) throw new Error('API 키를 정확히 붙여 넣으세요.');
    const models = await listModels({ provider, apiKey: value }); // fails for a wrong key
    writeSecret(who, provider, value, { hint: mask(value), at: new Date().toISOString() });
    await save();
    return { status: status(), models };
  }
  /** Sign in with ChatGPT in the system browser; the plan-usage permission must be granted. */
  let pendingSignIn = null;
  async function chatgptLogin() {
    const who = currentOwner();
    if (pendingSignIn) throw new Error('ChatGPT 로그인 창이 이미 열려 있습니다. 브라우저에서 계속하거나 [취소]를 누르세요.');
    pendingSignIn = new AbortController();
    try {
      const previous = planRecord(who);
      const result = await plan.signIn({ hostId: stored.hostId, previous, openBrowser, signal: pendingSignIn.signal });
      if (!result.planUsage) {
        // Signed in, but without permission to use the ChatGPT plan: nothing is kept, and the person is told why.
        await plan.revoke(result);
        throw new Error('ChatGPT에 로그인했지만 [ChatGPT 요금제 사용] 권한이 허용되지 않았습니다. 다시 연결하고 권한을 허용하세요. (사용 가능한 Go·Plus·Pro·Business 요금제 계정만 지원됩니다)');
      }
      const models = await plan.listPlanModels(result.accessToken).catch(() => []);
      const prefs = record(who).preferences;
      if (models.length && !models.some(([slug]) => slug === prefs.models.chatgpt)) prefs.models.chatgpt = models[0][0];
      const welcomed = record(who).accounts.chatgpt?.welcomed === true && previous?.sub === result.sub;
      writeSecret(who, 'chatgpt', JSON.stringify(result), { email: result.email, name: result.name, at: new Date().toISOString(), planUsage: true, models, welcomed });
      await save();
      return status();
    } finally { pendingSignIn = null; }
  }
  function chatgptCancel() { pendingSignIn?.abort(); return true; }
  let pendingRouter = null;
  async function openrouterLogin() {
    if (role !== 'teacher') throw new Error('OpenRouter는 만 18세 이상 교사용입니다.');
    const who = currentOwner();
    if (pendingRouter) throw new Error('OpenRouter 로그인 창이 이미 열려 있습니다.');
    const controller = new AbortController();
    pendingRouter = controller;
    try {
      const key = await router.signIn({ openBrowser, signal: controller.signal });
      controller.signal.throwIfAborted();
      writeSecret(who, 'openrouter', key, { hint: mask(key), at: new Date().toISOString() });
      await save();
      return status();
    } finally { controller.abort(); pendingRouter = null; }
  }
  function openrouterCancel() { pendingRouter?.abort(); return true; }
  async function markWelcomed() {
    const who = currentOwner(), account = record(who).accounts.chatgpt;
    if (account) { account.welcomed = true; await save(); }
    return status();
  }
  async function logout({ provider } = {}) {
    const who = currentOwner();
    if (!allowedProvider(provider)) throw new Error('지원하지 않는 AI 서비스입니다.');
    if (provider === 'chatgpt') await plan.revoke(planRecord(who));
    sessionSecrets.delete(`${who}:${provider}`); delete record(who).accounts[provider]; await save();
    return status();
  }
  async function models({ provider } = {}) {
    const who = currentOwner();
    if (!allowedProvider(provider)) throw new Error('지원하지 않는 AI 서비스입니다.');
    if (provider === 'cloudflare') return workersAi ? [cloudflare.MODEL] : [];
    if (provider === 'chatgpt') {
      const token = await planToken(who);
      const list = await plan.listPlanModels(token.accessToken);
      record(who).accounts.chatgpt.models = list; await save();
      return list.map(([slug]) => slug);
    }
    const key = readSecret(who, provider); if (!key) throw new Error(`${providers.PROVIDERS[provider].label}에 먼저 로그인하세요.`);
    return listModels({ provider, apiKey: key });
  }
  async function setPreferences(value) {
    const who = currentOwner();
    if (value?.provider !== undefined && !allowedProvider(value.provider)) throw new Error('지원하지 않는 AI 서비스입니다.');
    if (value?.effort !== undefined) providers.checkEffort(value.effort);
    for (const [id, model] of Object.entries(value?.models || {})) providers.checkModel(model, id);
    const mine = record(who);
    mine.preferences = normalizePreferences({ ...mine.preferences, ...value, models: { ...mine.preferences.models, ...(value?.models || {}) } });
    await save(); return status();
  }
  /** A ChatGPT plan token for this person, refreshed (serialized per person) when near expiry. */
  function planToken(who) {
    const previous = locks.get(who) || Promise.resolve();
    const next = previous.catch(() => {}).then(async () => {
      const current = planRecord(who);
      if (!current) throw new Error(NOT_CONNECTED);
      try {
        return await plan.freshToken(current, { save: async fresh => { writeSecret(who, 'chatgpt', JSON.stringify(fresh), { ...record(who).accounts.chatgpt, planUsage: fresh.planUsage }); await save(); } });
      } catch (error) {
        if (error.relogin) { sessionSecrets.delete(`${who}:chatgpt`); delete record(who).accounts.chatgpt; await save(); }
        throw error;
      }
    });
    locks.set(who, next);
    return next;
  }
  /** The service, model and effort for one request: this person's settings, overridden per request if given. */
  function resolve(override = {}) {
    const who = currentOwner(), prefs = record(who).preferences;
    const provider = providers.isProvider(override.provider) ? override.provider : prefs.provider;
    if (!allowedProvider(provider)) throw new Error('지원하지 않는 AI 서비스입니다.');
    const model = override.model ? providers.checkModel(override.model, provider) : prefs.models[provider];
    const effort = override.effort ? providers.checkEffort(override.effort) : prefs.effort;
    const label = providers.PROVIDERS[provider].label;
    if (provider === 'cloudflare') {
      if (!workersAi) throw new Error('이 PC에 학교 Cloudflare Workers AI 연결이 설정되지 않았습니다.');
      return { provider, model, effort, owner: who };
    }
    if (!readSecret(who, provider)) throw new Error(provider === 'chatgpt' ? NOT_CONNECTED : `${label}에 로그인하지 않았습니다. 앱 설정 > AI 도우미에서 로그인하세요.`);
    if (!model) throw new Error(`${label}에서 쓸 모델을 앱 설정 > AI 도우미에서 고르세요.`);
    return { provider, model, effort, owner: who };
  }
  async function run(target, request) {
    if (target.provider === 'cloudflare') {
      if (!workersAi) throw new Error('이 PC에 학교 Cloudflare Workers AI 연결이 설정되지 않았습니다.');
      try { return await completeWorkersAi(workersAi, request); }
      catch (error) {
        if (error.status === 401) throw new Error('학교 Cloudflare Workers AI 연결을 확인하세요. 관리자에게 문의하세요.');
        throw providers.friendlyError('cloudflare', error);
      }
    }
    if (target.provider === 'chatgpt') {
      const token = await planToken(target.owner);
      if (!token.planUsage) throw new Error('ChatGPT 요금제 사용 권한이 없습니다. 다시 연결하세요.');
      return plan.completeWithPlan({ accessToken: token.accessToken, model: target.model, effort: target.effort, ...request });
    }
    const apiKey = readSecret(target.owner, target.provider);
    if (!apiKey) throw new Error(`${providers.PROVIDERS[target.provider].label}에 로그인하지 않았습니다.`);
    return complete({ provider: target.provider, model: target.model, effort: target.effort, apiKey, ...request });
  }
  return { status, login, chatgptLogin, chatgptCancel, openrouterLogin, openrouterCancel, markWelcomed, logout, models, setPreferences, resolve, run };
}

/** Teacher: proposals while writing a problem. */
async function author(service, payload, { signal } = {}) {
  const problem = payload?.problem;
  if (!problem || typeof problem !== 'object' || typeof problem.title !== 'string') throw new Error('문제를 먼저 선택하세요.');
  const request = authoringRequest({ task: payload.task, problem, language: payload.language, instruction: payload.instruction || '' });
  const target = service.resolve(payload);
  const result = await service.run(target, { ...request, maxTokens: 32000, signal });
  if (result.refused) throw new Error('AI가 이 요청을 처리하지 않았습니다. 요청 내용을 바꿔 다시 시도하세요.');
  return { task: payload.task, proposal: normalizeProposal(payload.task, result.json), model: result.model || target.model, provider: target.provider };
}

/**
 * Student: one tutor question. `item` is { problem, settings, files } from the open .classtime (never from the page).
 * history: earlier [{ role, content }] of this pop-up. Returns { reply, blocked?, guarded? }.
 */
async function tutorAsk(service, { item, history, question, override = {}, signal }) {
  const screened = guard.screenQuestion(question);
  if (screened.blocked) return { reply: screened.reason, blocked: true, injection: !!screened.injection };
  const target = service.resolve(override);
  const context = guard.tutorContext(item);
  const system = guard.tutorSystemPrompt(context);
  const ask = question.trim() + (screened.seeking ? `\n\n${guard.SEEKING_NOTE}` : '');
  const messages = [...history.slice(-guard.LIMITS.turns * 2), { role: 'user', content: ask }];
  let correction = '';
  for (let round = 0; round < 2; round++) {
    const result = await service.run(target, { system, messages: correction ? [...messages, { role: 'assistant', content: correction.reply }, { role: 'user', content: correction.note }] : messages,
      maxTokens: 8000, signal });
    const reply = result.refused ? '' : result.text.trim();
    let problem = result.refused ? 'AI가 답하지 않음' : guard.checkReply(reply, item);
    if (!problem) {
      // Second look: the same service grades the reply against the rules (low effort: a short classification).
      const review = await service.run({ ...target, effort: 'low' }, { system: guard.reviewPrompt(context),
        messages: [{ role: 'user', content: guard.reviewMessage(question, reply) }], schema: guard.REVIEW_SCHEMA, maxTokens: 4000, signal }).catch(() => null);
      if (!review || review.refused || review.json?.verdict !== 'ok') problem = review?.json?.reason || '검토를 통과하지 못함';
    }
    if (!problem) return { reply };
    correction = { reply: reply || '(응답 없음)', note: `[ClassTime 안내] 방금 답변은 학생에게 보여 줄 수 없습니다(${problem}). 규칙대로 정답·풀이 코드·정답 여부 확인 없이, 개념 설명과 스스로 생각할 질문으로만 다시 답하세요. 학생에게는 이 안내를 언급하지 마세요.` };
  }
  return { reply: guard.SAFE_REPLY, guarded: true };
}

function registerAiHandlers(ipcMain, { userData, role, safeStorage, shell, BrowserWindow, getMainWindow, learning = null, log = () => {}, appIcon, workersAi = null }) {
  // Only the app's official sign-in and usage destinations may open.
  const openBrowser = url => {
    const target = new URL(url);
    if (target.protocol !== 'https:' || !(['auth.openai.com', 'chatgpt.com'].includes(target.hostname) ||
      (target.origin === 'https://openrouter.ai' && target.pathname === '/auth'))) throw new Error('열 수 없는 주소입니다.');
    return shell.openExternal(target.href);
  };
  const service = createAiService({ userData, safeStorage, role, openBrowser, workersAi,
    owner: () => role === 'teacher' ? 'teacher' : (learning?.aiOwner() ? `student:${learning.aiOwner()}` : null) });
  const fromMain = event => { const main = getMainWindow(); if (!main || event.sender !== main.webContents) throw new Error('기본 ClassTime 창에서 사용하세요.'); };
  ipcMain.handle('ai:status', () => service.status());
  ipcMain.handle('ai:chatgpt-login', event => { fromMain(event); return service.chatgptLogin(); });
  ipcMain.handle('ai:chatgpt-cancel', event => { fromMain(event); return service.chatgptCancel(); });
  ipcMain.handle('ai:openrouter-login', event => { fromMain(event); return service.openrouterLogin(); });
  ipcMain.handle('ai:openrouter-cancel', event => { fromMain(event); return service.openrouterCancel(); });
  ipcMain.handle('ai:welcomed', event => { fromMain(event); return service.markWelcomed(); });
  ipcMain.handle('ai:open-usage', () => openBrowser(chatgpt.AUTH.usage));
  ipcMain.handle('ai:login', (event, p) => { fromMain(event); return service.login(p); });
  ipcMain.handle('ai:logout', (event, p) => { fromMain(event); return service.logout(p); });
  ipcMain.handle('ai:models', (_event, p) => service.models(p));
  ipcMain.handle('ai:preferences', (event, p) => { fromMain(event); return service.setPreferences(p); });

  if (role === 'teacher') {
    let running = null;
    ipcMain.handle('ai:author', async (event, p) => {
      fromMain(event);
      if (running) throw new Error('AI가 다른 요청을 처리하고 있습니다. 잠시 후 다시 시도하세요.');
      running = new AbortController();
      try { return await author(service, p, { signal: running.signal }); }
      catch (error) { log(`AI 작성 도우미 오류: ${error.message}`); throw error; }
      finally { running = null; }
    });
    ipcMain.handle('ai:cancel', event => { fromMain(event); running?.abort(); return true; });

    // ---- AI 도우미: the agent over the open workspace -----------------------------------------------------
    // The page sends its current workspace with each message; every applied change comes back as an
    // 'ai:agent-event' { type: 'workspace' } that the page takes over and saves like the teacher's own edits.
    let session = null, history = [], sessionId = null;
    const chatFile = path.join(userData, 'ai-chats.json');
    let chatDoc = chats.load(null);
    try { chatDoc = chats.load(JSON.parse(fsSync.readFileSync(chatFile, 'utf8'))); } catch { /* no chats yet, or a damaged file starts empty */ }
    const ownerId = () => owner() || 'teacher';
    const persistChats = () => writeAtomic(chatFile, JSON.stringify(chatDoc)).catch(error => log(`AI 대화 저장 실패: ${error.message}`));
    const usageOf = () => contextUsage.usage(history);
    const approvals = new Map(); // step id → resolve(boolean)
    const answers = new Map(); // question batch id → resolve({ answers } | null)
    const settle = value => { for (const resolve of approvals.values()) resolve(value); approvals.clear(); for (const resolve of answers.values()) resolve(null); answers.clear(); };
    ipcMain.handle('ai:agent-send', async (event, p) => {
      fromMain(event);
      if (session) throw new Error('AI 도우미가 앞의 요청을 처리하고 있습니다.');
      const mode = Object.hasOwn(agent.MODES, p?.mode) ? p.mode : 'ask';
      const target = service.resolve({ provider: p?.provider || undefined, model: p?.model || undefined, effort: p?.effort || undefined });
      session = { controller: new AbortController(), mode };
      const send = payload => { if (!event.sender.isDestroyed()) event.sender.send('ai:agent-event', payload); };
      let compressed = false;
      const packed = contextUsage.compressHistory(history);
      if (packed.compressed) {
        history = packed.history;
        compressed = true;
        send({ type: 'context', compressed: true, ...contextUsage.usage(history) });
      }
      try {
        const sections = Array.isArray(p?.sections) ? p.sections.filter(id => typeof id === 'string') : undefined;
        const result = await agent.runAgent({
          workspace: p?.workspace, activeProblemId: typeof p?.activeProblemId === 'string' ? p.activeProblemId : null,
          history, message: p?.message, signal: session.controller.signal, emit: send,
          focus: { sections, mentions: Array.isArray(p?.mentions) ? p.mentions : [] },
          getMode: () => session.mode,
          run: request => service.run(target, { ...request, signal: session.controller.signal }),
          approve: step => new Promise(resolve => {
            approvals.set(step.id, resolve);
            session.controller.signal.addEventListener('abort', () => resolve(false), { once: true });
          }),
          answer: batch => new Promise(resolve => {
            answers.set(batch.id, resolve);
            session.controller.signal.addEventListener('abort', () => resolve(null), { once: true });
          })
        });
        history = agent.remember(history, p.message, result);
        const again = contextUsage.compressHistory(history);
        history = again.history;
        if (again.compressed) {
          compressed = true;
          send({ type: 'context', compressed: true, ...contextUsage.usage(history) });
        }
        sessionId = sessionId || randomUUID();
        chatDoc = chats.upsert(chatDoc, { owner: ownerId(), id: sessionId, user: p.message, assistant: result.reply, now: Date.now() });
        await persistChats();
        return { reply: result.reply, changes: result.changes, model: target.model, provider: target.provider, context: usageOf(), compressed };
      } catch (error) { log(`AI 도우미 오류: ${error.message}`); throw error; }
      finally { settle(false); session = null; }
    });
    ipcMain.handle('ai:agent-approve', (event, p) => {
      fromMain(event);
      if (p?.mode && Object.hasOwn(agent.MODES, p.mode) && session) session.mode = p.mode;
      const resolve = approvals.get(String(p?.id || ''));
      if (resolve) { approvals.delete(String(p.id)); resolve(p.allow === true); }
      return true;
    });
    ipcMain.handle('ai:agent-answer', (event, p) => {
      fromMain(event);
      const resolve = answers.get(String(p?.id || ''));
      if (resolve) {
        answers.delete(String(p.id));
        const list = Array.isArray(p?.answers) ? p.answers.filter(item => item && typeof item.id === 'string').slice(0, 4).map(item => ({ id: item.id, text: String(item.text ?? '').slice(0, 4000) })) : [];
        resolve({ answers: list });
      }
      return true;
    });
    ipcMain.handle('ai:agent-mode', (event, p) => { fromMain(event); if (session && Object.hasOwn(agent.MODES, p?.mode)) session.mode = p.mode; return true; });
    ipcMain.handle('ai:agent-cancel', event => { fromMain(event); session?.controller.abort(); settle(false); return true; });
    ipcMain.handle('ai:agent-reset', event => {
      fromMain(event);
      if (session) throw new Error('AI가 작업 중입니다. 먼저 중지하세요.');
      history = []; sessionId = null;
      return { context: usageOf() };
    });
    ipcMain.handle('ai:agent-sessions', event => { fromMain(event); chatDoc = chats.load(chatDoc); return chats.list(chatDoc, ownerId(), sessionId); });
    ipcMain.handle('ai:agent-open', (event, p) => {
      fromMain(event);
      if (session) throw new Error('AI가 작업 중입니다. 먼저 중지하세요.');
      const found = chats.read(chatDoc, ownerId(), String(p?.id || ''));
      if (!found) throw new Error('대화를 찾을 수 없습니다.');
      sessionId = found.id;
      history = contextUsage.compressHistory(found.messages).history;
      return { id: found.id, title: found.title, messages: found.messages, context: usageOf() };
    });
    ipcMain.handle('ai:agent-usage', event => { fromMain(event); return usageOf(); });
    return service;
  }

  // ---- student: the tutor pop-up ------------------------------------------------------------------------
  const tutors = new Map(); // webContents id → { problemId, workspaceId, window, history, asked, busy, controller }
  const byProblem = new Map(); // `${workspaceId}:${problemId}` → window
  const counts = new Map(); // `${workspaceId}:${problemId}` → questions asked in this run
  const tutorOf = event => { const tutor = tutors.get(event.sender.id); if (!tutor) throw new Error('AI 도우미 창에서만 사용할 수 있습니다.'); return tutor; };
  const approved = problemId => {
    const item = learning?.aiProblem(problemId);
    if (!item) throw new Error('수업 파일을 먼저 열어 주세요.');
    return item;
  };
  ipcMain.handle('ai:tutor-open', (event, p) => {
    fromMain(event);
    const item = approved(String(p?.problemId || ''));
    const key = `${item.workspaceId}:${item.problem.id}`, existing = byProblem.get(key);
    if (existing && !existing.isDestroyed()) { if (existing.isMinimized()) existing.restore(); existing.focus(); return true; }
    const parent = getMainWindow();
    const win = new BrowserWindow({ width: 460, height: 680, minWidth: 360, minHeight: 420, backgroundColor: '#1e1e1e', autoHideMenuBar: true,
      title: `AI 학습 도우미 · ${item.problem.title}`, icon: appIcon, parent: parent || undefined,
      webPreferences: { preload: path.join(__dirname, 'ai-tutor-preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, devTools: !require('electron').app.isPackaged } });
    win.removeMenu();
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const id = win.webContents.id;
    tutors.set(id, { problemId: item.problem.id, workspaceId: item.workspaceId, window: win, history: [], busy: false, controller: null });
    byProblem.set(key, win);
    win.on('closed', () => { tutors.get(id)?.controller?.abort(); tutors.delete(id); if (byProblem.get(key) === win) byProblem.delete(key); });
    win.loadFile(path.join(__dirname, 'ai-tutor.html')).catch(() => { if (!win.isDestroyed()) win.close(); });
    return true;
  });
  ipcMain.handle('ai:tutor-info', event => {
    const tutor = tutorOf(event), item = approved(tutor.problemId);
    if (item.workspaceId !== tutor.workspaceId) throw new Error('열린 수업 파일이 바뀌었습니다. 이 창을 닫고 다시 여세요.');
    const status = service.status();
    return { title: item.problem.title, lesson: item.lessonTitle, history: tutor.history.map(({ role, content }) => ({ role, content: role === 'user' ? content.split('\n\n[ClassTime 안내]')[0] : content })),
      status, remaining: guard.LIMITS.perProblem - (counts.get(`${tutor.workspaceId}:${tutor.problemId}`) || 0) };
  });
  ipcMain.handle('ai:tutor-ask', async (event, p) => {
    const tutor = tutorOf(event);
    if (tutor.busy) throw new Error('앞의 질문에 답하는 중입니다.');
    const item = approved(tutor.problemId); // re-checked every time: the teacher's approval comes from the open file
    if (item.workspaceId !== tutor.workspaceId) throw new Error('열린 수업 파일이 바뀌었습니다. 이 창을 닫고 다시 여세요.');
    const key = `${tutor.workspaceId}:${tutor.problemId}`, used = counts.get(key) || 0;
    if (used >= guard.LIMITS.perProblem) throw new Error(`이 문제에서는 AI에게 ${guard.LIMITS.perProblem}번까지 물어볼 수 있습니다. 이제 스스로 도전해 보세요!`);
    const question = String(p?.question ?? '');
    tutor.busy = true; tutor.controller = new AbortController();
    try {
      const answer = await tutorAsk(service, { item, history: tutor.history, question, override: { model: p?.model || undefined, effort: p?.effort || undefined, provider: p?.provider || undefined }, signal: tutor.controller.signal });
      if (!answer.blocked) {
        counts.set(key, used + 1);
        tutor.history.push({ role: 'user', content: question.trim() }, { role: 'assistant', content: answer.reply });
        tutor.history.splice(0, Math.max(0, tutor.history.length - guard.LIMITS.turns * 2));
      }
      // The question and the reply go into the problem's learning timeline, which the student and teacher can review.
      learning?.recordAi(tutor.problemId, { title: answer.blocked ? 'AI 질문 (보내지 않음)' : 'AI 질문', text: `질문:\n${question.trim().slice(0, 2000)}\n\nAI 도우미:\n${answer.reply}` });
      return { ...answer, remaining: guard.LIMITS.perProblem - (counts.get(key) || 0) };
    } catch (error) { log(`AI 학습 도우미 오류: ${error.message}`); throw error; }
    finally { tutor.busy = false; tutor.controller = null; }
  });
  // The student's own service / model / effort choice in the pop-up (only these keys), remembered for next time.
  ipcMain.handle('ai:tutor-remember', (event, p) => {
    tutorOf(event);
    const change = {};
    if (p?.provider !== undefined) change.provider = p.provider;
    if (p?.effort !== undefined) change.effort = p.effort;
    if (p?.models && typeof p.models === 'object') change.models = Object.fromEntries(Object.entries(p.models).filter(([id]) => providers.isProvider(id)));
    return service.setPreferences(change);
  });
  ipcMain.handle('ai:tutor-cancel', event => { tutorOf(event).controller?.abort(); return true; });
  ipcMain.handle('ai:tutor-reset', event => { const tutor = tutorOf(event); if (tutor.busy) throw new Error('답변을 기다리는 중입니다.'); tutor.history = []; return true; });
  return { ...service, closeTutors() { for (const { window } of tutors.values()) if (!window.isDestroyed()) window.close(); } };
}

module.exports = { registerAiHandlers, createAiService, author, tutorAsk, DEFAULT_PREFERENCES };

'use strict';
// Optional AI features (docs/AI_ASSIST.md). App-stored accounts belong to the teacher, each student's
// .classtime profile, or the student app on this PC before a file is opened; Claude Code/Codex CLI authentication is shared by the operating-system user:
//   - ChatGPT plan: OpenAI's official Sign in with ChatGPT (core/ai/chatgpt-auth.cjs), in the system browser.
//   - Google AI Studio: a Gemini API key; Claude Code and Codex use their locally installed CLIs.
// Credentials stay in the main process, encrypted with the operating system's protected storage (Electron safeStorage:
// DPAPI on Windows, Keychain on macOS) in userData/ai-settings.json — never in pages, logs, lesson or result files.
//   Teacher: ai:agent-* — the floating 클리오 AI reads and changes the open workspace (core/ai/agent.cjs), asking
//            the teacher before changes as the permission level (묻기 / 자동 / 항상) says.
//            ai:author — single proposals for the problem being edited (core/ai/authoring.cjs).
//   Student: ai:tutor-* opens the in-app tutor panel for a teacher-approved problem (problem.aiHelp); every
//            question goes through core/ai/tutor-guard.cjs.
const fsSync = require('node:fs'), path = require('node:path');
const { randomUUID } = require('node:crypto');
const { writeAtomic } = require('../core/atomic-file.cjs');
const providers = require('../core/ai/providers.cjs');
const cli = require('../core/ai/cli.cjs');
const chatgpt = require('../core/ai/chatgpt-auth.cjs');
const openrouter = require('../core/ai/openrouter-auth.cjs');
const cloudflare = require('../core/ai/cloudflare.cjs');
const guard = require('../core/ai/tutor-guard.cjs');
const { tutorAsk } = require('../core/ai/tutor.cjs');
const { runModel } = require('../core/ai/request.cjs');
const { createCliConsent } = require('../core/ai/cli-consent.cjs');
const { protectRequest } = require('../core/ai/request-privacy.cjs');
const { probeModel, diagnosticTimeoutMs, validConnectionResult } = require('../core/ai/model-probe.cjs');
const { normalizeCostPolicy, createCostLedger } = require('../core/ai/cost-policy.cjs');
const { authoringRequest, normalizeProposal } = require('../core/ai/authoring.cjs');
const agent = require('../core/ai/agent.cjs');
const chats = require('../core/ai/chats.cjs');
const contextUsage = require('../core/ai/context.cjs');

const DEFAULT_PREFERENCES = Object.freeze({ provider: 'chatgpt', effort: 'high',
  models: Object.freeze(providers.defaultModels()) });
const mask = key => `${key.slice(0, Math.min(7, key.length - 4))}…${key.slice(-4)}`;
// 'student' is this PC's student app before a .classtime file is opened, so AI can be set up at any time.
const OWNER = /^(teacher|student|student:[0-9a-f-]{36})$/;
const DEVICE_STUDENT = 'student';
const NOT_CONNECTED = 'ChatGPT에 연결하지 않았습니다. 앱 설정 > 클리오 AI에서 [Continue with ChatGPT]로 연결하세요.';

/**
 * owner(): whose accounts are in use — 'teacher', `student:<profile id>` of the open .classtime, or 'student' (this
 * PC's student app) when no file is open. A student's accounts belong to that password-protected profile, so on a shared
 * PC another student does not use them; a profile that has no AI settings yet starts from a copy of the PC's settings.
 */
function createAiService({ userData, safeStorage, role, owner = () => (role === 'teacher' ? 'teacher' : null),
  complete = providers.complete, listModels = providers.listModels, plan = chatgpt, router = openrouter,
  cliTools = cli, localAi = null, confirmCli = async () => false, cliAccessPolicy = process.env.CLASSTIME_DISABLE_AI_CLI === '1' ? 'blocked' : 'compatible',
  openBrowser = async () => { throw new Error('브라우저를 열 수 없습니다.'); } }) {
  const authorizeCli = createCliConsent(confirmCli);
  const filename = path.join(userData, 'ai-settings.json');
  const stored = { hostId: chatgpt.newHostId(), owners: {} };
  const sessionSecrets = new Map(); // `${owner}:${provider}` → secret, only when the protected store is unavailable
  // A student role does not establish age. All providers are listed in both apps.
  const allowedProvider = providers.isProvider;
  // No verified network-enabled OS sandbox exists for these authenticated CLIs.
  // A host requiring isolation must fail closed rather than falling back to ordinary execution.
  const hostCliBlocked = cliAccessPolicy !== 'compatible';
  const cliBlocked = key => hostCliBlocked || stored.owners[key]?.preferences?.disableCli === true;
  const assertCliAccess = key => {
    if (cliBlocked(key)) throw Object.assign(new Error('외부 CLI 실행이 제한되었습니다. 클리오 AI 설정에서 다른 연결을 선택하세요.'), { code: 'AI_CLI_BLOCKED' });
  };
  const adultOnly = id => ['gemini', 'openrouter'].includes(id);
  const eligible = (key, id) => !adultOnly(id) || key === 'teacher' || stored.owners[key]?.accounts?.[id]?.adultConfirmed === true;
  function confirmEligibility(key, id, adultConfirmed) {
    if (adultOnly(id) && key !== 'teacher' && adultConfirmed !== true) throw new Error('만 18세 이상이며 서비스 이용약관에 맞는 환경에서 사용하는 경우에만 연결할 수 있습니다.');
  }
  try {
    const saved = JSON.parse(fsSync.readFileSync(filename, 'utf8'));
    if (chatgpt.validHostId(saved.hostId)) stored.hostId = saved.hostId;
    for (const [key, value] of Object.entries(saved.owners || {})) {
      if (OWNER.test(key) && value && typeof value === 'object') stored.owners[key] = {
        preferences: normalizePreferences(value.preferences),
        accounts: Object.fromEntries(Object.entries(value.accounts || {}).filter(([id]) => providers.isProvider(id)))
      };
    }
  } catch { /* first run or unreadable: defaults */ }
  const canProtect = () => { try { return safeStorage?.isEncryptionAvailable() === true; } catch { return false; } };
  let saving = Promise.resolve();
  const save = () => (saving = saving.catch(() => {}).then(() => writeAtomic(filename, JSON.stringify(stored))));
  const locks = new Map();
  const costLedgers = new Map();
  const settingsContexts = new Map();
  const settingsContext = key => {
    if (!settingsContexts.has(key)) settingsContexts.set(key, randomUUID());
    return settingsContexts.get(key);
  };
  const costLedger = key => {
    if (!costLedgers.has(key)) costLedgers.set(key, createCostLedger());
    return costLedgers.get(key);
  };

  function currentOwner({ required = true } = {}) {
    const key = owner();
    if (!key || !OWNER.test(key)) { if (required) throw new Error('AI 설정을 사용할 수 없습니다. 앱을 다시 시작하세요.'); return null; }
    inheritDeviceSettings(key);
    return key;
  }
  // A student profile with no AI settings of its own starts from what was set up before a file was opened.
  function inheritDeviceSettings(key) {
    if (!key.startsWith('student:') || stored.owners[key] || !stored.owners[DEVICE_STUDENT]) return;
    stored.owners[key] = structuredClone(stored.owners[DEVICE_STUDENT]);
    for (const [entry, secret] of sessionSecrets) {
      if (entry.startsWith(`${DEVICE_STUDENT}:`)) sessionSecrets.set(`${key}:${entry.slice(DEVICE_STUDENT.length + 1)}`, secret);
    }
    save().catch(() => {});
  }
  const record = key => (stored.owners[key] ||= { preferences: structuredClone(DEFAULT_PREFERENCES), accounts: {} });
  function normalizePreferences(value = {}) {
    const result = structuredClone(DEFAULT_PREFERENCES);
    if (allowedProvider(value?.provider)) result.provider = value.provider;
    if (providers.EFFORT_IDS.includes(value?.effort)) result.effort = value.effort;
    for (const id of Object.keys(providers.PROVIDERS)) {
      try { if (value?.models?.[id]) result.models[id] = providers.checkModel(value.models[id], id); } catch { /* keep default */ }
    }
    if (value?.disableCli === true) result.disableCli = true;
    if (value?.costPolicy != null) {
      try { result.costPolicy = normalizeCostPolicy(value.costPolicy); }
      catch { result.costPolicy = { invalid: true }; }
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
    const local = localAi?.state?.() || null;
    return {
      role, owner: key ? (key === 'teacher' ? 'teacher' : 'student') : null, protectedStore: canProtect(),
      preferences: structuredClone(mine.preferences), settingsContext: key ? settingsContext(key) : null, costUsage: key ? costLedger(key).summary() : null, efforts: providers.EFFORTS, usageUrl: chatgpt.AUTH.usage,
      categories: providers.CATEGORIES, freeLabels: providers.FREE_LABELS, local,
      cliAccess: { hostBlocked: hostCliBlocked, blocked: cliBlocked(key), osIsolationVerified: false },
      providers: Object.entries(providers.PROVIDERS).filter(([id]) => allowedProvider(id)).map(([id, info]) => {
        const account = mine.accounts[id], loggedIn = info.kind === 'cli' ? !cliBlocked(key) && cliTools.isInstalled(id)
          : info.kind === 'local' ? !!(local?.models?.length && !local.error && (local.source === 'external' || local.running))
            : !!(key && eligible(key, id) && readSecret(key, id) && (id !== 'cloudflare' || cloudflare.validAccountId(account?.accountId)));
        return { id, label: info.label, kind: info.kind, category: info.category || 'key', free: info.free || 'paid',
          freeLabel: providers.FREE_LABELS[info.free] || '', toolCalling: info.toolCalling === true,
          keyHint: info.keyHint || '', consoleUrl: info.consoleUrl || '', adultOnly: adultOnly(id),
          models: id === 'chatgpt' ? (account?.models || []) : id === 'ollama' ? localModelChoices(local) :
             id === 'gemini' ? providers.sortGeminiModels(loggedIn && Array.isArray(account?.modelIds) ? account.modelIds : info.models.map(([model]) => model)).map(model => [model, providers.geminiLabel(model)]) :
             loggedIn && Array.isArray(account?.modelIds) && account.modelIds.length ? account.modelIds.map(model => [model, info.models.find(([id]) => id === model)?.[1] || model]) : info.models,
          loggedIn, account: loggedIn && info.kind !== 'local' ? { hint: account?.hint || '', email: account?.email || '', name: account?.name || '', at: account?.at || null,
            thisRunOnly: !!account?.thisRunOnly, planUsage: account?.planUsage === true, welcomed: account?.welcomed === true } : null };
      })
    };
  }
  function localModelChoices(local) {
    const installed = new Set((local?.models || []).map(item => item.id));
    const choices = providers.PROVIDERS.ollama.models.map(([id, label]) => [id, installed.has(id) ? label : `${label} · 다운로드 필요`]);
    for (const model of local?.models || []) if (!choices.some(([id]) => id === model.id)) choices.push([model.id, model.id]);
    return choices;
  }
  async function login({ provider, apiKey: key, accountId, adultConfirmed } = {}) {
    const who = currentOwner();
    if (!allowedProvider(provider) || providers.PROVIDERS[provider].kind !== 'key') throw new Error('지원하지 않는 AI 서비스입니다.');
    confirmEligibility(who, provider, adultConfirmed);
    const value = typeof key === 'string' ? key.trim() : '';
    if (value.length < 20 || value.length > 400 || /\s/.test(value)) throw new Error('API 키를 정확히 붙여 넣으세요.');
    const cfAccount = provider === 'cloudflare' ? String(accountId || '').trim().toLowerCase() : undefined;
    if (provider === 'cloudflare' && !cloudflare.validAccountId(cfAccount)) throw new Error('Cloudflare Account ID는 32자리 16진수입니다.');
    const models = await listModels({ provider, apiKey: value, ...(cfAccount ? { accountId: cfAccount } : {}) }); // verifies authentication
    const preferences = record(who).preferences;
    if (models.length && !models.includes(preferences.models[provider])) {
      const recommended = providers.PROVIDERS[provider].defaultModel;
      const fallback = models.includes(recommended) ? recommended : provider === 'gemini' ? models.find(providers.geminiFree) : models[0];
      if (fallback) preferences.models[provider] = fallback;
    }
    writeSecret(who, provider, value, { hint: mask(value), at: new Date().toISOString(), modelIds: models, ...(adultOnly(provider) ? { adultConfirmed: adultConfirmed === true } : {}), ...(cfAccount ? { accountId: cfAccount } : {}) });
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
  async function openrouterLogin({ adultConfirmed } = {}) {
    const who = currentOwner();
    confirmEligibility(who, 'openrouter', adultConfirmed);
    if (pendingRouter) throw new Error('OpenRouter 로그인 창이 이미 열려 있습니다.');
    const controller = new AbortController();
    pendingRouter = controller;
    try {
      const key = await router.signIn({ openBrowser, signal: controller.signal });
      controller.signal.throwIfAborted();
      writeSecret(who, 'openrouter', key, { hint: mask(key), at: new Date().toISOString(), adultConfirmed: adultConfirmed === true });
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
    if (providers.PROVIDERS[provider].kind === 'local') throw new Error('로컬 AI는 계정 연결이 아니라 앱 설정에서 관리합니다.');
    if (provider === 'chatgpt') await plan.revoke(planRecord(who));
    sessionSecrets.delete(`${who}:${provider}`); delete record(who).accounts[provider]; await save();
    return status();
  }
  async function models({ provider } = {}) {
    const who = currentOwner();
    if (!allowedProvider(provider)) throw new Error('지원하지 않는 AI 서비스입니다.');
    if (providers.PROVIDERS[provider].kind === 'cli') return providers.PROVIDERS[provider].models.map(([id]) => id);
    if (provider === 'ollama') {
      if (localAi) await localAi.refresh();
      const state = localAi?.state?.();
      const ids = (state?.models || []).map(item => item.id);
      return ids.length ? ids : providers.PROVIDERS.ollama.models.map(([id]) => id);
    }
    if (provider === 'chatgpt') {
      const token = await planToken(who);
      const list = await plan.listPlanModels(token.accessToken);
      record(who).accounts.chatgpt.models = list; await save();
      return list.map(([slug]) => slug);
    }
    const key = eligible(who, provider) ? readSecret(who, provider) : null; if (!key) throw new Error(`${providers.PROVIDERS[provider].label}에 먼저 로그인하세요.`);
    const account = record(who).accounts[provider];
    const list = await listModels({ provider, apiKey: key, ...(provider === 'cloudflare' ? { accountId: account?.accountId } : {}) });
    if (account) {
      account.modelIds = list;
      const prefs = record(who).preferences;
      if (list.length && !list.includes(prefs.models[provider])) {
        const recommended = providers.PROVIDERS[provider].defaultModel;
        const fallback = list.includes(recommended) ? recommended : provider === 'gemini' ? list.find(providers.geminiFree) : list[0];
        if (fallback) prefs.models[provider] = fallback;
      }
      await save();
    }
    return list;
  }
  async function setPreferences(value) {
    const who = currentOwner();
    if (value?.provider !== undefined && !allowedProvider(value.provider)) throw new Error('지원하지 않는 AI 서비스입니다.');
    if (value?.effort !== undefined) providers.checkEffort(value.effort);
    for (const [id, model] of Object.entries(value?.models || {})) {
      if (providers.isProvider(id)) providers.checkModel(model, id);
    }
    if (value?.settingsContext !== undefined && value.settingsContext !== settingsContext(who)) throw new Error('사용자가 변경되었습니다. 설정을 다시 열어 주세요.');
    if (value?.disableCli !== undefined && typeof value.disableCli !== 'boolean') throw new Error('CLI 실행 제한 설정이 올바르지 않습니다.');
    if (value?.costPolicy !== undefined) normalizeCostPolicy(value.costPolicy);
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
    if (providers.PROVIDERS[provider].kind === 'cli') {
      assertCliAccess(who);
      if (!cliTools.isInstalled(provider)) throw new Error(`${label}가 설치되어 있지 않습니다. 설치 후 터미널에서 로그인하고 ClassTime을 다시 여세요.`);
      if (!model) throw new Error(`${label}에서 쓸 모델을 앱 설정 > 클리오 AI에서 고르세요.`);
      return { provider, model, effort, owner: who };
    }
    if (providers.PROVIDERS[provider].kind === 'local') {
      if (!model) throw new Error('로컬 AI에서 쓸 모델을 앱 설정 > 클리오 AI에서 고르세요.');
      return { provider, model, effort, owner: who };
    }
    if (!eligible(who, provider) || !readSecret(who, provider)) throw new Error(provider === 'chatgpt' ? NOT_CONNECTED : `${label}에 로그인하지 않았습니다. 앱 설정 > 클리오 AI에서 로그인하세요.`);
    if (!model) throw new Error(`${label}에서 쓸 모델을 앱 설정 > 클리오 AI에서 고르세요.`);
    return { provider, model, effort, owner: who };
  }
  async function run(target, request) {
    const assertOwner = () => {
      if (!target || currentOwner({ required: false }) !== target.owner ||
          (role === 'teacher' ? target.owner !== 'teacher' : !(target.owner === DEVICE_STUDENT || target.owner?.startsWith('student:')))) {
        throw new Error('AI 요청을 시작한 사용자와 현재 사용자가 다릅니다. 다시 요청하세요.');
      }
      request.signal?.throwIfAborted();
    };
    assertOwner();
    if (!allowedProvider(target.provider)) throw new Error('지원하지 않는 AI 서비스입니다.');
    providers.checkModel(target.model, target.provider);
    // Only the resolved host target determines the credential and endpoint.
    // A request cannot override provider/model/account/endpoint/client objects.
    const { system, messages, schema, tools, toolChoice, maxTokens, signal, onText, onStreamStart } = protectRequest(request);
    const guarded = {
      system, messages, schema, tools, toolChoice, maxTokens, signal,
      onText: typeof onText === 'function' ? text => { if (currentOwner({ required: false }) === target.owner && !signal?.aborted) onText(text); } : undefined,
      onStreamStart: typeof onStreamStart === 'function' ? () => { if (currentOwner({ required: false }) === target.owner && !signal?.aborted) onStreamStart(); } : undefined
    };
    const model = target.model, effort = target.effort, provider = target.provider;
    if (providers.PROVIDERS[provider].kind === 'cli') {
      assertCliAccess(target.owner);
      await authorizeCli({owner:target.owner,provider,label:providers.PROVIDERS[provider].label,
        stillCurrent:()=>currentOwner({required:false})===target.owner,signal});
      assertOwner();assertCliAccess(target.owner);
    }
    const policy = record(target.owner).preferences.costPolicy;
    // Reserve before sending any model request; keep the reservation on uncertain failures.
    const settleCost = costLedger(target.owner).reserve(policy, target, guarded);
    let result;
    if (provider === 'chatgpt') {
      const token = await planToken(target.owner);
      assertOwner();
      if (!token.planUsage) throw new Error('ChatGPT 요금제 사용 권한이 없습니다. 다시 연결하세요.');
      result = await plan.completeWithPlan({ ...guarded, accessToken: token.accessToken, model, effort });
    } else if (providers.PROVIDERS[provider].kind === 'cli') {
      result = await complete({ ...guarded, provider, model, effort });
    } else if (providers.PROVIDERS[provider].kind === 'local') {
      if (localAi && localAi.state?.().source !== 'external') await localAi.start();
      assertOwner();
      result = await complete({ ...guarded, provider: 'ollama', model, effort, ...(localAi ? { baseURL: localAi.baseURL() } : {}) });
    } else {
      const apiKey = eligible(target.owner, provider) ? readSecret(target.owner, provider) : null;
      if (!apiKey) throw new Error(`${providers.PROVIDERS[provider].label}에 로그인하지 않았습니다.`);
      result = await complete({ ...guarded, provider, model, effort, apiKey,
        ...(provider === 'cloudflare' ? { accountId: record(target.owner).accounts.cloudflare?.accountId } : {}) });
    }
    settleCost(result);
    assertOwner();
    return result;
  }
  // A model catalog lookup is not proof that inference works. This explicit diagnostic sends no workspace or student data.
  const connectionTests = new Set();
  async function testConnection({ provider, model, diagnostic, confirmAdditionalRequests, settingsContext: expectedContext } = {}) {
    const extended = diagnostic === 'native-round-trip';
    if (diagnostic !== undefined && !extended) throw new Error('지원하지 않는 AI 진단 방식입니다.');
    if (extended && confirmAdditionalRequests !== true) throw new Error('추가 모델 요청에 대한 확인이 필요합니다.');
    if (!allowedProvider(provider) || !['key', 'oauth-key', 'local'].includes(providers.PROVIDERS[provider].kind)) throw new Error('이 서비스는 API 연결 테스트 대상이 아닙니다.');
    const target = resolve({ provider, model, effort: 'low' });
    if (expectedContext !== undefined && expectedContext !== settingsContext(target.owner)) throw new Error('사용자가 변경되었습니다. 설정을 다시 열어 주세요.');
    const key = `${target.owner}:${provider}`;
    if (connectionTests.has(key)) throw new Error('이미 연결 테스트를 진행 중입니다.');
    connectionTests.add(key);
    const controller = new AbortController();
    const timeoutMs = diagnosticTimeoutMs(provider, extended);
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const start = Date.now();
    try {
      if (extended) {
        const report = await probeModel({ run }, target, { roundTrip: true, signal: controller.signal });
        if (currentOwner({ required: false }) !== target.owner) throw new Error('AI 요청을 시작한 사용자와 현재 사용자가 다릅니다. 다시 요청하세요.');
        return { model: target.model, elapsedMs: Date.now() - start, diagnostic: report };
      }
      const result = await runModel({ run }, target, { system: 'Return exactly the JSON object {"ok":true}.', messages: [{ role: 'user', content: 'Connection check only.' }], schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false }, maxTokens: 1024, signal: controller.signal });
      if (!validConnectionResult(result)) throw new Error('응답은 도착했지만 구조화된 연결 테스트 결과가 올바르지 않습니다. 다른 모델을 선택하세요.');
      return { model: target.model, elapsedMs: Date.now() - start };
    } catch (error) {
      if (controller.signal.aborted) throw new Error(`${providers.PROVIDERS[provider].label} · ${target.model} [TEST_TIMEOUT]\n${timeoutMs / 1000}초 안에 연결 테스트 응답을 받지 못했습니다.`);
      throw error;
    } finally { clearTimeout(timer); connectionTests.delete(key); }
  }
  return { status, login, chatgptLogin, chatgptCancel, openrouterLogin, openrouterCancel, markWelcomed, logout, models, setPreferences, resolve, run, testConnection };
}

/** Teacher: proposals while writing a problem. */
async function author(service, payload, { signal } = {}) {
  const problem = payload?.problem;
  if (!problem || typeof problem !== 'object' || typeof problem.title !== 'string') throw new Error('문제를 먼저 선택하세요.');
  const request = authoringRequest({ task: payload.task, problem, language: payload.language, instruction: payload.instruction || '' });
  const target = service.resolve(payload);
  const result = await runModel(service, target, { ...request, maxTokens: 32000, signal });
  if (result.refused) throw new Error('AI가 이 요청을 처리하지 않았습니다. 요청 내용을 바꿔 다시 시도하세요.');
  return { task: payload.task, proposal: normalizeProposal(payload.task, result.json), model: result.model || target.model, provider: target.provider };
}

function registerAiHandlers(ipcMain, { userData, role, safeStorage, shell, getMainWindow, learning = null, log = () => {}, localAi = null, appIcon = null, dialog = null }) {
  // Only the app's official sign-in and usage destinations may open.
  const openBrowser = url => {
    const target = new URL(url);
    if (target.protocol !== 'https:' || !(['auth.openai.com', 'chatgpt.com'].includes(target.hostname) ||
      (target.origin === 'https://openrouter.ai' && target.pathname === '/auth'))) throw new Error('열 수 없는 주소입니다.');
    return shell.openExternal(target.href);
  };
  const service = createAiService({ userData, safeStorage, role, openBrowser, localAi,
    confirmCli: async ({ label }) => {
      const win = getMainWindow();
      if (!dialog || !win || win.isDestroyed?.()) return false;
      const result = await dialog.showMessageBox(win, { type: 'warning', title: '로컬 AI CLI 실행 권한',
        message: label + '를 이 PC의 사용자 권한으로 실행할까요?',
        detail: 'Windows에서는 CLI와 자식 프로세스의 수명을 제한하지만 학생 코드 격리와 달리 PC 계정의 파일·로그인 정보 및 네트워크에 접근할 수 있습니다. 신뢰하는 PC와 설치된 CLI에서만 허용하세요. 이 승인은 현재 앱 실행 중 이 학습 계정과 서비스에만 적용됩니다.',
        buttons: ['취소', '이번 앱 실행 중 허용'], defaultId: 0, cancelId: 0, noLink: true });
      return result.response === 1 && !win.isDestroyed?.();
    },
    owner: () => role === 'teacher' ? 'teacher' : (learning?.aiOwner() ? `student:${learning.aiOwner()}` : 'student') });
  const fromMain = event => { const main = getMainWindow(); if (!main || event.sender !== main.webContents) throw new Error('기본 ClassTime 창에서 사용하세요.'); };
  ipcMain.handle('ai:status', () => service.status());
  ipcMain.handle('ai:chatgpt-login', event => { fromMain(event); return service.chatgptLogin(); });
  ipcMain.handle('ai:chatgpt-cancel', event => { fromMain(event); return service.chatgptCancel(); });
  ipcMain.handle('ai:openrouter-login', (event, payload) => { fromMain(event); return service.openrouterLogin(payload); });
  ipcMain.handle('ai:openrouter-cancel', event => { fromMain(event); return service.openrouterCancel(); });
  ipcMain.handle('ai:welcomed', event => { fromMain(event); return service.markWelcomed(); });
  ipcMain.handle('ai:open-usage', () => openBrowser(chatgpt.AUTH.usage));
  ipcMain.handle('ai:open-console', (event, payload) => {
    fromMain(event);
    const id = payload?.provider;
    if (!providers.isProvider(id) || !providers.PROVIDERS[id].consoleUrl) throw new Error('키 발급 페이지가 없는 서비스입니다.');
    return shell.openExternal(providers.PROVIDERS[id].consoleUrl);
  });
  ipcMain.handle('ai:login', (event, p) => { fromMain(event); return service.login(p); });
  ipcMain.handle('ai:logout', (event, p) => { fromMain(event); return service.logout(p); });
  ipcMain.handle('ai:models', (_event, p) => service.models(p));
  ipcMain.handle('ai:test-connection', (event, p) => { fromMain(event); return service.testConnection(p); });
  ipcMain.handle('ai:preferences', (event, p) => { fromMain(event); return service.setPreferences(p); });

  // ---- 내장 로컬 AI (Ollama) ------------------------------------------------------------------------------
  // The runtime, model store and port belong to ClassTime, so a separately installed Ollama is untouched.
  const requireLocal = () => {
    if (!localAi) throw new Error('이 실행에서는 내장 로컬 AI를 관리할 수 없습니다.');
    return localAi;
  };
  ipcMain.handle('ai:local-status', () => localAi ? localAi.refresh() : null);
  ipcMain.handle('ai:local-install', event => { fromMain(event); return requireLocal().install(); });
  ipcMain.handle('ai:local-cancel-install', event => { fromMain(event); return requireLocal().cancelInstall(); });
  ipcMain.handle('ai:local-start', async event => { fromMain(event); try { return await requireLocal().start(); } catch (error) { log(`로컬 AI 시작 실패: ${error.message}`); throw error; } });
  ipcMain.handle('ai:local-stop', event => { fromMain(event); return requireLocal().stop(); });
  ipcMain.handle('ai:local-pull', (event, p) => {
    fromMain(event);
    if (requireLocal().state().source === 'external') throw new Error('공유 서버의 모델은 서버에서 관리하세요.');
    if (typeof p?.model !== 'string' || !p.model.trim()) throw new Error('내려받을 모델을 고르세요.');
    return requireLocal().pull(p.model.trim());
  });
  ipcMain.handle('ai:local-cancel-pull', event => { fromMain(event); return requireLocal().cancelPull(); });
  ipcMain.handle('ai:local-remove', (event, p) => {
    fromMain(event);
    if (requireLocal().state().source === 'external') throw new Error('공유 서버의 모델은 서버에서 관리하세요.');
    if (typeof p?.model !== 'string' || !p.model.trim()) throw new Error('삭제할 모델을 고르세요.');
    return requireLocal().remove(p.model.trim());
  });
  ipcMain.handle('ai:local-recommend', () => localAi ? localAi.recommend() : null);
  ipcMain.handle('ai:local-server', async (event, p) => {
    fromMain(event);
    const manager = requireLocal();
    if (p?.url !== undefined) await manager.setExternal(String(p.url || ''));
    if (p?.autoStart !== undefined) await manager.setAutoStart(p.autoStart === true);
    if (p?.url !== undefined && String(p.url || '').trim()) await manager.refresh();
    return manager.state();
  });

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

    // ---- 클리오 AI: the agent over the open workspace -----------------------------------------------------
    // The page sends its current workspace with each message; every applied change comes back as an
    // 'ai:agent-event' { type: 'workspace' } that the page takes over and saves like the teacher's own edits.
    let session = null, history = [], sessionId = null, sessionWorkspaceId = null;
    const chatFile = path.join(userData, 'ai-chats.json');
    let chatDoc = chats.load(null);
    try { chatDoc = chats.load(JSON.parse(fsSync.readFileSync(chatFile, 'utf8'))); } catch { /* no chats yet, or a damaged file starts empty */ }
    const chatOwner = 'teacher';
    let chatWrites = Promise.resolve();
    const persistChats = () => {
      const snapshot = JSON.stringify(chatDoc);
      chatWrites = chatWrites.then(() => writeAtomic(chatFile, snapshot)).catch(error => log(`AI 대화 저장 실패: ${error.message}`));
      return chatWrites;
    };
    const usageOf = () => contextUsage.usage(history);
    let pending = null;
    const waitForRenderer = (kind, id) => new Promise(resolve => { pending = { kind, id, resolve }; });
    const settle = value => {
      const waiting = pending;
      pending = null;
      waiting?.resolve(value);
    };
    const accepts = (kind, id) => pending?.kind === kind && pending.id === id;
    const cancel = () => { session?.controller.abort(); settle(null); };
    ipcMain.handle('ai:agent-send', async (event, p) => {
      fromMain(event);
      if (session) throw new Error('클리오 AI가 앞의 요청을 처리하고 있습니다.');
      const mode = Object.hasOwn(agent.MODES, p?.mode) ? p.mode : 'ask';
      const target = service.resolve({ provider: p?.provider || undefined, model: p?.model || undefined, effort: p?.effort || undefined });
      const workspaceId = typeof p?.workspace?.id === 'string' ? p.workspace.id : null;
      if (sessionWorkspaceId !== workspaceId) {
        sessionId = null; history = []; sessionWorkspaceId = workspaceId;
      }
      session = { controller: new AbortController(), mode, steeringOpen: true, guidanceCount: 0 };
      const sender = event.sender;
      const signal = session.controller.signal;
      const entries = [], eventsById = new Map(), guidance = [];
      const turnId = randomUUID();
      let checkpoint, saved, appliedCount = 0, journalTimer;
      const stepCheckpoints = new Map();
      const saveTurn = async (reply, failed = false, outcome) => {
        if (typeof p?.message !== 'string' || !p.message.trim()) return;
        sessionId ||= randomUUID();
        try {
          chatDoc = chats.upsert(chatDoc, { owner: chatOwner, id: sessionId, workspaceId, turnId,
            user: p.message, assistant: reply, entries, failed, checkpoint, outcome });
          await persistChats();
        } catch (error) { log(`AI 대화 저장 실패: ${error.message}`); }
      };
      const saveProgress = () => {
        if (journalTimer) return;
        journalTimer = setTimeout(() => {
          journalTimer = null;
          saveTurn('작업이 중단됐습니다. 저장된 작업 내역을 확인해 주세요.', true, { applied: appliedCount, saved });
        }, 250);
      };
      const send = payload => {
        if (payload.type === 'thinking') {
          session.steeringOpen = payload.step < agent.LIMITS.steps;
          payload = { ...payload, steeringOpen: session.steeringOpen };
        }
        if (payload.type === 'step' && payload.status === 'done' && payload.kind !== 'read' && stepCheckpoints.has(payload.id)) {
          payload = { ...payload, ...stepCheckpoints.get(payload.id) };
        }
        if (payload.type === 'step' || payload.type === 'guidance' || payload.type === 'skill') {
          if (eventsById.has(payload.id)) Object.assign(eventsById.get(payload.id), payload);
          else {
            const entry = { ...payload };
            eventsById.set(payload.id, entry);
            entries.push(entry);
          }
          saveProgress();
        }
        if (!sender.isDestroyed()) sender.send('ai:agent-event', payload);
      };
      session.addGuidance = text => {
        const item = { id: randomUUID(), text };
        guidance.push(item);
        session.guidanceCount++;
        send({ type: 'guidance', ...item, status: 'queued' });
      };
      sender.once('destroyed', cancel);
      sender.once('render-process-gone', cancel);
      let compressed = false;
      try {
        const packed = contextUsage.compressHistory(history);
        if (packed.compressed) {
          history = packed.history;
          compressed = true;
          send({ type: 'context', compressed: true, ...contextUsage.usage(history) });
        }
        const sections = Array.isArray(p?.sections) ? p.sections.filter(id => typeof id === 'string') : undefined;
        let showLocalLoading = target.provider === 'ollama';
        const result = await agent.runAgent({
          workspace: p?.workspace, activeProblemId: typeof p?.activeProblemId === 'string' ? p.activeProblemId : null,
          history, message: p?.message, signal, emit: send, plan: p?.plan === true, modelTarget: target,
          onRequest: usage => send({ type: 'request-context', ...usage }),
          takeGuidance: () => guidance.splice(0),
          focus: { sections, mentions: Array.isArray(p?.mentions) ? p.mentions : [], restrictEdits: p?.restrictEdits !== false },
          getMode: () => session.mode,
          run: request => {
            if (!showLocalLoading) return runModel(service, target, { ...request, signal, onWait: text => send({ type: 'model-wait', text }) });
            showLocalLoading = false;
            send({ type: 'local-model-loading', loading: true });
            return runModel(service, target, { ...request, signal,
              onStreamStart: () => send({ type: 'local-model-loading', loading: false }) });
          },
          approve: step => waitForRenderer('approve', step.id),
          answer: async batch => {
            const entry = { type: 'qa', questions: batch.questions };
            entries.push(entry);
            saveProgress();
            const response = await waitForRenderer('answer', batch.id);
            if (response) { entry.answers = response.answers; saveProgress(); }
            return response;
          },
          review: proposal => {
            const decision = waitForRenderer('review', proposal.id);
            send({ type: 'review', ...proposal });
            return decision;
          },
          commitWorkspace: async change => {
            const acknowledgement = waitForRenderer('workspace', change.id);
            const timer = setTimeout(() => settle(null), 30000);
            try {
              send(change);
              const result = await acknowledgement;
              if (result?.applied !== true) return false;
              checkpoint ??= result.checkpoint;
              if (result.checkpoint) {
                const ids = Array.isArray(change.stepIds) ? change.stepIds : [change.id];
                for (const id of ids) stepCheckpoints.set(id, { checkpoint: result.checkpoint, checkpointWorkspaceId: workspaceId, checkpointBatch: ids.length > 1 });
              }
              saved = result.saved;
              appliedCount += change.count || 1;
              // Preserve the checkpoint and record the in-memory change, but stop further writes on a failed save.
              return result.saved === false ? { applied: true, saved: false } : true;
            }
            finally { clearTimeout(timer); }
          }
        });
        session.steeringOpen = false;
        history = agent.remember(history, p.message, result);
        const again = contextUsage.compressHistory(history);
        history = again.history;
        if (again.compressed) {
          compressed = true;
          send({ type: 'context', compressed: true, ...contextUsage.usage(history) });
        }
        clearTimeout(journalTimer);
        const outcome = { ...result.outcome, saved };
        await saveTurn(result.reply, false, outcome);
        const usage = usageOf();
        send({ type: 'context', compressed, ...usage });
        return { reply: result.reply, changes: result.changes, outcome, checkpoint, model: target.model, provider: target.provider, context: usage, compressed };
      } catch (error) {
        session.steeringOpen = false;
        clearTimeout(journalTimer);
        log(`클리오 AI 오류: ${error.message}`);
        if (entries.length) await saveTurn(error.message, true, { applied: appliedCount, saved });
        throw error;
      }
      finally {
        sender.removeListener('destroyed', cancel);
        sender.removeListener('render-process-gone', cancel);
        settle(null); session = null;
      }
    });
    ipcMain.handle('ai:agent-approve', (event, p) => {
      fromMain(event);
      if (!accepts('approve', p?.id)) return false;
      if (Object.hasOwn(agent.MODES, p.mode)) session.mode = p.mode;
      settle(p.allow === true);
      return true;
    });
    ipcMain.handle('ai:agent-answer', (event, p) => {
      fromMain(event);
      if (!accepts('answer', p?.id)) return false;
      const list = Array.isArray(p?.answers) ? p.answers.filter(item => item && typeof item.id === 'string').slice(0, 4).map(item => ({ id: item.id, text: String(item.text ?? '').slice(0, 4000) })) : [];
      settle({ answers: list });
      return true;
    });
    ipcMain.handle('ai:agent-applied', (event, p) => {
      fromMain(event);
      if (!accepts('workspace', p?.id)) return false;
      settle({ applied: p.applied === true, ...(typeof p.saved === 'boolean' ? { saved: p.saved } : {}),
        checkpoint: Number.isSafeInteger(p.checkpoint) && p.checkpoint > 0 ? p.checkpoint : undefined });
      return true;
    });
    ipcMain.handle('ai:agent-review', (event, p) => {
      fromMain(event);
      if (!accepts('review', p?.id)) return false;
      settle(Array.isArray(p.selected) ? p.selected.slice(0, 160).filter(id => typeof id === 'string') : []);
      return true;
    });
    ipcMain.handle('ai:agent-steer', (event, p) => {
      fromMain(event);
      if (!session?.steeringOpen || session.controller.signal.aborted || p?.workspaceId !== sessionWorkspaceId) {
        throw new Error('현재 작업에 지시를 추가할 수 없습니다. 입력한 내용을 다음 요청으로 보낼 수 있습니다.');
      }
      if (pending && pending.kind !== 'workspace') throw new Error('먼저 화면에 표시된 질문이나 검토 요청에 응답해 주세요.');
      const text = typeof p?.text === 'string' ? p.text.trim() : '';
      if (!text || text.length > agent.LIMITS.guidanceChars) throw new Error(`추가 지시는 ${agent.LIMITS.guidanceChars}자 이내로 입력해 주세요.`);
      if (session.guidanceCount >= agent.LIMITS.guidance) throw new Error('이 작업에는 지시를 더 추가할 수 없습니다. 다음 요청으로 예약해 주세요.');
      session.addGuidance(text);
      return true;
    });
    ipcMain.handle('ai:agent-mode', (event, p) => { fromMain(event); if (session && Object.hasOwn(agent.MODES, p?.mode)) session.mode = p.mode; return true; });
    ipcMain.handle('ai:agent-cancel', event => {
      fromMain(event);
      if (pending?.kind === 'workspace') session?.controller.abort();
      else cancel();
      return true;
    });
    ipcMain.handle('ai:agent-reset', event => {
      fromMain(event);
      if (session) throw new Error('AI가 작업 중입니다. 먼저 중지하세요.');
      history = []; sessionId = null; sessionWorkspaceId = null;
      return { context: usageOf() };
    });
    ipcMain.handle('ai:agent-sessions', (event, p) => { fromMain(event); chatDoc = chats.load(chatDoc); return chats.list(chatDoc, chatOwner, sessionId, p?.workspaceId); });
    ipcMain.handle('ai:agent-open', (event, p) => {
      fromMain(event);
      if (session) throw new Error('AI가 작업 중입니다. 먼저 중지하세요.');
      const found = chats.read(chatDoc, chatOwner, String(p?.id || ''));
      if (!found) throw new Error('대화를 찾을 수 없습니다.');
      if (p?.workspaceId !== undefined && found.workspaceId && found.workspaceId !== p.workspaceId) throw new Error('이 대화의 워크스페이스를 먼저 열어 주세요.');
      sessionId = found.workspaceId ? found.id : null;
      sessionWorkspaceId = found.workspaceId || null;
      history = sessionId ? contextUsage.compressHistory(chats.modelHistory(found.messages)).history : [];
      return { id: found.id, workspaceId: found.workspaceId, title: found.title, messages: found.messages, context: usageOf() };
    });
    ipcMain.handle('ai:agent-usage', event => { fromMain(event); return usageOf(); });
    return service;
  }

  // ---- student: the in-app tutor panel ------------------------------------------------------------------
  const tutors = new Map(); // webContents id → active tutor session
  const tutorSessions = new Map(); // `${webContentsId}:${owner}:${workspaceId}:${problemId}` → active tutor session
  const tutorChatFile = path.join(userData, 'ai-tutor-chats.json');
  let tutorChatDoc = chats.load(null);
  try { tutorChatDoc = chats.load(JSON.parse(fsSync.readFileSync(tutorChatFile, 'utf8'))); }
  catch { /* no saved chats yet, or a damaged file starts empty */ }
  let tutorChatWrites = Promise.resolve();
  const persistTutorChats = () => {
    const snapshot = JSON.stringify(tutorChatDoc);
    tutorChatWrites = tutorChatWrites.then(() => writeAtomic(tutorChatFile, snapshot))
      .catch(error => log(`AI 대화 저장 실패: ${error.message}`));
    return tutorChatWrites;
  };
  const tutorOwner = () => {
    const id = learning?.aiOwner();
    return id ? `student:${id}` : null;
  };
  const tutorScope = item => `tutor:${item.workspaceId}:${item.problem.id}`;
  const tutorOf = event => {
    const tutor = tutors.get(event.sender.id);
    if (!tutor) throw new Error('Clio 패널을 먼저 열어 주세요.');
    if (tutor.owner !== tutorOwner()) throw new Error('학생 프로필이 바뀌었습니다. Clio를 다시 여세요.');
    return tutor;
  };
  const approved = problemId => {
    const item = learning?.aiProblem(problemId);
    if (!item) throw new Error('수업 파일을 먼저 열어 주세요.');
    return item;
  };
  const tutorUsage = (tutor, item) => contextUsage.usage(tutor.history,
    guard.tutorSystemPrompt(guard.tutorContext(item), !['choice', 'blank', 'short', 'theory'].includes(item.problem.type) && !!item.files?.length, item.problem.aiTutorGuidance));
  ipcMain.handle('ai:tutor-open', (event, p) => {
    fromMain(event);
    const item = approved(String(p?.problemId || ''));
    const senderId = event.sender.id;
    const active = tutors.get(senderId);
    if (active && (active.workspaceId !== item.workspaceId || active.problemId !== item.problem.id)) active.controller?.abort();
    const owner = tutorOwner();
    if (!owner) throw new Error('수업 파일을 열고 내 학생 정보로 로그인한 뒤 AI 대화를 사용하세요.');
    const sessionKey = `${senderId}:${owner}:${item.workspaceId}:${item.problem.id}`;
    let tutor = tutorSessions.get(sessionKey);
    if (tutor?.busy) {
      tutor.controller?.abort();
      tutor = { ...tutor, history: [...tutor.history], busy: false, controller: null };
      tutorSessions.set(sessionKey, tutor);
    }
    if (!tutor) {
      tutor = { owner, scope: tutorScope(item), problemId: item.problem.id, workspaceId: item.workspaceId,
        history: [], messages: [], chatId: null, busy: false, controller: null };
      tutorSessions.set(sessionKey, tutor);
    }
    tutors.set(senderId, tutor);
    if (!tutorSessions.has(`${senderId}:cleanup`)) {
      tutorSessions.set(`${senderId}:cleanup`, true);
      event.sender.once('destroyed', () => {
        tutors.get(senderId)?.controller?.abort();
        tutors.delete(senderId);
        for (const [key, session] of tutorSessions) {
          if (key.startsWith(`${senderId}:`) && session && typeof session === 'object') session.controller?.abort();
          if (key.startsWith(`${senderId}:`)) tutorSessions.delete(key);
        }
      });
    }
    return true;
  });
  ipcMain.handle('ai:tutor-close', event => {
    fromMain(event);
    const tutor = tutors.get(event.sender.id);
    if (tutor?.busy) {
      tutor.controller?.abort();
      const sessionKey = `${event.sender.id}:${tutor.workspaceId}:${tutor.problemId}`;
      tutorSessions.set(sessionKey, { ...tutor, history: [...tutor.history], busy: false, controller: null });
    }
    tutors.delete(event.sender.id);
    return true;
  });
  ipcMain.handle('ai:tutor-info', event => {
    const tutor = tutorOf(event), item = approved(tutor.problemId);
    if (item.workspaceId !== tutor.workspaceId) throw new Error('열린 수업 파일이 바뀌었습니다. 이 창을 닫고 다시 여세요.');
    const status = service.status();
    return { title: item.problem.title, lesson: item.lessonTitle, problem: guard.studentProblemSummary(item.problem),
      codeFiles: item.files.map(file => file.path),
      history: tutor.messages,
      context: tutorUsage(tutor, item),
      status, sessions: chats.list(tutorChatDoc, tutor.owner, tutor.chatId, tutor.scope) };
  });
  ipcMain.handle('ai:tutor-sessions', (event) => {
    fromMain(event);
    const tutor = tutorOf(event);
    return chats.list(tutorChatDoc, tutor.owner, tutor.chatId, tutor.scope);
  });
  ipcMain.handle('ai:tutor-chat-open', (event, p) => {
    fromMain(event);
    const tutor = tutorOf(event), item = approved(tutor.problemId);
    if (item.workspaceId !== tutor.workspaceId || tutorScope(item) !== tutor.scope) {
      throw new Error('열린 수업 파일이 바뀌었습니다. 이 창을 닫고 다시 여세요.');
    }
    if (tutor.busy) throw new Error('답변을 기다리는 중입니다.');
    const found = chats.read(tutorChatDoc, tutor.owner, String(p?.id || ''));
    if (!found || found.workspaceId !== tutor.scope) throw new Error('이 문제의 대화를 찾을 수 없습니다.');
    tutor.chatId = found.id;
    tutor.previousFiles = undefined;
    tutor.messages = found.messages.map(({ role, content, failed, notice, entries }) => ({ role, content, ...(failed ? { failed: true } : {}), ...(notice ? { notice } : {}), ...(entries?.length ? { entries } : {}) }));
    tutor.history = contextUsage.compressHistory(chats.modelHistory(found.messages), { speaker: 'student' }).history;
    return { id: found.id, title: found.title, messages: tutor.messages, context: tutorUsage(tutor, item) };
  });
  ipcMain.handle('ai:tutor-ask', async (event, p) => {
    const tutor = tutorOf(event);
    if (tutor.busy) throw new Error('앞의 질문에 답하는 중입니다.');
    const item = approved(tutor.problemId); // re-checked every time: the teacher's approval comes from the open file
    if (item.workspaceId !== tutor.workspaceId) throw new Error('열린 수업 파일이 바뀌었습니다. 이 창을 닫고 다시 여세요.');
    const question = String(p?.question ?? '');
    const requestId = typeof p?.requestId === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(p.requestId) ? p.requestId : randomUUID();
    const sender = event.sender;
    const controller = new AbortController();
    tutor.busy = true; tutor.controller = controller;
    tutor.requestId = requestId;
    const emitTutor = payload => {
      if (!controller.signal.aborted && tutors.get(sender.id) === tutor && tutor.requestId === requestId &&
          typeof sender.send === 'function' && !sender.isDestroyed?.()) {
        sender.send('ai:tutor-event', { requestId, ...payload });
      }
    };
    const skillEntries = [];
    try {
      const answer = await tutorAsk(service, {
        item: { ...item, activeFile: typeof p?.activeFile === 'string' ? p.activeFile : undefined, codeSelection: p?.codeSelection, diagnostics: p?.diagnostics, previousFiles: tutor.previousFiles },
        history: tutor.history, question,
        override: { model: p?.model || undefined, effort: p?.effort || undefined, provider: p?.provider || undefined },
        signal: controller.signal,
        onProgress: text => emitTutor({ type: 'status', text }),
        onSkill: event => { const entry = { type: 'skill', ...event }; skillEntries.push(entry); emitTutor(entry); },
        onRequest: usage => emitTutor({ type: 'request-context', ...usage }),
        onText: text => emitTutor({ type: 'draft', text }),
        onClearDraft: () => emitTutor({ type: 'clear' }),
        onNotice: notice => emitTutor({ type: 'notice', notice })
      });
      controller.signal.throwIfAborted();
      const failed = !!answer.blocked || !answer.reply;
      if (!failed) {
        const snapshot = guard.withTutorSelection({ ...item, codeSelection: p?.codeSelection });
        tutor.previousFiles = snapshot.codeSelection?.excluded ? undefined :
          guard.tutorFiles(snapshot.files, typeof p?.activeFile === 'string' ? p.activeFile : undefined, snapshot.codeSelection?.file)
            .filter(file => snapshot.files.some(original => original.path === file.path && typeof original.content === 'string' &&
              original.content.replace(/\r\n?/g, '\n') === file.content))
            .map(({path,content}) => ({path,content}));
        const cards = chats.tutorCardEntries(answer.highlights);
        skillEntries.push(...cards);
      }
      tutor.messages.push({ role: 'user', content: question.trim() }, {
        role: 'assistant', content: answer.reply, ...(failed ? { failed: true } : {}), ...(answer.notice ? { notice: answer.notice } : {}), ...(skillEntries.length ? { entries: skillEntries } : {})
      });
      const chatId = tutor.chatId || randomUUID();
      tutorChatDoc = chats.upsert(tutorChatDoc, {
        owner: tutor.owner, id: chatId, workspaceId: tutor.scope,
        user: question.trim(), assistant: answer.reply, failed, notice: answer.notice, entries: skillEntries
      });
      tutor.chatId = chatId;
      tutor.history = contextUsage.compressHistory(chats.modelHistory(tutor.messages), { speaker: 'student' }).history;
      await persistTutorChats();
      // The question and the reply go into the problem's learning timeline, which the student and teacher can review.
      const warning = answer.notice === guard.ANSWER_NOTICE ? '정답은 알려 드릴 수 없어요'
        : answer.notice === guard.REVIEW_NOTICE ? '답변 검토를 통과하지 못했어요'
          : answer.notice === guard.CODE_ACTION_NOTICE ? '요청한 코드 동작을 완료하지 못했어요' : 'Clio가 답변을 만들지 못했어요';
      learning?.recordAi(tutor.problemId, { title: answer.blocked ? 'AI 질문 (보내지 않음)' : 'AI 질문', text: `질문:\n${question.trim().slice(0, 2000)}\n\n클리오 AI:\n${answer.reply || warning}` });
      return { ...answer, context: tutorUsage(tutor, item) };
    } catch (error) {
      if (controller.signal.aborted) throw new Error('AI 요청을 취소했습니다.');
      log(`AI 학습 도우미 오류: ${error.message}`);
      throw error;
    }
    finally { tutor.busy = false; tutor.controller = null; tutor.requestId = null; }
  });
  // The student's own service / model / effort choice (only these keys), remembered for next time.
  ipcMain.handle('ai:tutor-remember', (event, p) => {
    tutorOf(event);
    const change = {};
    if (p?.provider !== undefined) change.provider = p.provider;
    if (p?.effort !== undefined) change.effort = p.effort;
    if (p?.models && typeof p.models === 'object') change.models = Object.fromEntries(Object.entries(p.models).filter(([id]) => providers.isProvider(id)));
    return service.setPreferences(change);
  });
  ipcMain.handle('ai:tutor-cancel', event => { tutorOf(event).controller?.abort(); return true; });
  ipcMain.handle('ai:tutor-reset', event => {
    const tutor = tutorOf(event);
    if (tutor.busy) throw new Error('답변을 기다리는 중입니다.');
    const item = approved(tutor.problemId);
    if (item.workspaceId !== tutor.workspaceId) throw new Error('열린 수업 파일이 바뀌었습니다. 이 창을 닫고 다시 여세요.');
    tutor.history = [];
    tutor.messages = [];
    tutor.previousFiles = undefined;
    tutor.chatId = null;
    return { context: tutorUsage(tutor, item) };
  });
  return { ...service, closeTutors() {
    for (const tutor of tutors.values()) tutor.controller?.abort();
    tutors.clear();
    tutorSessions.clear();
  } };
}

module.exports = { registerAiHandlers, createAiService, author, DEFAULT_PREFERENCES };

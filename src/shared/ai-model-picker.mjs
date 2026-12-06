import { api, el, toast } from './dom.mjs';
import { svgIcon } from './icons.mjs';
import { providerIcon } from './ai-provider-icon.mjs';
import { aiConnectionLabel } from './ai-composer.mjs';
import { filterAiModels, aiSessionUsageLabel } from './ai-response.mjs';

const SHORT = {
  'claude-code-cli': 'Claude Code CLI',
  'codex-cli': 'Codex CLI',
  chatgpt: 'ChatGPT 요금제',
  openrouter: 'OpenRouter',
  cloudflare: 'Workers AI',
  gemini: 'Google AI Studio'
};
const EFFORT_HINTS = { low: '가장 빠름', medium: '빠르고 무난함', high: '가장 꼼꼼함 (권장)' };
const shortEffort = label => String(label).split(/\s*[·(]/)[0].trim();

export function createAiModelPicker({
  initialStatus = null, onRemember, onSettings = () => {}, onPaint = () => {}, onStatus = () => {}, onPendingChange = () => {}, preferConnected = false
}) {
  let status = initialStatus, disabled = false, disposed = false, refreshVersion = 0, saving = false, opening = false;
  let searchQuery = '', searchProvider = '', composingSearch = false, deferredPaint = false, saveError = '';
  const choice = { provider: '', model: '', effort: 'high', modelLabel: '', effortLabel: '', effortShort: '' };
  const root = el('div', 'aia-picker');
  const button = el('button', 'aia-chip');
  button.type = 'button';
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-expanded', 'false');
  button.title = 'AI·모델·노력 레벨 선택';
  const modelLabel = el('span', 'aia-chip-model', '모델');
  const effortLabel = el('span', 'aia-chip-effort');
  const serviceMark = el('span', 'aia-chip-provider');
  button.append(serviceMark, modelLabel, effortLabel, svgIcon('expand'));
  const menu = el('div', 'aia-menu');
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', 'AI·모델·노력 레벨');
  menu.hidden = true;
  root.append(button, menu);

  function modelsOf(provider) {
    if (!provider) return [];
    const models = [...provider.models];
    const selected = status.preferences.models[provider.id];
    if (selected && !models.some(([id]) => id === selected)) models.unshift([selected, selected]);
    return models;
  }

  function paint() {
    if (!status?.providers?.length) {
      Object.assign(choice, { provider: '', model: '', modelLabel: '', effortLabel: '', effortShort: '', providerName: '', providerKind: '', loggedIn: false });
      modelLabel.textContent = '모델 확인 중'; effortLabel.textContent = ''; serviceMark.replaceChildren();
      button.title = 'AI 연결 상태 확인 중'; button.setAttribute('aria-label', button.title);
      return;
    }
    const preferences = status.preferences;
    const preferred = status.providers.find(item => item.id === preferences.provider);
    const provider = preferConnected && !preferred?.loggedIn
      ? status.providers.find(item => item.loggedIn) || preferred || status.providers[0]
      : preferred || status.providers[0];
    const models = modelsOf(provider);
    choice.provider = provider.id;
    serviceMark.replaceChildren(providerIcon(provider.id));
    choice.model = preferences.models[provider.id] || models[0]?.[0] || '';
    choice.modelLabel = models.find(([id]) => id === choice.model)?.[1]
      || (provider.kind === 'oauth' ? 'ChatGPT' : SHORT[provider.id] || provider.label);
    choice.effort = preferences.effort;
    choice.effortLabel = status.efforts.find(([id]) => id === choice.effort)?.[1] || choice.effort;
    choice.effortShort = shortEffort(choice.effortLabel);
    choice.providerName = SHORT[provider.id] || provider.label;
    choice.providerKind = provider.kind;
    choice.loggedIn = provider.loggedIn;
    modelLabel.textContent = provider.loggedIn
      ? choice.modelLabel : `${SHORT[provider.id] || provider.label} · ${aiConnectionLabel(provider, status, choice.model)}`;
    const readiness = aiConnectionLabel(provider, status, choice.model);
    button.setAttribute('aria-label', `${choice.modelLabel} · ${readiness} · 모델 선택`);
    button.title = `${choice.modelLabel} · ${aiConnectionLabel(provider, status, choice.model)} · AI·모델 선택`;
    effortLabel.textContent = provider.loggedIn ? choice.effortShort : '';
    button.classList.toggle('needs-connect', !provider.loggedIn);
    button.disabled = disabled || saving;
    onPaint(choice, provider, status);
    if (!menu.hidden) paintMenu();
  }

  function item(label, { checked = false, hint = '', badge = '', providerId, key, onPick }) {
    const entry = el('button', 'aia-menu-item');
    entry.type = 'button';
    if (key) entry.dataset.focusKey = key;
    entry.setAttribute('role', 'menuitemradio');
    entry.setAttribute('aria-checked', String(checked));
    const text = el('span', 'aia-menu-text');
    text.append(el('span', 'aia-menu-label', label));
    if (hint) text.append(el('span', 'aia-menu-hint', hint));
    const mark = el('span', 'aia-menu-check');
    if (checked) mark.append(svgIcon('check'));
    if (providerId) entry.append(providerIcon(providerId));
    entry.append(text);
    if (badge) entry.append(el('span', 'aia-menu-badge', badge));
    entry.append(mark);
    entry.disabled = saving || disabled;
    entry.addEventListener('click', () => { if (!saving && !disabled) onPick(); });
    return entry;
  }

  let geminiLoading = false, geminiError = '';
  async function refreshGemini() {
    if (geminiLoading || disposed || disabled || choice.provider !== 'gemini' || !choice.loggedIn) return;
    const version = refreshVersion;
    geminiLoading = true; geminiError = '';
    if (!menu.hidden) paintMenu();
    try {
      await api.invoke('ai:models', { provider: 'gemini' });
      const fresh = await api.invoke('ai:status');
      if (!disposed && !disabled && version === refreshVersion && choice.provider === 'gemini' && fresh?.providers && fresh.preferences.provider === status.preferences.provider) {
        status = fresh; paint(); onStatus(fresh);
      }
    } catch (error) {
      if (version === refreshVersion) geminiError = String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    } finally {
      geminiLoading = false;
      if (!disposed && !menu.hidden) paintMenu();
    }
  }

  async function remember(change) {
    if (saving || disabled || disposed) return false;
    saving = true; saveError = '';
    button.disabled = true; button.setAttribute('aria-busy', 'true');
    onPendingChange(true);
    try {
      const version = ++refreshVersion;
      const fresh = await onRemember(change);
      if (disposed || version !== refreshVersion) return false;
      if (!fresh?.providers?.length) throw new Error('모델 설정 결과를 확인하지 못했습니다.');
      status = fresh;
      paint();
      onStatus(status);
      if (change.provider === 'gemini') void refreshGemini();
      return true;
    } catch (error) {
      if (disposed) return false;
      const detail = String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      if (menu.hidden) toast(detail, 'error');
      else saveError = `모델 설정을 저장하지 못했습니다. ${detail}`;
      return false;
    } finally {
      saving = false;
      button.disabled = disabled;
      button.setAttribute('aria-busy', 'false');
      if (!disposed) { if (!menu.hidden && status?.providers?.length) paintMenu(); onPendingChange(false); }
    }
  }

  function close({ focus = false } = {}) {
    if (opening) { opening = false; refreshVersion++; }
    if (menu.hidden) return;
    menu.hidden = true;
    searchQuery = ''; searchProvider = ''; composingSearch = false; deferredPaint = false; saveError = '';
    button.setAttribute('aria-expanded', 'false');
    button.classList.remove('is-open');
    if (focus && !button.disabled) button.focus();
  }

  function paintMenu() {
    if (composingSearch) { deferredPaint = true; return; }
    deferredPaint = false;
    const active = document.activeElement;
    const focusKey = menu.contains(active) ? active.dataset?.focusKey : null;
    const oldScroll = menu.scrollTop;
    const provider = status.providers.find(item => item.id === choice.provider);
    if (searchProvider !== choice.provider) { searchProvider = choice.provider; searchQuery = ''; }
    const services = el('div', 'aia-menu-section');
    services.append(el('p', 'aia-menu-title', 'AI 서비스'));
    for (const service of [...status.providers].sort((a, b) => Number(b.loggedIn) - Number(a.loggedIn))) {
      services.append(item(SHORT[service.id] || service.label, {
        checked: service.id === choice.provider, providerId: service.id, key: `provider:${service.id}`,
        hint: ({ cloudflare: 'Cloudflare 개인 API Token · 무료 할당량', groq: 'GroqCloud API 키 · 무료 할당량', mistral: 'Mistral API 키 · API 사용 요금제 필요', gemini: 'Google AI Studio API 키', openai: 'OpenAI API 키', anthropic: 'Anthropic Claude API 키', deepseek: 'DeepSeek API 키', grok: 'xAI API 키', ollama: '내 PC 또는 연결한 Ollama 서버', openrouter: '무료 모델로 사용', chatgpt: '내 ChatGPT 구독으로 사용' })[service.id] || (service.kind === 'cli' ? '설치된 CLI로 사용' : `${service.label} API 키로 사용`),
        badge: aiConnectionLabel(service, status, status.preferences.models[service.id]),
        onPick: () => {
          if (!service.loggedIn) { close(); onSettings(); return; }
          if (service.id !== choice.provider) remember({ provider: service.id });
        }
      }));
    }

    const models = el('div', 'aia-menu-section');
    models.append(el('p', 'aia-menu-title', '모델'), el('p', 'aia-menu-hint', '연결 상태와 실제 모델 응답은 다릅니다. 할당량 및 호환성은 요청 시 확인됩니다.'));
    const modelOptions = modelsOf(provider);
    if (provider?.id === 'gemini' && provider.loggedIn) {
      const refresh = el('button', 'aia-menu-link', geminiLoading ? '모델 목록을 불러오는 중…' : '모델 목록 새로 고침');
      refresh.type = 'button'; refresh.disabled = geminiLoading || saving; refresh.dataset.focusKey = 'refresh-models';
      refresh.addEventListener('click', () => refreshGemini());
      models.append(refresh, el('p', 'aia-menu-hint', '무료 할당량은 Google의 요금 정책과 프로젝트 결제 설정에 따라 달라집니다.'));
      if (geminiError) models.append(el('p', 'aia-menu-hint', `목록 갱신 실패: ${geminiError}`));
    }
    const modelList = el('div', 'aia-model-list');
    const paintModels = (query = '') => {
      const matches = filterAiModels(modelOptions, choice.model, query);
      modelList.replaceChildren();
      if (!matches.length) modelList.append(el('p', 'aia-menu-empty', modelOptions.length ? '검색 결과 없음' :
        provider?.kind === 'oauth' ? 'ChatGPT에 연결하면 모델이 표시됩니다.' : '모델 없음'));
      for (const [id, label] of matches) {
        modelList.append(item(label, {
          checked: id === choice.model, key: `model:${provider.id}:${id}`,
          hint: [id === status.preferences.models[provider.id] ? '최근 선택한 모델' : '',
            provider.kind === 'local' ? aiConnectionLabel(provider, status, id) : ''].filter(Boolean).join(' · '),
          onPick: async () => {
            if (saving || disabled) return;
            const accepted = id === choice.model || await remember({ models: { [choice.provider]: id } });
            if (accepted && !menu.hidden) close({ focus: true });
          }
        }));
      }
    };
    if (modelOptions.length > 6 || searchQuery) {
      const search = el('input', 'aia-model-search');
      search.type = 'search'; search.placeholder = '모델 이름 검색'; search.value = searchQuery;
      search.dataset.focusKey = 'model-search';
      search.setAttribute('aria-label', '모델 이름 검색');
      search.addEventListener('compositionstart', () => { composingSearch = true; });
      search.addEventListener('compositionend', () => {
        composingSearch = false; searchQuery = search.value;
        if (deferredPaint) paintMenu(); else paintModels(searchQuery);
      });
      search.addEventListener('input', event => { searchQuery = search.value; if (!composingSearch && !event.isComposing) paintModels(searchQuery); });
      models.append(search);
    }
    models.append(modelList);
    paintModels(searchQuery);
    const estimate = aiSessionUsageLabel(status);
    if (estimate) models.append(el('p', 'aia-menu-hint aia-session-usage', estimate + ' · 공급자 잔여 할당량 아님'));

    const efforts = el('div', 'aia-menu-section');
    efforts.append(el('p', 'aia-menu-title', '노력 레벨'));
    const scale = el('div', 'aia-effort');
    scale.setAttribute('role', 'radiogroup');
    scale.setAttribute('aria-label', '노력 레벨');
    const index = status.efforts.findIndex(([id]) => id === choice.effort);
    scale.style.setProperty('--count', status.efforts.length);
    scale.style.setProperty('--index', Math.max(0, index));
    scale.append(el('span', 'aia-effort-thumb'));
    for (const [id, label] of status.efforts) {
      const option = el('button', 'aia-effort-option', shortEffort(label));
      option.type = 'button'; option.disabled = saving || disabled; option.dataset.focusKey = `effort:${id}`;
      option.setAttribute('role', 'radio');
      option.setAttribute('aria-checked', String(id === choice.effort));
      option.title = label;
      option.setAttribute('aria-label', label);
      option.addEventListener('click', () => {
        if (!saving && !disabled && id !== choice.effort) {
          remember({ effort: id });
        }
      });
      scale.append(option);
    }
    efforts.append(scale, el('p', 'aia-menu-hint aia-effort-hint',
      `${choice.effortShort}: ${EFFORT_HINTS[choice.effort] || ''}. 높을수록 정확하지만 느리고 사용량이 늘어납니다.`));

    const settings = el('button', 'aia-menu-link');
    settings.type = 'button';
    settings.append(svgIcon('settings'), el('span', '', 'AI 계정 연결 · 기본값 설정'));
    settings.addEventListener('click', () => { close(); onSettings(); });
    const children = [services, models];
    if (provider?.kind !== 'managed') children.push(efforts);
    if (provider?.kind === 'oauth' && provider.loggedIn) {
      const usage = el('button', 'aia-menu-link');
      usage.type = 'button';
      usage.append(svgIcon('chart'), el('span', '', 'ChatGPT 사용량 관리'));
      usage.addEventListener('click', () => {
        close();
        api.invoke('ai:open-usage').catch(error => toast(error.message, 'error'));
      });
      children.push(usage);
    }
    children.push(settings);
    if (saveError) {
      const notice = el('p', 'aia-menu-save-error', saveError);
      notice.setAttribute('role', 'alert');
      children.unshift(notice);
    }
    menu.replaceChildren(...children);
    if (focusKey) {
      const target = [...menu.querySelectorAll('button, input')].find(node => node.dataset.focusKey === focusKey && !node.disabled);
      if (target) target.focus({ preventScroll: true });
      else menu.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true });
    }
    if (Number.isFinite(oldScroll)) menu.scrollTop = oldScroll;
  }

  async function refresh() {
    if (disposed || saving) return;
    const version = ++refreshVersion;
    opening = false;
    const fresh = await api.invoke('ai:status');
    if (disposed || version !== refreshVersion || saving || !fresh?.providers) return;
    status = fresh; paint(); onStatus(fresh);
  }

  async function open() {
    if (disabled || disposed || saving || opening) return;
    opening = true;
    const version = ++refreshVersion;
    try {
      const fresh = await api.invoke('ai:status');
      if (disposed || disabled || version !== refreshVersion) return;
      if (fresh?.providers) { status = fresh; paint(); onStatus(fresh); }
    } catch { /* Keep the previous state if the refresh fails. */ }
    finally { if (version === refreshVersion) opening = false; }
    if (!status || disabled || disposed || version !== refreshVersion) return;
    paintMenu();
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    button.classList.add('is-open');
    if (!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      menu.classList.remove('is-entering');
      void menu.offsetWidth;
      menu.classList.add('is-entering');
    }
    menu.querySelector('[aria-checked="true"]')?.focus();
    if (choice.provider === 'gemini') void refreshGemini();
  }

  button.addEventListener('click', () => opening || !menu.hidden ? close() : open());
  menu.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') { event.stopPropagation(); close({ focus: true }); return; }
    if ( (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
    event.preventDefault();
    const items = [...menu.querySelectorAll('button')].filter(item => !item.disabled);
    if (!items.length) return;
    const index = items.indexOf(document.activeElement);
    const next = index < 0 ? (event.key === 'ArrowDown' ? 0 : items.length - 1) : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  });
  const outside = event => {
    if ((opening || !menu.hidden) && !root.contains(event.target)) close();
  };
  globalThis.addEventListener?.('pointerdown', outside, true);

  return {
    element: root,
    button,
    choice, refresh,
    get saving() { return saving; },
    setStatus(value) { refreshVersion++; opening = false; status = value; if (!value) close(); paint(); },
    setDisabled(value) { disabled = !!value; button.disabled = disabled || saving; if (disabled) close(); },
    close,
    dispose() { disposed = true; refreshVersion++; globalThis.removeEventListener?.('pointerdown', outside, true); }
  };
}

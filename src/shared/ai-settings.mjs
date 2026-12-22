import { api, el, action, toast, confirmAction } from './dom.mjs';
import { providerIcon } from './ai-provider-icon.mjs';
import { renderCostSettings } from './ai-cost-settings.mjs';
import { skeleton } from './skeleton.mjs';

// 앱 설정 > 클리오 AI (docs/AI_ASSIST.md, docs/AI_UPDATE_ROADMAP.md): official CLI tools, account links and API keys,
// plus the local AI runtime ClassTime manages itself. Applied right away, like the runtime and storage sections.
// Credentials go straight to the main process; pages never hold a key or a token.
const strip = message => String(message || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

const CONNECTION_TABS = [
  ['cli', 'CLI'], ['account', '계정 연동'], ['key', 'API 키'], ['local', '로컬']
];
const CONNECTION_INTRO = {
  cli: ['CLI (명령줄 도구)', '컴퓨터에 설치한 AI 명령줄 도구를 클리오 AI에서 사용합니다. 터미널에서 도구를 설치하고 로그인한 뒤 연결하세요. 사용량과 요금은 해당 도구의 계정에 따릅니다.'],
  account: ['계정 연동 AI', '지원하는 AI 서비스의 계정으로 로그인합니다. 별도 API 키 입력 없이 이용할 수 있는 방식이며, 서비스별 요금제와 이용 조건이 적용됩니다.'],
  key: ['API 키 AI', 'AI 제공자의 개발자 페이지에서 발급한 API 키로 연결합니다. 무료 할당량과 사용량에 따른 요금은 서비스마다 다르며, 키를 다른 사람과 공유하지 마세요.'],
  local: ['로컬 AI (Ollama)', 'AI 모델을 컴퓨터에 내려받아 직접 실행합니다. 내 PC에서 실행하면 다운로드 후 인터넷 없이 사용할 수 있고 별도 API 사용료가 없습니다. 모델에 따라 메모리와 그래픽 성능이 필요하며, 교사 PC나 학교 서버에도 연결할 수 있습니다.']
};

const CLI_SETUP = {
  'claude-code-cli': ['Claude Code CLI를 설치하세요: npm install -g @anthropic-ai/claude-code', '터미널에서 claude를 실행해 로그인한 뒤 ClassTime을 다시 엽니다.'],
  'codex-cli': ['Codex CLI를 설치하세요: npm install -g @openai/codex', '터미널에서 codex login으로 로그인한 뒤 ClassTime을 다시 엽니다.'],
  'gemini-cli': ['Gemini CLI를 설치하세요: npm install -g @google/gemini-cli', '터미널에서 조직용 인증을 설정한 뒤 ClassTime을 다시 엽니다. 개인 Google 계정 로그인은 종료되었습니다.'],
  'github-copilot-cli': ['GitHub Copilot CLI를 설치하세요: npm install -g @github/copilot', '터미널에서 copilot을 실행해 GitHub 계정으로 로그인한 뒤 ClassTime을 다시 엽니다.']
};

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = n / 1024, index = 0;
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index++; }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}
function formatSpeed(bytes) {
  const n = Number(bytes) || 0;
  return n > 0 ? `${formatBytes(n)}/s` : '';
}
function formatTime(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const total = Math.round(ms / 1000);
  if (total < 60) return `${total}초`;
  const minutes = Math.floor(total / 60), seconds = total % 60;
  return minutes < 60 ? `${minutes}분 ${seconds}초` : `${Math.floor(minutes / 60)}시간 ${minutes % 60}분`;
}

export function renderAiSettings(host, { onError = error => toast(strip(error.message), 'error'), role = 'teacher' } = {}) {
  // ---- student notice: the very first thing in the student's AI settings ----------------------------------
  if (role === 'student') {
    const terms = el('section', 'settings-card ai-terms');
    const details = el('details', 'ai-help');
    details.append(el('summary', '', 'AI 이용약관 및 개인정보 안내'),
      el('p', 'small-muted', '서비스별 가입 연령과 보호자 동의 요건을 확인하세요. 학교와 보호자의 안내에 따라 서비스를 선택하세요.'),
      el('p', 'small-muted', 'Google AI Studio의 Gemini API와 OpenRouter는 만 18세 이상만 이용할 수 있습니다. Gemini API는 미성년자가 접근할 가능성이 있는 배포 환경에서는 사용하지 마세요.'),
      el('p', 'small-muted', '온라인 서비스나 교내 서버를 이용하면 질문과 문제 내용, 첨부한 코드가 해당 서비스로 전송됩니다. 이름, 연락처, 비밀번호는 질문에 넣지 마세요. 질문과 답변은 학습 기록에 남아 선생님이 확인할 수 있습니다.'));
    terms.append(el('h4', 'settings-card-title', '학생과 보호자 안내'),
      el('p', 'small-muted', '선생님이 허용한 문제에서 AI를 쓸 수 있습니다. 연결하기 전에 서비스의 연령 기준과 개인정보 처리방침을 확인하세요.'), details);
    host.append(terms);
  }

  const tabs = el('div', 'ai-tabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'AI 연결 방식');
  const accounts = el('div', 'settings-card ai-connection-card'), prefs = el('div', 'settings-card ai-default-card');
  prefs.hidden = true;
  accounts.id = 'ai-connection-panel';
  accounts.setAttribute('role', 'tabpanel');
  accounts.append(skeleton('AI 연결을 확인하고 있습니다…'));
  const localHost = el('div', 'ai-local-host');
  host.append(prefs, tabs, accounts);
  const loaded = new Map();
  let status = null, signingIn = false, connectingRouter = false, filter = CONNECTION_TABS[0][0];
  let localProgress = null, recommendation = null, busyLocal = false;
  let localProgressHost, serverDraft, localTarget = '', recommending = false;

  const categories = () => CONNECTION_TABS;
  const providersOf = id => status?.providers?.find(provider => provider.id === id) || null;
  const filterTo = (id, focus = false) => {
    filter = id;
    paint(status, { updatePreferences: false });
    if (focus) tabs.children[categories().findIndex(([id]) => id === filter)]?.focus();
  };
  const paintTabs = () => {
    const list = categories();
    if (!tabs.children.length) {
      for (const [index, [id, label]] of list.entries()) {
        const button = action(label, () => filterTo(id), 'ai-tab');
        button.id = `ai-connection-tab-${id}`;
        button.setAttribute('role', 'tab');
        button.setAttribute('aria-controls', accounts.id);
        button.addEventListener('keydown', event => {
          const target = { ArrowLeft: (index + list.length - 1) % list.length,
            ArrowRight: (index + 1) % list.length, Home: 0, End: list.length - 1 }[event.key];
          if (target === undefined) return;
          event.preventDefault();
          filterTo(list[target][0], true);
        });
        tabs.append(button);
      }
    }
    for (const [index, [id]] of list.entries()) {
      const selected = id === filter, button = tabs.children[index];
      button.classList.toggle('active', selected);
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex = selected ? 0 : -1;
    }
    accounts.setAttribute('aria-labelledby', `ai-connection-tab-${filter}`);
  };
  const matches = provider => provider.category === filter;

  const paint = (next, { updatePreferences = true } = {}) => {
    if (!next || disposed) return;
    status = next;
    paintTabs();
    const [title, description] = CONNECTION_INTRO[filter];
    const intro = el('div', 'ai-tab-intro');
    intro.append(el('h4', 'settings-card-title', title), el('p', 'small-muted', description));
    accounts.replaceChildren(intro);
    prefs.hidden = !status.owner;
    if (status.owner && updatePreferences) paintPreferences();
    if (!status.owner) {
      accounts.append(el('p', 'warning-note', '수업 파일을 열고 내 이름·비밀번호로 로그인한 뒤 AI를 연결할 수 있습니다. 연결 정보는 해당 학생 프로필에 저장됩니다. CLI·로컬 AI는 이 PC에 설치된 것을 함께 사용합니다.'));
      localHost.remove();
      prefs.replaceChildren(); return;
    }
    if (!status.protectedStore && status.providers.some(provider => ['key', 'oauth', 'oauth-key'].includes(provider.kind))) {
      accounts.append(el('p', 'warning-note', '이 PC에서 운영체제 보호 저장소를 쓸 수 없어 API 키와 ChatGPT/OpenRouter 연결은 앱을 닫을 때까지만 유지됩니다.'));
    }
    const rows = status.providers.filter(matches).sort((a, b) => Number(b.loggedIn) - Number(a.loggedIn));
    for (const provider of rows) {
      if (provider.kind === 'local') continue;
      if (provider.id === 'openrouter') accounts.append(withCategory(openrouterRow(provider), provider));
      else if (provider.kind === 'cli') accounts.append(withCategory(cliRow(provider), provider));
      else if (provider.kind === 'oauth') accounts.append(withCategory(chatgptRow(provider), provider));
      else accounts.append(withCategory(keyRow(provider), provider));
    }
    if (filter === 'local' && status.local) {
      accounts.append(localHost);
      paintLocal();
    } else {
      localHost.remove();
      if (filter === 'local' || !rows.length) {
        accounts.append(el('p', 'small-muted ai-tab-empty', '이 앱에서 사용할 수 있는 연결이 없습니다.'));
      }
    }
    if (filter === 'cli') {
      const notice = el('div', 'ai-help');
      notice.append(el('p', 'warning-note', '외부 CLI는 이 PC의 운영체제 계정과 CLI 로그인 설정을 사용합니다. ClassTime의 도구 제한 및 프로세스 종료 기능은 외부 파일과 네트워크 접근을 완전히 격리하지 않습니다.'));
      if (status.cliAccess?.hostBlocked) notice.append(el('p', 'warning-note', '이 앱 실행에서는 호스트 정책에 따라 외부 CLI가 차단되어 있습니다.'));
      else if (status.cliAccess?.blocked) notice.append(el('p', 'small-muted', '현재 프로필에서 외부 CLI 실행이 차단되어 있습니다.'));
      accounts.append(notice);
    }
    if (filter === 'key') {
      const help = el('details', 'ai-help');
      help.append(el('summary', '', '사용량과 인증 정보'),
        el('p', 'small-muted', '무료 전용 연결은 유료 모델로 자동 전환하지 않습니다. 무료 할당량이 있는 API는 계정에 결제가 설정되어 있으면 같은 모델에서도 요금이 발생할 수 있습니다.'),
        el('p', 'small-muted', 'ClassTime은 API 키와 계정 인증 정보를 운영체제 보호 저장소에 보관합니다. CLI 인증 정보는 해당 CLI가 관리합니다.'));
      accounts.append(help);
    }
  };

  function withCategory(node, provider) {
    node.dataset.category = provider.category;
    return node;
  }
  function serviceLabel(id, label, className = 'settings-row-label') {
    const node = el('span', `${className} ai-service-label`);
    node.append(providerIcon(id), el('span', '', label));
    return node;
  }
  function badge(provider) {
    return el('span', `ai-free-badge ${provider.free || 'paid'}`, provider.freeLabel || '');
  }

  // ---- Sign in with ChatGPT (OpenAI's UI guidelines: "Continue with ChatGPT", plan-usage disclosure, Manage usage) ----
  function chatgptRow(provider) {
    const row = el('div', 'settings-row ai-account ai-chatgpt'), copy = el('div', 'settings-row-text');
    copy.append(serviceLabel(provider.id, 'ChatGPT 요금제 사용 (Use your ChatGPT plan)'), badge(provider));
    if (provider.loggedIn) {
      copy.append(el('span', 'settings-row-hint', `연결됨 · ${provider.account.email || provider.account.name || 'ChatGPT 계정'}${provider.account.thisRunOnly ? ' · 이번 실행에서만' : ''}`),
        el('span', 'ai-plan-badge', 'Using ChatGPT plan · ChatGPT 요금제 사용 중'));
      const buttons = el('div', 'row-buttons');
      buttons.append(action('Manage usage', () => api.invoke('ai:open-usage'), 'button subtle compact', 'chart'),
        action('연결 해제', async () => paint(await api.invoke('ai:logout', { provider: provider.id })), 'button subtle compact', 'close'));
      row.append(copy, buttons);
      return row;
    }
    copy.append(el('span', 'settings-row-hint', 'ChatGPT Go·Plus·Pro·Business 구독자는 별도 API 키 없이 자신의 ChatGPT 요금제로 클리오 AI를 쓸 수 있습니다. 기본 브라우저에서 OpenAI 로그인 창이 열립니다.'));
    const buttons = el('div', 'row-buttons');
    const start = action(signingIn ? '브라우저에서 로그인을 계속하세요…' : 'Continue with ChatGPT', async () => {
      signingIn = true; paint(status);
      try {
        const next = await api.invoke('ai:chatgpt-login');
        signingIn = false; paint(next);
        const connected = next.providers.find(p => p.id === 'chatgpt');
        if (connected?.account && !connected.account.welcomed) welcome();
        else toast('ChatGPT에 연결했습니다.', 'success');
      } catch (error) { signingIn = false; paint(status); onError(error); }
    }, 'button primary compact ai-siwc-button', 'user');
    start.setAttribute('data-oai-siwc-button', '');
    start.disabled = signingIn;
    buttons.append(start);
    if (signingIn) buttons.append(action('취소', () => api.invoke('ai:chatgpt-cancel'), 'button subtle compact', 'close'));
    row.append(copy, buttons);
    return row;
  }
  // Shown once, the first time this person connects with ChatGPT plan usage.
  function welcome() {
    const dialog = el('dialog', 'app-settings-dialog ai-welcome');
    dialog.setAttribute('aria-label', 'ChatGPT 요금제 사용 안내');
    const close = async () => { dialog.close(); dialog.remove(); try { paint(await api.invoke('ai:welcomed')); } catch (error) { onError(error); } };
    const buttons = el('div', 'row-buttons ai-proposal-actions');
    buttons.append(action('Manage usage', () => api.invoke('ai:open-usage'), 'button subtle', 'chart'), action('확인', close, 'button primary', 'check'));
    dialog.append(el('h2', '', 'ChatGPT 요금제로 클리오 AI를 사용합니다'),
      el('p', '', 'ClassTime의 AI 요청(교사의 작성 도우미, 학생의 AI 질문)은 이제 연결한 ChatGPT 요금제의 사용량을 씁니다. ClassTime은 별도 요금을 받지 않습니다.'),
      el('p', '', '사용량과 한도는 ChatGPT 설정의 [사용량](Manage usage)에서 확인하고 관리할 수 있습니다. ClassTime은 ChatGPT 대화 기록이나 메모리에 접근하지 않습니다.'),
      el('p', 'small-muted', '연결을 끊으려면 여기서 [연결 해제]를 누르거나 ChatGPT 설정에서 ClassTime 앱 연결을 해제하세요.'), buttons);
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
    document.body.append(dialog); dialog.showModal();
  }

  function openrouterRow(provider) {
    const row = el('div', 'settings-row ai-account'), copy = el('div', 'settings-row-text');
    const controls = el('div', 'row-buttons');
    copy.append(serviceLabel(provider.id, provider.label), badge(provider),
      el('span', 'settings-row-hint', provider.loggedIn
        ? `연결됨 · ${provider.account.hint}${provider.account.thisRunOnly ? ' · 이번 실행에서만' : ''}`
        : '만 18세 이상 교사와 학생이 브라우저에서 로그인하고 동의하면 무료 모델을 사용할 수 있습니다.'));
    if (provider.loggedIn) {
      controls.append(action('연결 해제', async () => paint(await api.invoke('ai:logout', { provider: provider.id })), 'button subtle compact', 'close'));
    } else {
      const connect = action(connectingRouter ? '브라우저에서 로그인을 계속하세요…' : 'OpenRouter로 연결', async () => {
        const adultConfirmed = provider.adultOnly ? await confirmAction('만 18세 이상이고 OpenRouter 이용약관을 충족하나요?', '확인하고 연결') : false;
        if (provider.adultOnly && !adultConfirmed) return;
        connectingRouter = true; paint(status);
        try {
          const next = await api.invoke('ai:openrouter-login', { adultConfirmed });
          connectingRouter = false; paint(next);
          toast('OpenRouter에 연결했습니다. 기본 AI 또는 클리오 AI 모델 메뉴에서 선택하세요.', 'success');
        } catch (error) { connectingRouter = false; paint(status); onError(error); }
      }, 'button primary compact', 'user');
      connect.disabled = connectingRouter;
      controls.append(connect);
      if (connectingRouter) controls.append(action('취소', () => api.invoke('ai:openrouter-cancel'), 'button subtle compact', 'close'));
    }
    row.append(copy, controls);
    return row;
  }

  function cliRow(provider) {
    const row = el('div', 'settings-row ai-account'), copy = el('div', 'settings-row-text');
    const [install, login] = CLI_SETUP[provider.id] || [`${provider.label}를 설치하세요.`, '터미널에서 로그인한 뒤 ClassTime을 다시 엽니다.'];
    copy.append(serviceLabel(provider.id, provider.label), badge(provider),
      el('span', 'settings-row-hint', status.cliAccess?.blocked ? '외부 CLI 실행이 제한되어 있습니다.' : provider.loggedIn ? 'CLI가 설치되어 있습니다. 터미널에서 로그인해야 사용할 수 있으며, 해당 CLI 계정의 사용량을 씁니다.' : `${install} ${login}`));
    row.append(copy);
    return row;
  }

  function keyRow(provider) {
    if (provider.loggedIn) {
      const row = el('div', 'settings-row ai-account'), copy = el('div', 'settings-row-text');
      copy.append(serviceLabel(provider.id, provider.label), badge(provider),
        el('span', 'settings-row-hint', `연결됨 · ${provider.account?.hint || ''}${provider.account?.thisRunOnly ? ' · 이번 실행에서만' : ''}`));
      row.append(copy, action('연결 해제', async () => paint(await api.invoke('ai:logout', { provider: provider.id })), 'button subtle compact', 'close'));
      return row;
    }
    const key = el('input', 'field-input ai-key');
    key.type = 'password'; key.autocomplete = 'off'; key.spellcheck = false;
    const cf = provider.id === 'cloudflare';
    key.placeholder = cf ? 'API Token 붙여 넣기' : 'API 키 붙여 넣기';
    const account = cf ? el('input', 'field-input ai-key') : null;
    if (account) { account.placeholder = 'Cloudflare Account ID (32자리)'; account.setAttribute('aria-label', 'Cloudflare Account ID'); account.spellcheck = false; account.autocomplete = 'off'; }
    key.setAttribute('aria-label', `${provider.label} API 키`);
    const errorText = el('p', 'small-muted update-error');
    errorText.setAttribute('role', 'alert');
    errorText.hidden = true;
    const login = action('연결', async () => {
      const adultConfirmed = provider.adultOnly ? await confirmAction('만 18세 이상이고 제공자 약관을 충족하나요?', '확인하고 연결',
        { detail: 'Gemini API는 미성년자가 접근할 가능성이 없는 환경에서만 사용할 수 있습니다.' }) : false;
      if (provider.adultOnly && !adultConfirmed) return;
      login.disabled = true;
      key.disabled = true;
      if (account) account.disabled = true;
      errorText.hidden = true;
      try {
        const result = await api.invoke('ai:login', { provider: provider.id, apiKey: key.value, ...(provider.adultOnly ? { adultConfirmed } : {}), ...(account ? { accountId: account.value } : {}) });
        key.value = ''; loaded.set(provider.id, result.models);
        if (!disposed) paint(result.status);
        toast(`${provider.label}에 연결했습니다.`, 'success');
      } catch (error) {
        errorText.textContent = strip(error.message);
        errorText.hidden = false;
        key.disabled = false;
        key.focus();
      } finally { key.disabled = false; if (account) account.disabled = false; updateLogin(); }
    }, 'button primary compact', 'key');
    login.disabled = true;
    const updateLogin = () => { login.disabled = !key.value.trim() || !!(account && !/^[a-f0-9]{32}$/i.test(account.value.trim())); };
    key.addEventListener('input', updateLogin); account?.addEventListener('input', updateLogin);
    key.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); login.click(); } });
    const controls = el('div', 'row-buttons'); if (account) controls.append(account); controls.append(key, login);
    if (provider.consoleUrl) controls.append(action('키 발급 페이지', () => api.invoke('ai:open-console', { provider: provider.id }), 'button subtle compact'));
    const details = el('details', 'ai-key-disclosure');
    const summary = el('summary');
    summary.append(serviceLabel(provider.id, provider.label), badge(provider));
    details.append(summary);
    if (cf) details.append(el('p', 'small-muted', '개인 계정의 Workers AI 권한이 있는 API Token을 사용하세요. 무료 할당량과 일부 모델 제한은 계정 요금제에 따릅니다.'));
    if (provider.id === 'mistral') details.append(el('p', 'small-muted', 'Mistral Free 요금제는 일반 Chat API 사용량이 없습니다. API 사용 가능한 요금제가 필요합니다.'));
    if (provider.id === 'gemini') details.append(el('p', 'small-muted', '만 18세 이상이면서 미성년자가 접근할 가능성이 없는 배포 환경에서만 사용하세요.'));
    if (provider.id === 'groq') details.append(el('p', 'small-muted', 'GroqCloud의 이용 자격(만 18세 이상)과 계정별 무료 한도를 확인하세요.'));
    details.append(controls, errorText);
    return details;
  }

  // ---- local AI: ClassTime's own Ollama runtime, separate from any Ollama the person already installed ----
  function paintLocal() {
    const local = status?.local, provider = providersOf('ollama');
    localHost.replaceChildren();
    if (!local) {
      localHost.append(el('p', 'small-muted', '이 실행에서는 내장 로컬 AI를 관리할 수 없습니다.'));
      return;
    }
    const head = el('div', 'settings-row-text');
    head.append(serviceLabel('ollama', 'Ollama (로컬 AI)'), badge(local.source === 'external'
      ? { free: 'school', freeLabel: '학교 서버' } : provider || { free: 'local', freeLabel: '로컬 · 무료' }),
      el('span', 'settings-row-hint', local.error
        ? `문제가 있습니다: ${local.error}`
        : local.source === 'external'
          ? `학교·교사 PC의 AI 서버에 연결합니다: ${local.baseURL}`
          : local.running ? `실행 중 · 버전 ${local.version}` : local.installed ? `설치됨 · 버전 ${local.version} · 실행 중지` : '아직 설치하지 않았습니다. 내 PC에서 무료로 AI를 실행합니다.'));
    const buttons = el('div', 'row-buttons');
    if (!local.supported && local.source !== 'external') {
      head.append(el('span', 'settings-row-hint', '내장 설치는 Windows x64에서 지원합니다. 다른 운영체제에서는 Ollama를 직접 설치하고 아래 서버 주소로 연결하세요.'));
    }
    if (local.source !== 'external' && local.supported) {
      if (!local.installed) {
        buttons.append(action(busyLocal ? '설치 중…' : '로컬 AI 설치', () => { localProgress = { type: 'runtime-download' }; return localAction(() => api.invoke('ai:local-install')); }, 'button primary compact', 'download'));
      } else if (!local.running) {
        buttons.append(action('시작', () => localAction(() => api.invoke('ai:local-start')), 'button primary compact', 'play'));
      } else {
        buttons.append(action('종료', () => localAction(() => api.invoke('ai:local-stop')), 'button subtle compact', 'stop'));
      }
    }
    buttons.append(action('새로 고침', () => localAction(() => api.invoke('ai:local-status')), 'button subtle compact', 'refresh'));
    for (const button of buttons.children) button.disabled = busyLocal;
    const runtime = el('div', 'settings-row ai-local-runtime');
    runtime.append(head, buttons);
    localHost.append(runtime);

    localProgressHost = el('div', 'ai-local-progress');
    localHost.append(localProgressHost);
    paintLocalProgress();

    // models: download / delete
    if (local.installed || local.source === 'external') {
      const installed = new Set((local.models || []).map(item => item.id));
      const choices = provider?.models || [];
      const select = el('select', 'field-input'), available = choices.filter(([id]) => !installed.has(id));
      select.setAttribute('aria-label', '다운로드할 로컬 모델');
      if (!available.length) { const option = el('option', '', installed.size ? '모든 기본 모델을 내려받았습니다' : '내려받을 모델 없음'); option.value = ''; select.append(option); }
      for (const [id, label] of available) { const option = el('option', '', label); option.value = id; select.append(option); }
      if (available.some(([id]) => id === localTarget)) select.value = localTarget;
      select.addEventListener('change', () => { localTarget = select.value; });
      const download = action('모델 다운로드', async () => {
        if (!select.value) return;
        const model = select.value;
        localProgress = { type: 'model-pull', model, percent: 0 };
        await localAction(() => api.invoke('ai:local-pull', { model }));
      }, 'button primary compact', 'download');
      download.disabled = !select.value || busyLocal;
      select.disabled = busyLocal;
      const line = el('div', 'settings-row ai-local-models');
      const text = el('span', 'settings-row-text');
      text.append(el('span', 'settings-row-label', '모델'), el('span', 'settings-row-hint', `${installed.size}개 설치됨 · 모델 크기 합계 ${formatBytes((local.models || []).reduce((sum, item) => sum + item.size, 0))}`));
      line.append(text);
      if (local.source !== 'external' && available.length) {
        const controls = el('div', 'row-buttons');
        controls.append(select, download);
        line.append(controls);
      }
      localHost.append(line);
      for (const model of local.models || []) {
        const row = el('div', 'settings-row ai-local-model');
        const copy = el('span', 'settings-row-text');
        copy.append(el('span', 'settings-row-label', model.id), el('span', 'settings-row-hint', `${formatBytes(model.size)}${model.family ? ` · ${model.family}` : ''}`));
        row.append(copy);
        const remove = action('삭제', async () => {
          const ok = await confirmAction(`${model.id} 모델을 삭제할까요?`, '삭제', { detail: '다시 쓰려면 모델을 새로 내려받아야 합니다.', warning: true }).catch(() => false);
          if (ok) await localAction(() => api.invoke('ai:local-remove', { model: model.id }));
        }, 'button subtle compact', 'trash');
        remove.disabled = busyLocal;
        if (local.source !== 'external') row.append(remove);
        localHost.append(row);
      }
    }

    // recommendation
    const recommend = el('div', 'settings-row ai-local-recommend');
    const recommendText = el('span', 'settings-row-text');
    recommendText.append(el('span', 'settings-row-label', '내 PC에 맞는 모델 추천'));
    if (recommendation) {
      if (recommendation.model) recommendText.append(el('span', 'settings-row-label', `${recommendation.name} · ${recommendation.model}`));
      recommendText.append(el('span', 'settings-row-hint', [
        recommendation.hardware?.gpu, recommendation.reason, recommendation.speed,
        recommendation.disk == null ? '디스크 여유 확인 불가' : `디스크 여유 ${formatBytes(recommendation.disk)}`,
        recommendation.download ? `모델 약 ${formatBytes(recommendation.download)}` : ''
      ].filter(Boolean).join(' · ')));
      const installed = local.models?.some(model => model.id === recommendation.model);
      if (recommendation.model && local.installed) {
        const take = action(installed ? '기본 모델로 사용' : '다운로드 목록에서 선택', async () => {
          if (!installed) {
            localTarget = recommendation.model;
            paintLocal();
            localHost.querySelector('.ai-local-models select')?.focus();
            return;
          }
          try {
            paint(await api.invoke('ai:preferences', { provider: 'ollama', models: { ollama: recommendation.model } }));
            toast('Ollama를 기본 AI로 설정했습니다.', 'success');
          } catch (error) { onError(error); }
        }, 'button subtle compact', 'check');
        take.disabled = busyLocal;
        recommend.append(recommendText, take);
      } else recommend.append(recommendText);
    } else {
      recommendText.append(el('span', 'settings-row-hint', 'CPU, 메모리, 그래픽 메모리와 남은 디스크 공간을 확인합니다.'));
      const button = action(recommending ? 'PC 사양 확인 중…' : '추천 받기', async () => {
        recommending = true;
        paintLocal();
        try { recommendation = await api.invoke('ai:local-recommend'); }
        catch (error) { onError(error); }
        finally {
          recommending = false;
          if (!disposed && filter === 'local') paintLocal();
        }
      }, 'button subtle compact', 'sparkle');
      button.disabled = recommending || busyLocal;
      recommend.append(recommendText, button);
    }
    if (local.source !== 'external') localHost.append(recommend);

    // server address + auto start
    const server = el('div', 'settings-row ai-local-server');
    const copy = el('span', 'settings-row-text');
    copy.append(el('span', 'settings-row-label', '교사 PC·학교 AI 서버'),
      el('span', 'settings-row-hint', '내 PC에서 실행하지 않고 교사 PC나 학교 서버의 Ollama에 연결할 수 있습니다. 비우면 내장 로컬 AI를 씁니다.'));
    const input = el('input', 'field-input');
    input.placeholder = 'http://192.168.0.10:11434'; input.value = serverDraft ?? local.externalUrl ?? ''; input.spellcheck = false;
    input.setAttribute('aria-label', '교사 PC 또는 학교 AI 서버 주소');
    input.addEventListener('input', () => { serverDraft = input.value; });
    const connect = action('주소 적용', async () => {
      const next = await localAction(async () => {
        const result = await api.invoke('ai:local-server', { url: input.value.trim() });
        serverDraft = undefined;
        localProgress = null;
        return result;
      });
      if (next) toast(next.error ? '서버에 연결하지 못했습니다.' : next.source === 'external' ? 'AI 서버에 연결했습니다.' : '내 PC에서 실행하도록 설정했습니다.', next.error ? 'error' : 'success');
    }, 'button subtle compact', 'link');
    connect.disabled = input.disabled = busyLocal;
    const serverControls = el('div', 'row-buttons');
    serverControls.append(input, connect);
    server.append(copy, serverControls);
    localHost.append(server);
    const auto = el('label', 'settings-row ai-local-auto'), autoText = el('span', 'settings-row-text');
    autoText.append(el('span', 'settings-row-label', 'ClassTime을 열 때 로컬 AI 자동 시작'), el('span', 'settings-row-hint', '내장 로컬 AI를 ClassTime이 직접 시작하고, ClassTime을 닫으면 함께 종료합니다.'));
    const check = el('input', 'settings-switch'); check.type = 'checkbox'; check.disabled = busyLocal; check.checked = local.autoStart !== false;
    check.addEventListener('change', () => localAction(() => api.invoke('ai:local-server', { autoStart: check.checked })));
    auto.append(autoText, check);
    if (local.source !== 'external') localHost.append(auto);
    localHost.append(el('p', 'small-muted', '이미 설치한 Ollama는 건드리지 않습니다. ClassTime은 별도 포트·별도 모델 폴더를 쓰며, 사용자가 따로 설치한 Ollama와 모델은 그대로 남습니다.'));
  }

  function paintLocalProgress() {
    if (!localProgressHost?.isConnected) return;
    if (!localProgress) { localProgressHost.hidden = true; return; }
    localProgressHost.hidden = false;
    if (!localProgressHost.firstChild) {
      const text = el('span', 'ai-progress-text');
      const bar = el('progress', 'update-meter');
      bar.max = 100;
      bar.setAttribute('aria-label', '로컬 AI 다운로드');
      const cancel = action('다운로드 취소', async () => {
        cancel.disabled = true;
        try {
          await api.invoke(localProgress.type === 'model-pull' ? 'ai:local-cancel-pull' : 'ai:local-cancel-install');
        } catch (error) { onError(error); }
        finally { cancel.disabled = false; }
      }, 'button subtle compact', 'close');
      localProgressHost.append(text, bar, cancel);
    }
    const [text, bar, cancel] = localProgressHost.children;
    const { percent, total, completed, received, bytesPerSecond, model, done, error, type, status: stage } = localProgress;
    const transferring = !done && !error;
    const label = type === 'model-pull' ? `${model} 다운로드` : 'Ollama 설치';
    const bytes = completed || received || 0;
    text.textContent = error || (done ? `${label} 완료` : [
      label, Number.isFinite(percent) ? `${percent}%` : stage === 'extracting' ? '압축 해제 중' : '준비 중',
      total ? `${formatBytes(bytes)} / ${formatBytes(total)}` : '',
      formatSpeed(bytesPerSecond),
      total && bytesPerSecond && bytes < total ? `약 ${formatTime((total - bytes) / bytesPerSecond * 1000)} 남음` : ''
    ].filter(Boolean).join(' · '));
    bar.hidden = !transferring;
    if (Number.isFinite(percent)) bar.value = percent;
    else bar.removeAttribute('value');
    cancel.hidden = !transferring || stage === 'extracting';
  }

  async function localAction(run) {
    if (busyLocal) return;
    busyLocal = true;
    paintLocal();
    try {
      const next = await run();
      if (next) {
        status = { ...status, local: next };
        const updated = await api.invoke('ai:status');
        if (updated?.providers) status = updated;
      }
      return next;
    } catch (error) {
      if (localProgress && !localProgress.done) localProgress = { error: strip(error.message) };
      else onError(error);
    } finally {
      busyLocal = false;
      if (!disposed) paint(status);
    }
  }

  let refreshingGemini = false;
  async function refreshGeminiSettings() {
    if (refreshingGemini || disposed || !providersOf('gemini')?.loggedIn) return;
    refreshingGemini = true;
    try {
      loaded.set('gemini', await api.invoke('ai:models', { provider: 'gemini' }));
      const next = await api.invoke('ai:status');
      if (!disposed) paint(next);
    } catch (error) { if (!disposed) onError(error); }
    finally { refreshingGemini = false; }
  }
  function paintPreferences() {
    const p = status.preferences;
    const settingsContext = status.settingsContext;
    const sameContext = () => !disposed && status.settingsContext === settingsContext;
    const assertContext = () => { if (!sameContext()) throw new Error('사용자가 변경되었거나 설정이 닫혔습니다. 설정을 다시 열어 주세요.'); };
    prefs.replaceChildren(el('h4', 'settings-card-title', '기본 AI 설정'),
      el('p', 'small-muted', '모든 연결 방식에 공통으로 적용됩니다. 클리오 AI를 열 때 선택한 서비스와 모델을 먼저 사용하며 변경 즉시 저장됩니다.'));
    const service = el('select', 'field-input');
    for (const provider of [...status.providers].sort((a, b) => Number(b.loggedIn) - Number(a.loggedIn))) {
      const option = el('option', '', `${provider.label}${provider.loggedIn || provider.kind === 'local' ? '' : ' (연결 필요)'}`); option.value = provider.id; service.append(option);
    }
    const current = status.providers.find(provider => provider.id === p.provider) || status.providers[0];
    if (!current) return;
    service.value = current.id; service.setAttribute('aria-label', 'AI 서비스');
    const model = el('select', 'field-input'), custom = el('input', 'field-input');
    const choices = new Map(current.models);
    for (const id of loaded.get(current.id) || []) if (!choices.has(id)) choices.set(id, id);
    if (p.models[current.id] && !choices.has(p.models[current.id])) choices.set(p.models[current.id], p.models[current.id]);
    if (!choices.size) { const option = el('option', '', current.kind === 'oauth' ? 'ChatGPT에 연결하면 모델 목록이 표시됩니다' : current.kind === 'local' ? '로컬 AI를 설치하면 모델 목록이 표시됩니다' : '모델 없음'); option.value = ''; model.append(option); }
    for (const [id, label] of choices) { const option = el('option', '', label); option.value = id; model.append(option); }
    if (current.kind !== 'managed') {
      const other = el('option', '', '직접 입력…'); other.value = '__custom'; model.append(other);
    }
    model.value = p.models[current.id] || ''; model.setAttribute('aria-label', '모델'); custom.setAttribute('aria-label', '모델 ID');
    custom.placeholder = '모델 ID'; custom.hidden = true; custom.spellcheck = false;
    const effort = el('select', 'field-input');
    for (const [id, label] of status.efforts) { const option = el('option', '', label); option.value = id; effort.append(option); }
    effort.value = p.effort; effort.setAttribute('aria-label', '노력 레벨');
    effort.disabled = current.id === 'openrouter' || current.kind === 'managed';

    const apply = async change => {
      try { assertContext(); const next = await api.invoke('ai:preferences', { ...change, settingsContext }); if (sameContext()) { paint(next); toast('AI 설정을 저장했습니다.', 'success'); } }
      catch (error) { onError(error); paintPreferences(); }
    };
    service.addEventListener('change', async () => {
      const id = service.value;
      await apply({ provider: id });
      if (id === 'gemini' && status.preferences.provider === id && providersOf(id)?.loggedIn) await refreshGeminiSettings();
    });
    model.addEventListener('change', () => {
      if (model.value === '__custom') { custom.hidden = false; custom.focus(); return; }
      if (model.value) apply({ models: { [current.id]: model.value } });
    });
    custom.addEventListener('change', () => { if (custom.value.trim()) apply({ models: { [current.id]: custom.value.trim() } }); });
    effort.addEventListener('change', () => apply({ effort: effort.value }));
    const line = (label, hint, ...controls) => {
      const row = el('div', 'settings-row'), text = el('span', 'settings-row-text');
      text.append(el('span', 'settings-row-label', label)); if (hint) text.append(el('span', 'settings-row-hint', hint));
      const box = el('span', 'ai-pref-controls'); box.append(...controls);
      row.append(text, box); prefs.append(row);
    };
    const serviceControl = el('span', 'ai-service-select');
    serviceControl.append(providerIcon(current.id), service);
    line('AI 서비스', '교사와 학생이 클리오 AI에서 사용할 연결', serviceControl);
    const refresh = action('모델 목록 새로 고침', async () => {
      refresh.disabled = true;
      try {
        loaded.set(current.id, await api.invoke('ai:models', { provider: current.id }));
        paint(await api.invoke('ai:status')); toast('모델 목록을 새로 고쳤습니다.', 'success');
      } finally { refresh.disabled = false; }
    }, 'button subtle compact', 'refresh');
    refresh.disabled = !current.loggedIn && current.kind !== 'local';
    line('모델', current.kind === 'managed' ? '학교에서 설정한 모델을 사용합니다.'
      : current.id === 'openrouter' ? '무료 모델을 자동 선택하거나 모델 ID가 :free로 끝나는 모델을 고르세요.'
      : current.kind === 'oauth' ? '연결한 ChatGPT 계정에서 쓸 수 있는 모델입니다.'
        : current.kind === 'cli' ? '설치된 CLI에서 지원하는 모델 또는 CLI 기본 모델을 선택하세요.'
          : current.kind === 'local' ? '내 PC 성능에 맞는 모델을 고르세요. [로컬] 탭에서 다운로드·삭제와 추천을 볼 수 있습니다.'
            : current.id === 'gemini' ? 'Google API에서 조회한 모델입니다. 무료 할당량 및 실제 요금은 프로젝트 결제 설정을 확인하세요.'
              : '기본값은 가장 균형 잡힌 모델입니다. 빠른 모델은 답이 빠르지만 덜 정확할 수 있습니다.', model, custom, refresh);
    if (['key', 'oauth-key', 'local'].includes(current.kind)) {
      const diagnostic = el('p', 'small-muted'); diagnostic.setAttribute('role', 'status');
      const supported = current.id !== 'cloudflare';
      let testing = false;
      const runTest = async extended => {
        if (testing) return;
        testing = true; test.disabled = true; advanced.disabled = true;
        try {
          if (extended && !await confirmAction('모델 도구 호환성을 검사할까요?', '검사', {
            detail: '합성 데이터로 최대 3회의 모델 요청을 실행합니다. API 사용량 또는 비용이 발생할 수 있습니다.'
          })) return;
          assertContext();
          diagnostic.textContent = '모델에 테스트 요청을 보내고 있습니다…';
          const result = await api.invoke('ai:test-connection', { provider: current.id,
            model: model.value === '__custom' ? custom.value.trim() : model.value, settingsContext,
            ...(extended ? { diagnostic: 'native-round-trip', confirmAdditionalRequests: true } : {}) });
          if (!sameContext()) return;
          diagnostic.textContent = extended
            ? (result.diagnostic.checksPassed ? '검사 통과' : '일부 검사 실패') + ' · ' + result.model + ' · ' +
              result.diagnostic.results.map(row => (row.kind === 'structured' ? '구조화 응답' : '도구 왕복') + ': ' +
                ({ passed: '통과', failed: '실패', skipped: '생략', 'invalid-response': '응답 불일치', 'unsupported-by-adapter': '연결 방식 미지원' }[row.status] || '확인 불가') +
                (row.reason ? ' (' + ({ 'budget-limit': '추정 비용 한도', 'request-limit': '요청량 한도', 'policy-blocked': '실행 정책 제한', timeout: '응답 시간 초과', 'tool-unsupported': '도구 호출 미지원', 'invalid-output': '불완전한 응답', 'connection-or-provider': '연결 또는 공급자 오류' }[row.reason] || '원인 확인 필요') + ')' : '')).join(' / ')
            : '응답 정상 · ' + result.model + ' · ' + (result.elapsedMs / 1000).toFixed(1) + '초';
        } catch (error) { diagnostic.textContent = strip(error.message); }
        finally { testing = false; test.disabled = !current.loggedIn; advanced.disabled = !current.loggedIn || !supported; }
      };
      const test = action('실제 응답 테스트', () => runTest(false), 'button subtle compact');
      const advanced = action('도구 호환성 검사', () => runTest(true), 'button subtle compact');
      test.disabled = !current.loggedIn;
      advanced.disabled = !current.loggedIn || !supported;
      line('연결 진단', '모델 목록 조회와 실제 답변 가능 여부는 다릅니다. 합성 데이터만 사용하며 API 사용량이 발생할 수 있습니다.', test, advanced);
      prefs.append(diagnostic);
    }
    line('노력 레벨', effort.disabled ? '이 서비스는 모델의 기본 설정을 사용합니다.'
      : '높을수록 더 깊이 생각해 정확하지만 느리고 사용량이 늘어납니다. 학생 질문은 [중간]~[높음], 테스트·풀이 작성은 [높음]을 권장합니다.', effort);
    const cliAccess = el('input'); cliAccess.type = 'checkbox'; cliAccess.setAttribute('aria-label', '외부 CLI 실행 차단'); cliAccess.checked = status.cliAccess?.blocked === true;
    cliAccess.disabled = status.cliAccess?.hostBlocked === true;
    cliAccess.addEventListener('change', async () => {
      const next = cliAccess.checked;
      try {
        if (!next && !await confirmAction('외부 CLI 실행 제한을 해제할까요?', '해제', {
          detail: '외부 CLI는 이 PC의 로그인 계정과 파일 접근 권한을 사용하며 OS 수준에서 격리되지 않습니다.', warning: true
        })) { cliAccess.checked = true; return; }
        await apply({ disableCli: next });
      } catch (error) { cliAccess.checked = !next; onError(error); }
    });
    line('외부 CLI 실행 차단', status.cliAccess?.hostBlocked ? '호스트 정책에 의해 차단되었으며 설정에서 해제할 수 없습니다.'
      : '공용 PC 등에서 외부 CLI를 사용하지 않으려면 활성화하세요. 실행 중인 요청을 취소하는 기능은 아닙니다.', cliAccess);
    prefs.append(renderCostSettings({ status, apply: async change => {
      assertContext();
      const next = await api.invoke('ai:preferences', { ...change, settingsContext });
      assertContext();
      if (next.settingsContext !== settingsContext) throw new Error('사용자가 변경되었습니다. 설정을 다시 열어 주세요.');
      paint(next);
    }, refresh: async () => {
      assertContext();
      const next = await api.invoke('ai:status');
      assertContext();
      if (next.settingsContext !== settingsContext) throw new Error('사용자가 변경되었습니다. 설정을 다시 열어 주세요.');
      return next;
    }, onError }));
    prefs.append(el('p', 'small-muted', role === 'student'
      ? '선생님은 AI 질문을 허용할지만 정하고, 어떤 AI·모델을 쓸지는 내가 고릅니다. [AI에게 질문] 창에서도 바꿀 수 있고, 마지막으로 고른 것을 기억합니다.'
      : 'AI·모델·노력 레벨은 문제에 저장되지 않는 나만의 설정입니다. 클리오 AI에서도 쓸 때마다 바꿀 수 있고, 마지막으로 고른 것을 기억합니다. 학생은 자기 계정으로 각자 고릅니다.'));
  }

  // Progress from the main process (runtime download, model pull) and runtime state changes.
  let disposed = false;
  const stopProgress = api.onAiLocalProgress?.(payload => { if (!disposed) { localProgress = payload; if (filter === 'local') paintLocalProgress(); } }) || (() => {});
  const stopState = api.onAiLocalState?.(payload => { if (!disposed) { if (status) { status = { ...status, local: payload }; if (!busyLocal && filter === 'local') paintLocal(); } } }) || (() => {});

  api.invoke('ai:status').then(next => { if (!disposed) { paint(next); if (next.preferences.provider === 'gemini') void refreshGeminiSettings(); } }).catch(error => { if (!disposed) accounts.replaceChildren(el('p', 'warning-note', strip(error.message))); });
  return () => { disposed = true; stopProgress(); stopState(); };
}

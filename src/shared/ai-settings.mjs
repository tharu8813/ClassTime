import { api, el, action, toast, confirmAction } from './dom.mjs';

// 앱 설정 > AI 도우미 (docs/AI_ASSIST.md, docs/AI_UPDATE_ROADMAP.md): official CLI tools, account links and API keys,
// plus the local AI runtime ClassTime manages itself. Applied right away, like the runtime and storage sections.
// Credentials go straight to the main process; pages never hold a key or a token.
const strip = message => String(message || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

const CLI_SETUP = {
  'claude-code-cli': ['Claude Code CLI를 설치하세요: npm install -g @anthropic-ai/claude-code', '터미널에서 claude를 실행해 로그인한 뒤 ClassTime을 다시 엽니다.'],
  'codex-cli': ['Codex CLI를 설치하세요: npm install -g @openai/codex', '터미널에서 codex login으로 로그인한 뒤 ClassTime을 다시 엽니다.'],
  'gemini-cli': ['Gemini CLI를 설치하세요: npm install -g @google/gemini-cli', '터미널에서 gemini를 실행해 Google 계정으로 로그인한 뒤 ClassTime을 다시 엽니다.'],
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
    terms.append(el('h4', 'settings-card-title', 'AI를 쓰기 전에 (만 18세 미만 학생과 보호자 안내)'));
    terms.append(
      el('p', 'small-muted', 'AI 도우미는 선생님이 허용한 문제에서만 열립니다. 질문과 답변, 선택한 코드 일부가 내가 고른 AI 서비스로 전송되며, 서비스 제공자의 이용약관과 개인정보 처리방침이 적용됩니다.'),
      el('p', 'small-muted', '만 14세 미만은 보호자 동의가 필요하고, 만 18세 미만은 서비스별 연령 기준과 학교·보호자의 안내를 따라야 합니다. ChatGPT·Gemini·Claude 등 서비스마다 가입 연령과 무료 사용량이 다릅니다.'),
      el('p', 'small-muted', 'ClassTime은 비밀번호를 보지 않고, 질문·답변은 이 학습 파일의 기록에 남아 선생님이 확인할 수 있습니다. 무료 사용량이 끝나도 유료 모델로 자동 전환되지 않습니다. 불편하거나 걱정되는 점은 선생님이나 보호자에게 알려 주세요.'));
    host.append(terms);
  }

  const intro = el('div', 'settings-card');
  intro.append(el('h4', 'settings-card-title', 'AI 도우미란?'),
    el('p', 'small-muted', role === 'student'
      ? '선생님이 허용한 문제에서 [AI에게 질문] 창으로 막힌 부분을 물어볼 수 있습니다. AI는 정답이나 풀이 코드를 알려 주지 않고 스스로 풀 수 있게 도와줍니다. AI는 틀릴 수 있으니 답을 그대로 믿지 말고 직접 확인하세요.'
      : '문제 작성 화면의 [AI 작성 도우미]에서 문제 설명·힌트·예제·시작 코드·테스트를 제안받습니다. 문제마다 [학생 AI 질문 허용]을 켜면 학생이 그 문제에서만 AI 튜터에게 질문할 수 있습니다.'),
    el('p', 'small-muted', 'AI를 쓸 때만 인터넷에 연결하며, 문제 내용과 (학생은) 작성 중인 코드가 선택한 AI 서비스로 전송됩니다. 코드 실행과 채점은 계속 오프라인입니다.'));

  const tabs = el('div', 'ai-tabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'AI 연결 방식');
  const accounts = el('div', 'settings-card'), prefs = el('div', 'settings-card');
  const localHost = el('div', 'ai-local-host');
  host.append(intro, tabs, accounts, prefs);
  const loaded = new Map();
  let status = null, signingIn = false, connectingRouter = false, filter = 'all';
  let localProgress = null, recommendation = null, busyLocal = false;

  const categories = () => status?.categories || [['all', '전체'], ['cli', 'CLI'], ['account', '계정 연동'], ['key', 'API 키'], ['local', '로컬']];
  const providersOf = id => status?.providers?.find(provider => provider.id === id) || null;
  const paintTabs = () => {
    tabs.replaceChildren();
    for (const [id, label] of categories()) {
      const button = action(label, () => { filter = id; paintTabs(); paint(status); }, `ai-tab${filter === id ? ' active' : ''}`);
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', filter === id ? 'true' : 'false');
      tabs.append(button);
    }
  };
  const matches = provider => filter === 'all' || provider.category === filter;

  const paint = next => {
    status = next;
    paintTabs();
    accounts.replaceChildren(el('h4', 'settings-card-title', role === 'student' ? '내 AI 계정 연결' : 'AI 계정 연결'));
    if (!status.owner) {
      accounts.append(el('p', 'warning-note', '수업 파일을 열고 내 이름·비밀번호로 로그인한 뒤 AI를 연결할 수 있습니다. 연결 정보는 해당 학생 프로필에 저장됩니다. CLI·로컬 AI는 이 PC에 설치된 것을 함께 사용합니다.'));
      localHost.remove();
      prefs.replaceChildren(); return;
    }
    if (!status.protectedStore && status.providers.some(provider => ['key', 'oauth', 'oauth-key'].includes(provider.kind))) {
      accounts.append(el('p', 'warning-note', '이 PC에서 운영체제 보호 저장소를 쓸 수 없어 API 키와 ChatGPT/OpenRouter 연결은 앱을 닫을 때까지만 유지됩니다.'));
    }
    for (const provider of status.providers) {
      if (!matches(provider)) continue;
      if (provider.kind === 'local') continue;
      if (provider.id === 'openrouter') accounts.append(withCategory(openrouterRow(provider), provider));
      else if (provider.kind === 'managed') accounts.append(withCategory(managedRow(provider), provider));
      else if (provider.kind === 'cli') accounts.append(withCategory(cliRow(provider), provider));
      else if (provider.kind === 'oauth') accounts.append(withCategory(chatgptRow(provider), provider));
      else accounts.append(withCategory(keyRow(provider), provider));
    }
    if (status.local && (filter === 'all' || filter === 'local')) {
      accounts.append(localHost);
      paintLocal();
    } else localHost.remove();
    accounts.append(el('p', 'small-muted', 'API 키와 ChatGPT 토큰은 운영체제 보호 저장소(Windows DPAPI)로 암호화해 저장하며 수업·제출 파일에는 들어가지 않습니다. CLI 인증 정보는 각 CLI가, 로컬 AI 모델은 이 PC의 ClassTime 폴더가 관리합니다. ChatGPT는 OpenAI 공식 로그인 창에서 로그인하므로 ClassTime은 비밀번호를 보지 않습니다.'),
      el('p', 'small-muted', '각 서비스의 이용약관과 연령 기준을 지켜야 합니다. 무료 사용량이 끝나도 유료 모델로 자동 전환하지 않으며, 유료 API는 사용자가 직접 키를 연결할 때만 씁니다.'));
    paintPreferences();
  };

  function withCategory(node, provider) {
    node.dataset.category = provider.category;
    return node;
  }
  function badge(provider) {
    return el('span', `ai-free-badge ${provider.free || 'paid'}`, provider.freeLabel || '');
  }

  // ---- Sign in with ChatGPT (OpenAI's UI guidelines: "Continue with ChatGPT", plan-usage disclosure, Manage usage) ----
  function chatgptRow(provider) {
    const row = el('div', 'settings-row ai-account ai-chatgpt'), copy = el('div', 'settings-row-text');
    copy.append(el('span', 'settings-row-label', 'ChatGPT 요금제 사용 (Use your ChatGPT plan)'), badge(provider));
    if (provider.loggedIn) {
      copy.append(el('span', 'settings-row-hint', `연결됨 · ${provider.account.email || provider.account.name || 'ChatGPT 계정'}${provider.account.thisRunOnly ? ' · 이번 실행에서만' : ''}`),
        el('span', 'ai-plan-badge', 'Using ChatGPT plan · ChatGPT 요금제 사용 중'));
      const buttons = el('div', 'row-buttons');
      buttons.append(action('Manage usage', () => api.invoke('ai:open-usage'), 'button subtle compact', 'chart'),
        action('연결 해제', async () => paint(await api.invoke('ai:logout', { provider: provider.id })), 'button subtle compact', 'close'));
      row.append(copy, buttons);
      return row;
    }
    copy.append(el('span', 'settings-row-hint', 'ChatGPT Go·Plus·Pro·Business 구독자는 별도 API 키 없이 자신의 ChatGPT 요금제로 AI 도우미를 쓸 수 있습니다. 기본 브라우저에서 OpenAI 로그인 창이 열립니다.'));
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
    dialog.append(el('h2', '', 'ChatGPT 요금제로 AI 도우미를 사용합니다'),
      el('p', '', 'ClassTime의 AI 요청(교사의 작성 도우미, 학생의 AI 질문)은 이제 연결한 ChatGPT 요금제의 사용량을 씁니다. ClassTime은 별도 요금을 받지 않습니다.'),
      el('p', '', '사용량과 한도는 ChatGPT 설정의 [사용량](Manage usage)에서 확인하고 관리할 수 있습니다. ClassTime은 ChatGPT 대화 기록이나 메모리에 접근하지 않습니다.'),
      el('p', 'small-muted', '연결을 끊으려면 여기서 [연결 해제]를 누르거나 ChatGPT 설정에서 ClassTime 앱 연결을 해제하세요.'), buttons);
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
    document.body.append(dialog); dialog.showModal();
  }

  function openrouterRow(provider) {
    const row = el('div', 'settings-row ai-account'), copy = el('div', 'settings-row-text');
    const controls = el('div', 'row-buttons');
    copy.append(el('span', 'settings-row-label', provider.label), badge(provider),
      el('span', 'settings-row-hint', provider.loggedIn
        ? `연결됨 · ${provider.account.hint}${provider.account.thisRunOnly ? ' · 이번 실행에서만' : ''}`
        : '만 18세 이상 교사용입니다. 브라우저에서 로그인하고 동의하면 무료 모델을 사용할 수 있습니다.'));
    if (provider.loggedIn) {
      controls.append(action('연결 해제', async () => paint(await api.invoke('ai:logout', { provider: provider.id })), 'button subtle compact', 'close'));
    } else {
      const connect = action(connectingRouter ? '브라우저에서 로그인을 계속하세요…' : 'OpenRouter로 연결', async () => {
        connectingRouter = true; paint(status);
        try {
          const next = await api.invoke('ai:openrouter-login');
          connectingRouter = false; paint(next);
          toast('OpenRouter에 연결했습니다. 기본 AI 또는 도우미 모델 메뉴에서 선택하세요.', 'success');
        } catch (error) { connectingRouter = false; paint(status); onError(error); }
      }, 'button primary compact', 'user');
      connect.disabled = connectingRouter;
      controls.append(connect);
      if (connectingRouter) controls.append(action('취소', () => api.invoke('ai:openrouter-cancel'), 'button subtle compact', 'close'));
    }
    row.append(copy, controls);
    return row;
  }

  function managedRow(provider) {
    const row = el('div', 'settings-row-text');
    row.append(el('span', 'settings-row-label', provider.label), badge(provider),
      el('span', 'settings-row-hint', provider.loggedIn ? '학교 AI 서버에 연결됨' : '학교 관리자가 이 PC에 연결을 설정해야 합니다.'));
    return row;
  }

  function cliRow(provider) {
    const row = el('div', 'settings-row ai-account'), copy = el('div', 'settings-row-text');
    const [install, login] = CLI_SETUP[provider.id] || [`${provider.label}를 설치하세요.`, '터미널에서 로그인한 뒤 ClassTime을 다시 엽니다.'];
    copy.append(el('span', 'settings-row-label', provider.label), badge(provider),
      el('span', 'settings-row-hint', provider.loggedIn ? 'CLI가 설치되어 있습니다. 터미널에서 로그인해야 사용할 수 있으며, 해당 CLI 계정의 사용량을 씁니다.' : `${install} ${login}`));
    row.append(copy);
    return row;
  }

  function keyRow(provider) {
    const row = el('div', 'settings-row ai-account'), copy = el('div', 'settings-row-text');
    copy.append(el('span', 'settings-row-label', provider.label), badge(provider),
      el('span', 'settings-row-hint', provider.loggedIn
        ? `로그인됨 · ${provider.account?.hint || ''}${provider.account?.thisRunOnly ? ' · 이번 실행에서만' : ''}`
        : `${provider.consoleUrl ? `API 키 발급: ${provider.consoleUrl}. ` : ''}무료 할당량과 초과 사용 요금은 서비스 계정·정책에 따라 적용됩니다.`));
    row.append(copy);
    if (provider.loggedIn) {
      row.append(action('로그아웃', async () => paint(await api.invoke('ai:logout', { provider: provider.id })), 'button subtle compact', 'close'));
      return row;
    }
    const key = el('input', 'field-input ai-key');
    key.type = 'password'; key.autocomplete = 'off'; key.spellcheck = false;
    key.placeholder = `${provider.keyHint || 'API 키'}… 키 붙여 넣기`;
    key.setAttribute('aria-label', `${provider.label} API 키`);
    const login = action('로그인', async () => {
      login.disabled = true;
      try {
        const result = await api.invoke('ai:login', { provider: provider.id, apiKey: key.value });
        key.value = ''; loaded.set(provider.id, result.models);
        paint(result.status); toast(`${provider.label}에 로그인했습니다.`, 'success');
      } catch (error) { onError(error); } finally { login.disabled = false; }
    }, 'button primary compact', 'key');
    key.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); login.click(); } });
    const controls = el('div', 'row-buttons'); controls.append(key, login);
    row.append(controls);
    return row;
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
    head.append(el('span', 'settings-row-label', 'Ollama (로컬 AI)'), badge(provider || { free: 'local', freeLabel: '로컬 · 무료' }),
      el('span', 'settings-row-hint', local.error
        ? `문제가 있습니다: ${local.error}`
        : local.source === 'external'
          ? `학교·교사 PC의 AI 서버에 연결합니다: ${local.baseURL}`
          : local.running ? `실행 중 · ${local.baseURL}` : local.installed ? '설치됨 · 아직 실행하지 않았습니다.' : '아직 설치하지 않았습니다. 내 PC에서 무료로 AI를 실행합니다.'));
    const buttons = el('div', 'row-buttons');
    if (!local.supported && local.source !== 'external') {
      head.append(el('span', 'settings-row-hint', '내장 설치는 Windows x64에서 지원합니다. 다른 운영체제에서는 Ollama를 직접 설치하고 아래 서버 주소로 연결하세요.'));
    }
    if (local.source !== 'external') {
      if (!local.installed && local.supported) {
        buttons.append(action(busyLocal ? '설치 중…' : '로컬 AI 설치', () => localAction(() => api.invoke('ai:local-install')), 'button primary compact', 'download'));
      } else if (!local.running) {
        buttons.append(action('시작', () => localAction(() => api.invoke('ai:local-start')), 'button primary compact', 'play'));
      } else {
        buttons.append(action('종료', () => localAction(() => api.invoke('ai:local-stop')), 'button subtle compact', 'stop'));
      }
    }
    buttons.append(action('새로 고침', () => localAction(() => api.invoke('ai:local-status')), 'button subtle compact', 'refresh'));
    localHost.append(head, buttons);

    // progress (runtime download or model pull)
    if (localProgress) {
      const bar = el('div', 'ai-progress'), fill = el('span', 'ai-progress-fill'), text = el('span', 'ai-progress-text');
      const percent = Number(localProgress.percent);
      fill.style?.setProperty('width', `${Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0}%`);
      const label = localProgress.error ? localProgress.error
        : localProgress.done ? '완료'
          : localProgress.type === 'model-pull'
            ? `${localProgress.model || '모델'} · ${localProgress.status || '내려받는 중'} ${Number.isFinite(percent) ? `${percent}%` : ''}`
            : `로컬 AI 설치 파일 내려받는 중 ${Number.isFinite(percent) ? `${percent}%` : ''}`;
      const detail = [localProgress.total ? `${formatBytes(localProgress.completed || localProgress.received || 0)} / ${formatBytes(localProgress.total)}` : '',
        formatSpeed(localProgress.bytesPerSecond),
        localProgress.total && localProgress.bytesPerSecond ? `남은 시간 약 ${formatTime(((localProgress.total - (localProgress.completed || localProgress.received || 0)) / localProgress.bytesPerSecond) * 1000)}` : '']
        .filter(Boolean).join(' · ');
      text.textContent = `${label}${detail ? ` — ${detail}` : ''}`;
      bar.append(fill);
      const box = el('div', 'ai-progress-box'); box.append(text, bar);
      if (!localProgress.done && !localProgress.error) {
        const cancel = localProgress.type === 'model-pull' ? 'ai:local-cancel-pull' : 'ai:local-cancel-install';
        box.append(action('취소', () => api.invoke(cancel), 'button subtle compact', 'close'));
      }
      localHost.append(box);
    }

    // models: download / delete
    if (local.installed || local.source === 'external') {
      const installed = new Set((local.models || []).map(item => item.id));
      const choices = provider?.models || [];
      const select = el('select', 'field-input'), available = choices.filter(([id]) => !installed.has(id));
      if (!available.length) { const option = el('option', '', installed.size ? '모든 기본 모델을 내려받았습니다' : '내려받을 모델 없음'); option.value = ''; select.append(option); }
      for (const [id, label] of available) { const option = el('option', '', label); option.value = id; select.append(option); }
      const download = action('모델 다운로드', async () => {
        if (!select.value) return;
        localProgress = { type: 'model-pull', model: select.value, status: '시작하는 중', percent: 0 };
        paintLocal();
        await localAction(() => api.invoke('ai:local-pull', { model: select.value }));
      }, 'button primary compact', 'download');
      download.disabled = !select.value;
      const line = el('div', 'settings-row ai-local-models');
      const text = el('span', 'settings-row-text');
      text.append(el('span', 'settings-row-label', '모델'), el('span', 'settings-row-hint', `${installed.size}개 설치됨 · ${formatBytes((local.models || []).reduce((sum, item) => sum + item.size, 0))} 사용 중`));
      line.append(text, select, download);
      localHost.append(line);
      for (const model of local.models || []) {
        const row = el('div', 'settings-row ai-local-model');
        const copy = el('span', 'settings-row-text');
        copy.append(el('span', 'settings-row-label', model.id), el('span', 'settings-row-hint', `${formatBytes(model.size)}${model.family ? ` · ${model.family}` : ''}`));
        row.append(copy, action('삭제', async () => {
          const ok = await confirmAction(`${model.id} 모델을 삭제할까요?`, '삭제', { detail: '다시 쓰려면 모델을 새로 내려받아야 합니다.', warning: true }).catch(() => false);
          if (ok) await localAction(() => api.invoke('ai:local-remove', { model: model.id }));
        }, 'button subtle compact', 'trash'));
        localHost.append(row);
      }
    }

    // recommendation
    const recommend = el('div', 'settings-row ai-local-recommend');
    const recommendText = el('span', 'settings-row-text');
    recommendText.append(el('span', 'settings-row-label', '내 PC에 맞는 모델 추천'));
    if (recommendation) {
      recommendText.append(el('span', 'settings-row-hint', `${recommendation.name} · ${recommendation.model} — ${recommendation.reason} · 예상 속도: ${recommendation.speed}${recommendation.disk ? ` · 디스크 여유 ${formatBytes(recommendation.disk)}` : ''}`));
      const take = action('이 모델 선택', async () => {
        try {
          const next = await api.invoke('ai:preferences', { models: { ollama: recommendation.model } });
          paint(next); toast(`로컬 AI 기본 모델을 ${recommendation.model}로 정했습니다.`, 'success');
        } catch (error) { onError(error); }
      }, 'button subtle compact', 'check');
      recommend.append(recommendText, take);
    } else {
      recommendText.append(el('span', 'settings-row-hint', 'CPU·메모리·그래픽 메모리·디스크를 확인해 알맞은 모델과 이유를 알려 줍니다.'));
      recommend.append(recommendText, action('추천 받기', async () => {
        try { recommendation = await api.invoke('ai:local-recommend'); paintLocal(); }
        catch (error) { onError(error); }
      }, 'button subtle compact', 'sparkle'));
    }
    localHost.append(recommend);

    // server address + auto start
    const server = el('div', 'settings-row ai-local-server');
    const copy = el('span', 'settings-row-text');
    copy.append(el('span', 'settings-row-label', '교사 PC·학교 AI 서버'),
      el('span', 'settings-row-hint', '내 PC에서 실행하지 않고 교사 PC나 학교 서버의 Ollama에 연결할 수 있습니다. 비우면 내장 로컬 AI를 씁니다.'));
    const input = el('input', 'field-input');
    input.placeholder = 'http://192.168.0.10:11434'; input.value = local.externalUrl || ''; input.spellcheck = false;
    const connect = action('연결', async () => {
      try {
        const next = await api.invoke('ai:local-server', { url: input.value.trim() });
        localProgress = next.error ? { error: next.error } : null;
        paint(status); toast(next.error ? '서버에 연결하지 못했습니다.' : 'AI 서버 주소를 저장했습니다.', next.error ? 'error' : 'success');
      } catch (error) { onError(error); }
    }, 'button subtle compact', 'link');
    server.append(copy, input, connect);
    localHost.append(server);
    const auto = el('label', 'settings-row ai-local-auto'), autoText = el('span', 'settings-row-text');
    autoText.append(el('span', 'settings-row-label', 'ClassTime을 열 때 로컬 AI 자동 시작'), el('span', 'settings-row-hint', '내장 로컬 AI를 ClassTime이 직접 시작하고, ClassTime을 닫으면 함께 종료합니다.'));
    const check = el('input'); check.type = 'checkbox'; check.checked = local.autoStart !== false;
    check.addEventListener('change', () => localAction(() => api.invoke('ai:local-server', { autoStart: check.checked })));
    auto.append(autoText, check);
    localHost.append(auto);
    localHost.append(el('p', 'small-muted', '이미 설치한 Ollama는 건드리지 않습니다. ClassTime은 별도 포트·별도 모델 폴더를 쓰며, 사용자가 따로 설치한 Ollama와 모델은 그대로 남습니다.'));
  }

  async function localAction(run) {
    busyLocal = true;
    try {
      const next = await run();
      if (next) { status = { ...status, local: next }; }
      busyLocal = false;
      paint(status);
    } catch (error) { busyLocal = false; localProgress = { error: strip(error.message) }; paint(status); onError(error); }
  }

  function paintPreferences() {
    const p = status.preferences;
    prefs.replaceChildren(el('h4', 'settings-card-title', '기본으로 쓸 AI와 모델 (나만의 설정)'));
    const service = el('select', 'field-input');
    for (const provider of status.providers) {
      if (provider.kind === 'local' && !provider.loggedIn && !(status.local?.installed)) {
        // still selectable: choosing it prompts the person to install the runtime
      }
      const option = el('option', '', `${provider.label}${provider.loggedIn || provider.kind === 'local' ? '' : ' (연결 필요)'}`); option.value = provider.id; service.append(option);
    }
    service.value = p.provider;
    const current = status.providers.find(provider => provider.id === p.provider) || status.providers[0];
    const model = el('select', 'field-input'), custom = el('input', 'field-input');
    const choices = new Map(current.models);
    for (const id of loaded.get(current.id) || []) if (!choices.has(id)) choices.set(id, id);
    if (p.models[current.id] && !choices.has(p.models[current.id])) choices.set(p.models[current.id], p.models[current.id]);
    if (!choices.size) { const option = el('option', '', current.kind === 'oauth' ? 'ChatGPT에 연결하면 모델 목록이 표시됩니다' : current.kind === 'local' ? '로컬 AI를 설치하면 모델 목록이 표시됩니다' : '모델 없음'); option.value = ''; model.append(option); }
    for (const [id, label] of choices) { const option = el('option', '', label); option.value = id; model.append(option); }
    if (current.kind !== 'managed') {
      const other = el('option', '', '직접 입력…'); other.value = '__custom'; model.append(other);
    }
    model.value = p.models[current.id] || '';
    custom.placeholder = '모델 ID'; custom.hidden = true; custom.spellcheck = false;
    const effort = el('select', 'field-input');
    for (const [id, label] of status.efforts) { const option = el('option', '', label); option.value = id; effort.append(option); }
    effort.value = p.effort;
    effort.disabled = current.id === 'openrouter' || current.kind === 'managed';

    const apply = async change => {
      try { paint(await api.invoke('ai:preferences', change)); toast('AI 설정을 저장했습니다.', 'success'); }
      catch (error) { onError(error); paintPreferences(); }
    };
    service.addEventListener('change', () => apply({ provider: service.value }));
    model.addEventListener('change', () => {
      if (model.value === '__custom') { custom.hidden = false; custom.focus(); return; }
      if (model.value) apply({ models: { [current.id]: model.value } });
    });
    custom.addEventListener('change', () => { if (custom.value.trim()) apply({ models: { [current.id]: custom.value.trim() } }); });
    effort.addEventListener('change', () => apply({ effort: effort.value }));
    const line = (label, hint, ...controls) => {
      const row = el('label', 'settings-row'), text = el('span', 'settings-row-text');
      text.append(el('span', 'settings-row-label', label)); if (hint) text.append(el('span', 'settings-row-hint', hint));
      const box = el('span', 'ai-pref-controls'); box.append(...controls);
      row.append(text, box); prefs.append(row);
    };
    line('AI 서비스', '작성 도우미와 학생 AI 질문에 쓸 연결', service);
    const refresh = action('모델 목록 불러오기', async () => {
      loaded.set(current.id, await api.invoke('ai:models', { provider: current.id }));
      paint(await api.invoke('ai:status')); toast('이 계정에서 쓸 수 있는 모델을 불러왔습니다.', 'success');
    }, 'button subtle compact', 'refresh');
    refresh.disabled = !current.loggedIn && current.kind !== 'local';
    line('모델', current.kind === 'managed' ? '학교에서 설정한 모델을 사용합니다.'
      : current.id === 'openrouter' ? '무료 모델을 자동 선택하거나 모델 ID가 :free로 끝나는 모델을 고르세요.'
      : current.kind === 'oauth' ? '연결한 ChatGPT 계정에서 쓸 수 있는 모델입니다.'
        : current.kind === 'cli' ? '설치된 CLI에서 지원하는 모델 또는 CLI 기본 모델을 선택하세요.'
          : current.kind === 'local' ? '내 PC 성능에 맞는 모델을 고르세요. [로컬] 탭에서 다운로드·삭제와 추천을 볼 수 있습니다.'
            : '기본값은 가장 균형 잡힌 모델입니다. 빠른 모델은 답이 빠르지만 덜 정확할 수 있습니다.', model, custom, refresh);
    line('노력 레벨', effort.disabled ? '이 서비스는 모델의 기본 설정을 사용합니다.'
      : '높을수록 더 깊이 생각해 정확하지만 느리고 사용량이 늘어납니다. 학생 질문은 [중간]~[높음], 테스트·풀이 작성은 [높음]을 권장합니다.', effort);
    prefs.append(el('p', 'small-muted', role === 'student'
      ? '선생님은 AI 질문을 허용할지만 정하고, 어떤 AI·모델을 쓸지는 내가 고릅니다. [AI에게 질문] 창에서도 바꿀 수 있고, 마지막으로 고른 것을 기억합니다.'
      : 'AI·모델·노력 레벨은 문제에 저장되지 않는 나만의 설정입니다. 작성 도우미에서도 쓸 때마다 바꿀 수 있고, 마지막으로 고른 것을 기억합니다. 학생은 자기 계정으로 각자 고릅니다.'));
  }

  // Progress from the main process (runtime download, model pull) and runtime state changes.
  let disposed = false;
  const stopProgress = api.onAiLocalProgress?.(payload => { if (!disposed) { localProgress = payload; if (status) paintLocal(); } }) || (() => {});
  const stopState = api.onAiLocalState?.(payload => { if (!disposed) { if (status) { status = { ...status, local: payload }; paintLocal(); } } }) || (() => {});

  api.invoke('ai:status').then(next => { if (!disposed) paint(next); }).catch(error => { accounts.append(el('p', 'warning-note', strip(error.message))); });
  return () => { disposed = true; stopProgress(); stopState(); };
}

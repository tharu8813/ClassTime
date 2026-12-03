import { api, el, action, toast } from './dom.mjs';

// 앱 설정 > AI 도우미 (docs/AI_ASSIST.md): connect ChatGPT, Google AI Studio, or use installed local AI CLIs.
// Applied right away, like the runtime and storage sections. Credentials go straight to the main process.
const strip = message => String(message || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function renderAiSettings(host, { onError = error => toast(strip(error.message), 'error'), role = 'teacher' } = {}) {
  const intro = el('div', 'settings-card');
  intro.append(el('h4', 'settings-card-title', 'AI 도우미란?'),
    el('p', 'small-muted', role === 'student'
      ? '선생님이 허용한 문제에서 [AI에게 질문] 창으로 막힌 부분을 물어볼 수 있습니다. AI는 정답이나 풀이 코드를 알려 주지 않고 스스로 풀 수 있게 도와줍니다. AI는 틀릴 수 있으니 답을 그대로 믿지 말고 직접 확인하세요. 질문과 답변은 학습 기록에 남습니다.'
      : '문제 작성 화면의 [AI 작성 도우미]에서 문제 설명·힌트·예제·시작 코드·테스트를 제안받습니다. 문제마다 [학생 AI 질문 허용]을 켜면 학생이 그 문제에서만 AI 튜터에게 질문할 수 있습니다.'),
    el('p', 'small-muted', 'AI를 쓸 때만 인터넷에 연결하며, 문제 내용과 (학생은) 작성 중인 코드가 선택한 AI 서비스로 전송됩니다. 코드 실행과 채점은 계속 오프라인입니다.'));
  const accounts = el('div', 'settings-card'), prefs = el('div', 'settings-card');
  host.append(intro, accounts, prefs);
  const loaded = new Map();
  let status = null, signingIn = false, connectingRouter = false;

  const paint = next => {
    status = next;
    accounts.replaceChildren(el('h4', 'settings-card-title', role === 'student' ? '내 AI 계정 연결' : 'AI 계정 연결'));
    if (!status.owner) {
      accounts.append(el('p', 'warning-note', '수업 파일을 열고 내 이름·비밀번호로 로그인한 뒤 ChatGPT와 Google AI Studio를 연결할 수 있습니다. 연결 정보는 해당 학생 프로필에 저장됩니다. Claude Code/Codex CLI는 현재 Windows 사용자에게 공통 적용됩니다.'));
      prefs.replaceChildren(); return;
    }
    if (role === 'student') accounts.append(el('p', 'small-muted', 'Google API 키와 ChatGPT 연결은 지금 연 학습 파일의 내 프로필에만 저장됩니다. Claude Code/Codex CLI 로그인은 현재 Windows 사용자에게 공통 적용되므로 공용 PC에서는 학생이 함께 사용할 수 있습니다.'));
    if (!status.protectedStore && status.providers.some(provider => ['key', 'oauth', 'oauth-key'].includes(provider.kind))) {
      accounts.append(el('p', 'warning-note', '이 PC에서 운영체제 보호 저장소를 쓸 수 없어 Google API 키와 ChatGPT/OpenRouter 연결은 앱을 닫을 때까지만 유지됩니다.'));
    }
    for (const provider of status.providers) {
      if (provider.id === 'openrouter') accounts.append(openrouterRow(provider));
      else if (provider.kind === 'managed') {
        const row = el('div', 'settings-row-text');
        row.append(el('span', 'settings-row-label', provider.label),
          el('span', 'settings-row-hint', provider.loggedIn ? '학교 AI 서버에 연결됨' : '학교 관리자가 이 PC에 연결을 설정해야 합니다.'));
        accounts.append(row);
      }
      else if (provider.kind === 'cli') accounts.append(cliRow(provider));
      else accounts.append(provider.kind === 'oauth' ? chatgptRow(provider) : keyRow(provider));
    }
    accounts.append(el('p', 'small-muted', 'Google AI Studio API 키와 ChatGPT 토큰은 운영체제 보호 저장소(Windows DPAPI)로 암호화해 저장하며 수업·제출 파일에는 들어가지 않습니다. CLI 인증 정보는 Claude Code/Codex가 관리하며 현재 Windows 사용자에게 적용됩니다. ChatGPT는 OpenAI 공식 로그인 창에서 로그인하므로 ClassTime은 비밀번호를 보지 않습니다.'),
      el('p', 'small-muted', '각 서비스의 이용약관과 연령 기준(예: ChatGPT는 만 13세 이상, 만 18세 미만은 보호자 동의 필요)을 지켜야 합니다. 학교·보호자의 안내에 따라 사용하세요.'));
    paintPreferences();
  };

  // ---- Sign in with ChatGPT (OpenAI's UI guidelines: "Continue with ChatGPT", plan-usage disclosure, Manage usage) ----
  function chatgptRow(provider) {
    const row = el('div', 'settings-row ai-account ai-chatgpt'), copy = el('div', 'settings-row-text');
    copy.append(el('span', 'settings-row-label', 'ChatGPT 요금제 사용 (Use your ChatGPT plan)'));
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
    copy.append(el('span', 'settings-row-label', provider.label),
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

  function cliRow(provider) {
    const row = el('div', 'settings-row ai-account'), copy = el('div', 'settings-row-text');
    const setup = provider.id === 'claude-code-cli'
      ? 'Claude Code CLI를 설치하고 터미널에서 claude 명령어로 로그인한 뒤 ClassTime을 다시 여세요.'
      : 'Codex CLI를 설치하고 터미널에서 codex login으로 로그인한 뒤 ClassTime을 다시 여세요.';
    copy.append(el('span', 'settings-row-label', provider.label),
      el('span', 'settings-row-hint', provider.loggedIn ? 'CLI가 설치되어 있습니다. 터미널에서 로그인해야 사용할 수 있으며, 해당 CLI 계정의 사용량을 씁니다.' : setup));
    row.append(copy);
    return row;
  }

  function keyRow(provider) {
    const row = el('div', 'settings-row ai-account'), copy = el('div', 'settings-row-text');
    copy.append(el('span', 'settings-row-label', provider.label),
      el('span', 'settings-row-hint', provider.loggedIn
        ? `로그인됨 · ${provider.account?.hint || ''}${provider.account?.thisRunOnly ? ' · 이번 실행에서만' : ''}`
        : `Google AI Studio에서 API 키를 만드세요: ${provider.consoleUrl}. 무료 할당량과 초과 사용 요금은 Google 계정·정책에 따라 적용됩니다.`));
    row.append(copy);
    if (provider.loggedIn) {
      row.append(action('로그아웃', async () => paint(await api.invoke('ai:logout', { provider: provider.id })), 'button subtle compact', 'close'));
      return row;
    }
    const key = el('input', 'field-input ai-key');
    key.type = 'password'; key.autocomplete = 'off'; key.spellcheck = false; key.placeholder = `${provider.keyHint}… API 키 붙여 넣기`;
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

  function paintPreferences() {
    const p = status.preferences;
    prefs.replaceChildren(el('h4', 'settings-card-title', '기본으로 쓸 AI와 모델 (나만의 설정)'));
    const service = el('select', 'field-input');
    for (const provider of status.providers) { const option = el('option', '', `${provider.label}${provider.loggedIn ? '' : ' (연결 필요)'}`); option.value = provider.id; service.append(option); }
    service.value = p.provider;
    const current = status.providers.find(provider => provider.id === p.provider);
    const model = el('select', 'field-input'), custom = el('input', 'field-input');
    const choices = new Map(current.models);
    for (const id of loaded.get(current.id) || []) if (!choices.has(id)) choices.set(id, id);
    if (p.models[current.id] && !choices.has(p.models[current.id])) choices.set(p.models[current.id], p.models[current.id]);
    if (!choices.size) { const option = el('option', '', current.kind === 'oauth' ? 'ChatGPT에 연결하면 모델 목록이 표시됩니다' : '모델 없음'); option.value = ''; model.append(option); }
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
    refresh.disabled = !current.loggedIn;
    line('모델', current.kind === 'managed' ? '학교에서 설정한 모델을 사용합니다.'
      : current.id === 'openrouter' ? '무료 모델을 자동 선택하거나 모델 ID가 :free로 끝나는 모델을 고르세요.'
      : current.kind === 'oauth' ? '연결한 ChatGPT 계정에서 쓸 수 있는 모델입니다.'
        : current.kind === 'cli' ? '설치된 CLI에서 지원하는 모델 또는 CLI 기본 모델을 선택하세요.'
        : '기본값은 가장 균형 잡힌 모델입니다. 빠른 모델은 답이 빠르지만 덜 정확할 수 있습니다.', model, custom, refresh);
    line('노력 레벨', effort.disabled ? '이 서비스는 모델의 기본 설정을 사용합니다.'
      : '높을수록 더 깊이 생각해 정확하지만 느리고 사용량이 늘어납니다. 학생 질문은 [중간]~[높음], 테스트·풀이 작성은 [높음]을 권장합니다.', effort);
    prefs.append(el('p', 'small-muted', role === 'student'
      ? '선생님은 AI 질문을 허용할지만 정하고, 어떤 AI·모델을 쓸지는 내가 고릅니다. [AI에게 질문] 창에서도 바꿀 수 있고, 마지막으로 고른 것을 기억합니다.'
      : 'AI·모델·노력 레벨은 문제에 저장되지 않는 나만의 설정입니다. 작성 도우미에서도 쓸 때마다 바꿀 수 있고, 마지막으로 고른 것을 기억합니다. 학생은 자기 계정으로 각자 고릅니다.'));
  }

  api.invoke('ai:status').then(paint).catch(error => { accounts.append(el('p', 'warning-note', strip(error.message))); });
}

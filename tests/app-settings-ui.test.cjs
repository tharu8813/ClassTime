'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
class Element extends EventTarget {
  constructor(tag) { super(); this.tag = tag; this.children = []; this.attributes = {}; this.dataset = {}; this.style = {}; this.isConnected = true; this.value = ''; this.textContent = ''; this.classList = { toggle: () => {} }; }
  append(...nodes) { for (const node of nodes) { node.parentElement = this; this.children.push(node); } }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  setAttribute(key, value) { this.attributes[key] = value; }
  removeAttribute(key) { delete this.attributes[key]; }
  get validity() { return { valid: this.type !== 'number' || (this.value !== '' && Number.isInteger(Number(this.value)) && Number(this.value) >= Number(this.min) && Number(this.value) <= Number(this.max)) }; }
  focus() { this.focused = true; }
  remove() { this.isConnected = false; if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(node => node !== this); }
  showModal() { this.open = true; }
  close() { this.open = false; if (!this.deferClose) this.dispatchEvent(new Event('close')); }
  all(predicate) { return [...(predicate(this) ? [this] : []), ...this.children.flatMap(node => node.all(predicate))]; }
  find(predicate) { return this.all(predicate)[0]; }
}
test('앱 설정은 입력 검증·실시간 변경 통지·프로필별 초기화와 진단·폴더 동작을 제공한다', async t => {
  const original = { window: global.window, document: global.document, localStorage: global.localStorage, confirm: global.confirm, classtimeSettingsScope: global.classtimeSettingsScope, setTimeout: global.setTimeout };
  const storage = new Map(), requests = []; let confirm = false, folderError = false;
  global.setTimeout = (fn, ms) => { const timer = original.setTimeout(fn, ms); timer.unref(); return timer; };
  t.after(() => Object.assign(global, original));
  global.window = new EventTarget(); global.window.classTime = { invoke: async (channel, payload) => {
    requests.push({ channel, payload });
    if (channel === 'settings:storage') return { userData: 'local-data', saveDirectory: null };
    if (channel === 'window:confirm') return confirm;
    if (channel === 'settings:reset-options') return require('../electron/app-reset.cjs').resetOptions;
    if (channel === 'settings:reset') return false;
    if (channel === 'settings:save-folder') { if (folderError) throw new Error('폴더 접근 실패'); return { userData: 'local-data', saveDirectory: payload?.reset ? null : 'exports' }; }
    if (channel === 'settings:diagnostics') return { version: 'test', log: '최근 오류' };
    if (channel === 'settings:check-data') return { ok: true, message: '검사 통과' };
    if (channel === 'ai:status') return {
      owner: 'student', protectedStore: true, local: null,
      categories: [['all', '전체'], ['cli', 'CLI'], ['account', '계정 연동'], ['key', 'API 키'], ['local', '로컬']],
      preferences: { provider: 'codex-cli', models: { 'codex-cli': 'default' }, effort: 'medium' },
      efforts: [['medium', '중간']],
      providers: [
        { id: 'codex-cli', label: 'Codex CLI', kind: 'cli', category: 'cli', loggedIn: true, models: [['default', '기본 모델']] },
        { id: 'cloudflare', label: 'Cloudflare Workers AI', kind: 'key', category: 'key', loggedIn: true, models: [['@cf/openai/gpt-oss-20b', 'GPT-OSS 20B']] }
      ]
    };
    if (channel === 'run:cache-size') return { bytes: 2048 };
    if (channel === 'run:cache-clear') return { bytes: 0 };
    throw new Error(channel);
  } };
  const body = new Element('body'); body.dataset.role = 'student'; const previous = new Element('button');
  global.document = { createElement: tag => new Element(tag), createElementNS: (_namespace, tag) => new Element(tag), body, documentElement: new Element('html'), activeElement: previous, getElementById: () => body };
  global.localStorage = { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) };
  global.classtimeSettingsScope = 'profile-a'; global.confirm = () => confirm;
  const { openAppSettings } = await import('../src/shared/app-settings.mjs');
  const { readIdeSettings, watchIdeSettings } = await import('../src/shared/ide-settings.mjs');
  let changed; const unsubscribe = watchIdeSettings(settings => { changed = settings; }); t.after(unsubscribe);
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const click = async (dialog, label) => { dialog.find(node => node.tag === 'button' && node.textContent === label).dispatchEvent(new Event('click')); await tick(); };
  const input = (dialog, label) => {
    const isInput = node => ['select', 'input'].includes(node.tag);
    const named = dialog.find(node => isInput(node) && node.attributes['aria-label'] === label);
    const wrapped = named ? undefined : dialog.find(node => node.tag === 'label' && node.all(child => child !== node && child.textContent === label).length);
    const control = named || wrapped?.find(isInput);
    assert.ok(control, `설정 입력을 찾을 수 없음: ${label}`);
    return control;
  };
  let dialog = openAppSettings(); await tick(); assert.equal(openAppSettings(), dialog); assert.equal(dialog.open, true);
  const search = dialog.find(node => node.attributes['aria-label'] === '설정 검색');
  search.value = '오프라인 팩'; search.dispatchEvent(new Event('input'));
  assert.equal(dialog.find(node => node.tag === 'button' && node.textContent === '실행 환경').hidden, false);
  assert.equal(dialog.find(node => node.tag === 'button' && node.textContent === '일반').hidden, true);
  search.value = '검색결과없음'; search.dispatchEvent(new Event('input'));
  assert.ok(dialog.find(node => node.textContent.includes('검색 결과가 없습니다')));
  assert.equal(openAppSettings({ focus: 'appearance' }), dialog);
  assert.equal(search.value, '');
  assert.equal(dialog.find(node => node.attributes['aria-labelledby'] === 'settings-appearance').hidden, false);
  const languageTabs = dialog.find(node => node.attributes.role === 'tablist' && node.attributes['aria-label'] === '편집 언어');
  assert.ok(languageTabs);
  assert.deepEqual(languageTabs.children.map(tab => tab.textContent), ['Java', 'Python', 'C', 'C++', 'C#']);
  const [java, python, , , csharp] = languageTabs.children;
  const panel = dialog.find(node => node.attributes.role === 'tabpanel');
  assert.equal(java.attributes['aria-selected'], 'true');
  assert.equal(java.tabIndex, 0);
  assert.equal(python.tabIndex, -1);
  assert.equal(java.attributes['aria-controls'], panel.id);
  const theme = dialog.find(node => node.attributes.role === 'radiogroup' && node.attributes['aria-label'] === '테마');
  assert.equal(theme.children[0].tabIndex, 0);
  assert.equal(theme.children[1].tabIndex, -1);
  theme.children[0].dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'ArrowRight' }));
  assert.equal(theme.children[1].focused, true);
  assert.equal(theme.children[1].attributes['aria-checked'], 'true');
  assert.ok(dialog.all(node => node.className === 'settings-font-preview').every(node => node.dataset.previewTheme === 'vs'));
  assert.equal(document.documentElement.dataset.theme, undefined, '미리보기는 저장 전에 전체 앱 테마를 바꾸지 않는다');
  const uiSize = input(dialog, '화면 글자 크기');
  assert.equal(uiSize.value, 'normal');
  uiSize.value = 'large'; uiSize.dispatchEvent(new Event('change'));
  input(dialog, '이 언어 글꼴 크기').value = '17';
  const press = (tab, key) => tab.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key }));
  press(java, 'ArrowRight');
  assert.equal(python.focused, true);
  assert.equal(python.attributes['aria-selected'], 'true');
  assert.equal(panel.attributes['aria-labelledby'], python.id);
  assert.equal(input(dialog, '이 언어 글꼴 크기').value, '');
  input(dialog, '이 언어 글꼴 크기').value = '99';
  press(python, 'End');
  assert.equal(csharp.attributes['aria-selected'], 'true');
  await click(dialog, '설정 저장');
  assert.equal(dialog.open, true);
  assert.equal(python.attributes['aria-selected'], 'true', '검증 오류가 있는 언어 탭을 다시 표시한다');
  assert.equal(input(dialog, '이 언어 글꼴 크기').focused, true);
  input(dialog, '이 언어 글꼴 크기').value = '19';
  await click(dialog, 'Java');
  assert.equal(input(dialog, '이 언어 글꼴 크기').value, '17');
  input(dialog, '글꼴 크기').value = '99'; await click(dialog, '설정 저장'); assert.equal(dialog.open, true);
  assert.ok(dialog.find(node => node.textContent.includes('10~32'))); assert.equal(storage.size, 0);
  input(dialog, '글꼴 크기').value = '20';
  input(dialog, '줄 간격').value = '0'; await click(dialog, '설정 저장'); assert.equal(dialog.open, true); assert.equal(input(dialog, '줄 간격').focused, true);
  input(dialog, '줄 간격').value = '';
  input(dialog, '제안 지연').value = ''; await click(dialog, '설정 저장'); assert.equal(dialog.open, true); assert.equal(input(dialog, '제안 지연').focused, true);
  input(dialog, '제안 지연').value = '0';
  input(dialog, '코드 글꼴').value = 'consolas'; await click(dialog, '초록');
  await click(dialog, '밝게'); assert.equal(dialog.find(node => node.textContent === '밝게').attributes['aria-checked'], 'true'); input(dialog, '자동완성 제안').checked = false; input(dialog, '앱 시작 화면').value = 'recent';
  await click(dialog, '설정 저장'); assert.equal(dialog.open, false); assert.equal(previous.focused, true);
  assert.equal(readIdeSettings().fontSize, 20); assert.equal(readIdeSettings().uiTextSize, 'large'); assert.equal(global.document.documentElement.dataset.uiTextSize, 'large'); assert.equal(changed.fontFamily, 'consolas'); assert.equal(changed.completion, false);
  assert.equal(changed.languageStyles.java.fontSize, 17);
  assert.equal(changed.languageStyles.python.fontSize, 19);
  assert.equal(document.documentElement.dataset.accent, 'green'); assert.equal(document.documentElement.dataset.theme, 'light');
  assert.equal(storage.has('classtime.ide.profile-b'), false);
  dialog = openAppSettings(); await tick();
  await click(dialog, '클리오 AI');
  const aiSection = dialog.find(node => node.attributes['aria-labelledby'] === 'settings-ai');
  const aiTabs = aiSection.find(node => node.attributes.role === 'tablist');
  const aiPanel = aiSection.find(node => node.attributes.role === 'tabpanel');
  const defaults = aiSection.find(node => node.className === 'settings-card ai-default-card');
  assert.deepEqual(aiTabs.children.map(tab => tab.textContent), ['CLI', '계정 연동', 'API 키', '로컬']);
  assert.ok(defaults.parentElement.children.indexOf(defaults) < defaults.parentElement.children.indexOf(aiTabs));
  assert.equal(defaults.hidden, false);
  assert.ok(aiPanel.find(node => node.textContent === 'CLI (명령줄 도구)'));
  assert.ok(aiPanel.find(node => node.textContent === 'Codex CLI'));
  const defaultService = input(aiSection, 'AI 서비스');
  assert.equal(defaultService.attributes['aria-label'], 'AI 서비스');
  assert.equal(defaultService.value, 'codex-cli');
  const defaultModel = input(defaults, '모델');
  const customModel = input(defaults, '모델 ID');
  assert.equal(defaultModel.value, 'default');
  assert.equal(customModel.hidden, true);
  assert.equal(input(defaults, '노력 레벨').value, 'medium');
  assert.equal(input(defaults, '외부 CLI 실행 차단').type, 'checkbox');
  defaultModel.value = '__custom';
  defaultModel.dispatchEvent(new Event('change'));
  assert.equal(customModel.hidden, false);
  assert.equal(customModel.focused, true);
  defaultModel.value = 'default';
  press(aiTabs.children[0], 'ArrowRight');
  assert.equal(aiTabs.children[1].focused, true);
  assert.equal(aiPanel.attributes['aria-labelledby'], aiTabs.children[1].id);
  assert.ok(aiPanel.find(node => node.textContent === '계정 연동 AI'));
  assert.equal(aiPanel.find(node => node.textContent === 'Cloudflare Workers AI'), undefined);
  assert.equal(aiPanel.find(node => node.textContent === 'Codex CLI'), undefined);
  await click(aiSection, 'API 키');
  assert.ok(aiPanel.find(node => node.textContent === 'API 키 AI'));
  assert.ok(aiPanel.find(node => node.textContent === 'Cloudflare Workers AI'));
  await click(aiSection, '로컬');
  assert.ok(aiPanel.find(node => node.textContent === '로컬 AI (Ollama)'));
  assert.equal(defaults.hidden, false);
  assert.equal(input(aiSection, 'AI 서비스'), defaultService, '탭을 바꾸어도 기본 설정 컨트롤을 유지한다');
  assert.equal(input(defaults, '모델'), defaultModel, '탭 전환 중 모델 선택 컨트롤도 유지한다');
  assert.equal(dialog.find(node => node.attributes['aria-labelledby'] === 'settings-ai').hidden, false);
  assert.equal(dialog.find(node => node.attributes['aria-labelledby'] === 'settings-update').hidden, true);
  assert.equal(dialog.find(node => node.className === 'settings-footer').hidden, true, '즉시 적용되는 섹션은 저장 버튼을 표시하지 않는다');
  await click(dialog, '저장 위치');
  assert.equal(dialog.find(node => node.attributes['aria-labelledby'] === 'settings-storage').focused, true);
  assert.ok(dialog.find(node => node.textContent === '빌드 캐시 2.0 KB'));
  await click(dialog, '빌드 캐시 비우기'); assert.ok(dialog.find(node => node.textContent === '빌드 캐시 0 B'));
  await click(dialog, '실행 환경·오류 로그 확인'); assert.ok(dialog.find(node => node.tag === 'pre' && node.className.includes('settings-diagnostic')).textContent.includes('최근 오류'));
  await click(dialog, '데이터 무결성 검사'); assert.equal(dialog.find(node => node.tag === 'pre' && node.className.includes('settings-diagnostic')).textContent, '검사 통과');
  folderError = true; await click(dialog, '기본 내보내기 폴더 선택'); assert.ok(dialog.find(node => node.textContent === '폴더 접근 실패'));
  folderError = false; await click(dialog, '내보내기 폴더 기본값 복원'); assert.deepEqual(requests.at(-1), { channel: 'settings:save-folder', payload: { reset: true } });
  const historyReset = dialog.find(node => node.attributes['aria-label'] === '최근에 연 파일 초기화');
  historyReset.dispatchEvent(new Event('click')); await tick();
  assert.deepEqual(requests.at(-1), { channel: 'settings:reset', payload: 'history' });
  await click(dialog, '완전 초기화');
  assert.deepEqual(requests.at(-1), { channel: 'settings:reset', payload: 'all' });
  await click(dialog, '개인 화면·편집기 설정 초기화'); assert.equal(readIdeSettings().fontSize, 20);
  confirm = true; dialog.deferClose = true; await click(dialog, '개인 화면·편집기 설정 초기화'); assert.equal(readIdeSettings().fontSize, 14); assert.equal(readIdeSettings().studentStart, 'home');
  assert.equal(dialog.isConnected, false, 'close 이벤트가 늦어져도 즉시 정리한다');
  dialog = openAppSettings(); dialog.dispatchEvent(new Event('cancel', { cancelable: true })); assert.equal(dialog.isConnected, false);
  // Unsaved edits ask before closing; declining keeps the dialog open.
  confirm = false; dialog = openAppSettings(); const size = input(dialog, '글꼴 크기'); size.value = '18'; size.dispatchEvent(new Event('input'));
  const confirmationsBefore = requests.filter(request => request.channel === 'window:confirm').length;
  dialog.dispatchEvent(new Event('cancel', { cancelable: true })); assert.equal(dialog.isConnected, true);
  dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
  await tick();
  assert.equal(requests.filter(request => request.channel === 'window:confirm').length, confirmationsBefore + 1, '확인 응답 전 반복 요청은 한 번만 전달한다');
  assert.equal(dialog.isConnected, true, '폐기 거절 후에도 설정 창을 유지한다');
  assert.ok(dialog.find(node => node.textContent === '저장하지 않은 변경 사항이 있습니다.'));
  confirm = true; dialog.dispatchEvent(new Event('cancel', { cancelable: true })); await tick(); assert.equal(dialog.isConnected, false); assert.equal(readIdeSettings().fontSize, 14);
  assert.equal(requests.filter(request => request.channel === 'window:confirm').length, confirmationsBefore + 2, '확인 거절 후에는 새로 확인할 수 있다');
});

test('설정 검색은 한글·영문 복수 키워드와 빈 입력을 처리한다', async () => {
  const { matchesSettingsSearch } = await import('../src/shared/app-settings.mjs');
  assert.equal(matchesSettingsSearch('runtime', ' Java  오프라인 '), true);
  assert.equal(matchesSettingsSearch('appearance', 'font 모션'), true);
  assert.equal(matchesSettingsSearch('shortcuts', '오프라인'), false);
  assert.equal(matchesSettingsSearch('general', ''), true);
});

test('첫 실행 마법사는 오프라인·미설치 환경에서 설치를 강제하지 않고 개인 설정을 저장한다', async t => {
  const previous = { window: global.window, document: global.document, localStorage: global.localStorage, classtimeSettingsScope: global.classtimeSettingsScope };
  t.after(() => Object.assign(global, previous));
  const store = new Map(), calls = [];
  let failOverview = true;
  const body = new Element('body');
  global.document = { createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag), body, documentElement: new Element('html'), activeElement: null, getElementById: () => body };
  global.window = new EventTarget();
  global.window.classTime = { invoke: async (channel, payload) => {
    calls.push({ channel, payload });
    if (channel === 'settings:wizard-needed') return true;
    if (channel === 'toolchain:overview') {
      if (failOverview) throw new Error('실행 환경 조회 실패');
      return { languages: [{ label: 'Java', active: null, busy: false }, { label: 'Python', active: null, busy: false }] };
    }
    if (channel === 'settings:wizard-complete') return true;
    throw new Error(channel);
  } };
  global.localStorage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  global.classtimeSettingsScope = 'teacher';
  const { showFirstRunWizard, openStartupWizard } = await import('../src/shared/startup-wizard.mjs');
  const { readIdeSettings } = await import('../src/shared/ide-settings.mjs');
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const click = async (dialog, label) => { dialog.find(node => node.tag === 'button' && node.textContent === label).dispatchEvent(new Event('click')); await tick(); };
  const completed = showFirstRunWizard('teacher'); await tick();
  let dialog = body.find(node => node.tag === 'dialog');
  await click(dialog, '다음');
  const field = dialog.find(node => node.tag === 'label' && node.children.some(child => child.textContent === '화면 글자 크기'));
  field.children[1].value = 'large'; field.children[1].dispatchEvent(new Event('change'));
  await click(dialog, '다음');
  assert.ok(dialog.find(node => node.textContent.includes('실행 환경 상태를 확인하지 못했습니다.')));
  failOverview = false;
  await click(dialog, '실행 환경 다시 확인');
  assert.ok(dialog.find(node => node.textContent === '현재 사용 가능한 환경: 0/2'));
  assert.equal(dialog.find(node => node.textContent === '실행 환경 다시 확인').hidden, true);
  assert.ok(dialog.find(node => node.textContent === 'Java: 준비 필요'));
  assert.ok(dialog.find(node => node.textContent.includes('.ctpack')));
  await click(dialog, '다음');
  assert.ok(dialog.find(node => node.textContent.includes('새 워크스페이스')));
  await click(dialog, '설정 저장 및 시작'); await completed;
  assert.equal(readIdeSettings().uiTextSize, 'large');
  assert.equal(calls.filter(call => call.channel === 'settings:wizard-complete').length, 1);
  assert.equal(calls.some(call => call.channel === 'toolchain:install'), false);
  const existing = openStartupWizard('student'); dialog = body.find(node => node.tag === 'dialog');
  await click(dialog, '다음');
  const saved = dialog.find(node => node.tag === 'label' && node.children.some(child => child.textContent === '화면 글자 크기'));
  assert.equal(saved.children[1].value, 'large');
  await click(dialog, '닫기'); await existing;
  assert.equal(readIdeSettings().uiTextSize, 'large');
});

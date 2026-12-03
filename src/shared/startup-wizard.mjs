import { api, action, clear, el, labeled, showError } from './dom.mjs';
import { applyIdeChrome, readIdeSettings, writeIdeSettings } from './ide-settings.mjs';

const roles = {
  student: {
    name: 'ClassTime Student',
    purpose: '선생님이 보낸 수업 파일을 열고, 문제를 풀고, 결과를 파일로 제출하는 오프라인 코딩 학습 앱입니다.',
    icon: new URL('../../electron/icons/student.png', import.meta.url).href,
    screenshot: new URL('../../docs/screenshots/student.png', import.meta.url).href,
    caption: '학생 화면 예시 · 왼쪽 문제 목록, 가운데 코드 편집기, 오른쪽 문제 설명',
    startKey: 'studentStart',
    starts: [['home', '학습 공간'], ['recent', '최근 수업 이어하기']],
    guide: [
      ['수업 파일 열기', '선생님에게 받은 .classtime 파일을 엽니다. 처음 여는 수업에서 학생 정보와 비밀번호를 설정합니다.'],
      ['코드 작성과 정답 확인', '왼쪽에서 문제를 고르고 코드를 작성합니다. 실행(F5)으로 출력을 보고, 정답 확인(Ctrl+Enter)으로 테스트 결과를 확인합니다.'],
      ['제출 파일 만들기', '상단에서 .classresult 파일을 만든 뒤 선생님께 전달합니다. 완료 창의 [폴더 열기]로 파일을 찾을 수 있습니다.']
    ]
  },
  teacher: {
    name: 'ClassTime Editor',
    purpose: '코딩 수업과 채점 테스트를 만들고, 수업을 파일로 배포해 학생 제출물을 채점하는 오프라인 수업 제작 앱입니다.',
    icon: new URL('../../electron/icons/teacher.png', import.meta.url).href,
    screenshot: new URL('../../docs/screenshots/teacher.png', import.meta.url).href,
    caption: '교사 화면 예시 · 왼쪽 수업 목록, 가운데 채점 테스트, 오른쪽 위 수업 파일 만들기',
    startKey: 'teacherStart',
    starts: [['workspace', '워크스페이스'], ['gradebook', '성적 관리']],
    guide: [
      ['새 워크스페이스', '교사용 원본(.classworkspace)을 만들고 문제 설명, 시작 코드, 채점 테스트를 작성합니다.'],
      ['학생용 수업 파일 만들기', '학생 화면 미리보기에서 문제를 확인한 뒤, 워크스페이스 전체를 .classtime 파일로 만들어 학생에게 전달합니다.'],
      ['성적 관리', '교사용 원본을 연 뒤 성적 관리에서 학생의 .classresult 파일을 가져와 다시 채점하고, 성적표를 CSV로 저장합니다.']
    ]
  }
};
const stepLabels = ['프로그램 소개', '기본 설정', '사용법'];

export async function showFirstRunWizard(role) {
  if (!api.invoke) return;
  try {
    if (await api.invoke('settings:wizard-needed')) await openStartupWizard(role, { firstRun: true });
  } catch (error) { showError(error); }
}

export function openStartupWizard(role, { firstRun = false } = {}) {
  const info = roles[role];
  const previous = document.activeElement;
  const initial = readIdeSettings();
  applyIdeChrome(initial);
  const draft = { theme: initial.theme, fontSize: String(initial.fontSize), [info.startKey]: initial[info.startKey] };
  const dialog = el('dialog', 'app-settings-dialog startup-wizard');
  if (firstRun) dialog.dataset.firstRun = '';
  dialog.setAttribute('aria-labelledby', 'startup-wizard-title');
  const icon = el('img', 'startup-wizard-icon');
  icon.src = info.icon;
  icon.alt = '';
  const brand = el('div', 'startup-wizard-brand');
  brand.append(icon, el('span', '', info.name));
  const progress = el('ol', 'startup-wizard-progress');
  progress.setAttribute('aria-label', '마법사 단계');
  const steps = stepLabels.map(label => el('li', '', label));
  progress.append(...steps);
  const header = el('header', 'startup-wizard-header');
  header.append(brand, progress);
  const body = el('div', 'startup-wizard-body');
  const title = el('h2');
  title.id = 'startup-wizard-title';
  title.tabIndex = -1;
  const content = el('div', 'startup-wizard-content');
  const error = el('p', 'startup-wizard-error');
  error.setAttribute('role', 'alert');
  body.append(title, content, error);
  const footer = el('footer', 'startup-wizard-footer');
  const navigation = el('div', 'startup-wizard-navigation');
  let step = 0, saving = false;

  const leave = action(firstRun ? '건너뛰기' : '닫기', () => firstRun ? finish(false) : dialog.close(), 'button subtle');
  const back = action('이전', () => goTo(step - 1), 'button subtle');
  const next = action('다음', () => step === steps.length - 1 ? finish(true) : goTo(step + 1), 'button primary');
  navigation.append(back, next);
  footer.append(leave, navigation);
  dialog.append(header, body, footer);

  function select(label, key, options) {
    const row = el('label', 'field');
    const input = el('select', 'field-input');
    for (const [value, name] of options) {
      const option = el('option', '', name);
      option.value = value;
      input.append(option);
    }
    input.value = draft[key];
    input.addEventListener('change', () => { draft[key] = input.value; });
    row.append(el('span', 'field-label', label), input);
    return { row, input };
  }

  function screenshot() {
    const figure = el('figure', 'startup-wizard-figure');
    const image = el('img');
    image.src = info.screenshot;
    image.alt = '';
    figure.append(image, el('figcaption', 'small-muted', info.caption));
    return figure;
  }

  function preferences() {
    const fields = el('div', 'startup-wizard-fields');
    const theme = select('화면 테마', 'theme', [['vs-dark', '어둡게'], ['vs', '밝게'], ['hc-black', '고대비']]);
    const size = labeled('코드 글꼴 크기 (10~32)', draft.fontSize);
    Object.assign(size.input, { type: 'number', min: '10', max: '32', step: '1', required: true });
    const start = select('앱 시작 화면', info.startKey, info.starts);
    fields.append(theme.row, size.wrap, start.row);
    const preview = el('div', 'startup-wizard-preview');
    const sample = el('pre', '', 'int total = a + b;\nSystem.out.println(total);');
    preview.append(el('span', '', '편집기 미리 보기'), sample);
    const updatePreview = () => {
      draft.fontSize = size.input.value;
      preview.dataset.previewTheme = draft.theme;
      if (size.input.validity.valid) sample.style.fontSize = `${draft.fontSize}px`;
      next.disabled = !size.input.validity.valid;
      error.textContent = size.input.validity.valid ? '' : '글꼴 크기는 10~32 사이의 정수로 입력하세요.';
    };
    theme.input.addEventListener('change', updatePreview);
    size.input.addEventListener('input', updatePreview);
    content.append(fields, preview);
    updatePreview();
  }

  function goTo(index) {
    if (saving) return;
    step = index;
    clear(content);
    error.textContent = '';
    for (const [i, item] of steps.entries()) {
      if (i === step) item.setAttribute('aria-current', 'step');
      else item.removeAttribute('aria-current');
    }
    back.hidden = step === 0;
    next.disabled = false;
    next.textContent = step === steps.length - 1 ? (firstRun ? '설정 저장 및 시작' : '설정 저장 및 닫기') : '다음';
    if (step === 0) {
      title.textContent = 'ClassTime 시작 마법사';
      const intro = el('div', 'startup-wizard-intro');
      intro.append(el('p', '', info.purpose), el('p', 'small-muted', 'Java, Python, C#, C, C++를 지원합니다. 실행 환경을 준비하면 인터넷 없이 수업을 진행할 수 있습니다.'));
      content.append(intro, screenshot());
    } else if (step === 1) {
      title.textContent = '기본 설정';
      preferences();
    } else {
      title.textContent = role === 'student' ? '수업을 열고 실습하기' : '수업을 만들고 채점하기';
      const instructions = el('ol', 'startup-wizard-instructions');
      for (const [label, detail] of info.guide) {
        const item = el('li');
        item.append(el('strong', '', label), el('p', '', detail));
        instructions.append(item);
      }
      content.append(instructions, screenshot());
    }
    if (step === steps.length - 1) {
      const note = el('p', 'small-muted startup-wizard-note', '코드 실행에 필요한 도구는 앱 설정 → 실행 환경에서 설치하거나 .ctpack 파일로 가져올 수 있습니다.');
      content.append(note);
    }
    body.scrollTop = 0;
    title.focus();
  }

  async function finish(save) {
    if (saving) return;
    const nextWasDisabled = next.disabled;
    saving = leave.disabled = back.disabled = next.disabled = true;
    error.textContent = '';
    try {
      if (save) writeIdeSettings({ ...readIdeSettings(), ...draft, fontSize: Number(draft.fontSize) });
      if (firstRun) await api.invoke('settings:wizard-complete');
      dialog.close();
    } catch {
      error.textContent = '설정을 저장하지 못했습니다. 다시 시도하거나 Esc를 눌러 닫을 수 있습니다.';
      saving = leave.disabled = back.disabled = false;
      next.disabled = nextWasDisabled;
    }
  }

  return new Promise(resolve => {
    dialog.addEventListener('keydown', event => event.stopPropagation());
    dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (previous?.isConnected) previous.focus();
      resolve();
    }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
    goTo(0);
  });
}

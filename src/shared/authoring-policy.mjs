import { el, labeled } from './dom.mjs';
// What applies when neither the workspace, the lesson nor the problem sets a value. Keep in step with
// DEFAULT_SETTINGS in core/workspace.cjs; the form shows these so "비워 두기" never means an unknown value.
export const PROGRAM_DEFAULTS = Object.freeze({ attemptLimit: 10, exhaustionAction: 'practice', unlockOnExhaustion: false, partialCredit: true,
  feedback: 'basic', comparison: 'trim-lines', passPercent: 100, timeLimitMs: 10000, runCpuSeconds: 10, memoryMb: 128, mainClass: 'Main' });
// Same rule as normalizeSettings mainClass in core/workspace.cjs.
const JAVA_CLASS = /^(?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$][\w$]*$/;
/** Marks a field invalid (native validity blocks a dialog's submit) and shows the reason under it. */
export function flag(field, message) {
  field.input.setCustomValidity?.(message);
  field.input.setAttribute?.('aria-invalid', message ? 'true' : 'false');
  if (!field.warning) { if (!message) return; field.warning = el('span', 'field-warning', ''); field.warning.setAttribute?.('role', 'alert'); field.wrap.append(field.warning); }
  field.warning.textContent = message; field.warning.hidden = !message;
}
// language 'quiz': 객관식·빈칸·단답형 problems have no runtime, so only the check and score policy is shown.
export function authoringPolicy(host, target, inherited, changed, language, { live = false, advancedHost = null } = {}) {
  const fallback = { ...PROGRAM_DEFAULTS, ...inherited };
  // One note for the whole group instead of "· 빈 값은 상속" after every label; each empty field shows the value it inherits.
  host.append(el('p', 'small-muted policy-inherit-note', '비워 두면 회색으로 보이는 값(상위 설정 또는 프로그램 기본값)을 그대로 씁니다.'));
  // The normal teaching policy stays visible. Runtime and compiler tuning is opt-in.
  // Quiz problems have no runtime, so they do not get an empty advanced section.
  const advanced = language === 'quiz' || advancedHost ? null : el('details', 'policy-advanced');
  const advancedGrid = language === 'quiz' ? null : el('div', 'policy-advanced-grid');
  if (advancedHost && advancedGrid) {
    advancedHost.append(el('p', 'small-muted policy-inherit-note', '비워 두면 상위 설정 또는 프로그램 기본값을 사용합니다.'), advancedGrid);
  }
  if (advanced) {
    const summary = el('summary', 'policy-advanced-summary', '고급 설정');
    advanced.append(summary, el('p', 'small-muted policy-advanced-note', '실행 환경, 시간·메모리 제한, 출력 비교 등 세부 채점 조건을 설정합니다. 필요한 경우에만 변경하세요.'), advancedGrid);
  }
  const advancedKeys = new Set(['javaVersion', 'timeLimitMs', 'memoryMb', 'runCpuSeconds', 'comparison']);
  const destination = key => advancedKeys.has(key) && advancedGrid ? advancedGrid : host;
  const numeric = [['attemptLimit', '정답 확인 횟수', 0, 1000], ['javaVersion', 'Java 소스 버전', 8, 99],
    ['passPercent', '통과 기준 (%)', 1, 100], ['timeLimitMs', '채점 시간 제한 (ms)', 100, 60000],
    ['memoryMb', '메모리 제한 (MB)', 32, 1024], ['runCpuSeconds', '[실행] CPU 시간 제한 (초)', 1, 600]];
  for (const [key, title, min, max] of numeric) {
    if (key === 'javaVersion' && language && language !== 'java') continue;
    if (language === 'quiz' && ['timeLimitMs', 'memoryMb', 'runCpuSeconds'].includes(key)) continue;
    const field = labeled(title, target.settings[key] ?? '');
    field.input.type = 'number'; field.input.min = min; field.input.max = max; field.input.step = '1';
    field.input.placeholder = fallback[key] === undefined ? '설치된 Java 기준' : `${fallback[key]} (상속)`;
    if (key === 'runCpuSeconds') field.input.title = '학생이 [실행] 버튼으로 시작한 프로그램의 CPU 사용 시간을 제한합니다. 입력 대기 시간은 제외됩니다.';
    const valid = value => key === 'passPercent' ? Number.isFinite(value) && value > 0 && value <= 100 : Number.isInteger(value) && value >= min && value <= max;
    field.input.addEventListener(live ? 'input' : 'change', () => {
      const raw = field.input.value.trim();
      if (raw === '') { flag(field, ''); delete target.settings[key]; changed(); return; }
      const value = Number(raw);
      // The workspace refuses an out-of-range value, and with it every later autosave (code included).
      // Keep the last valid value until the field is fixed, and say why.
      if (!valid(value)) { flag(field, `${min}~${max} 사이의 ${key === 'passPercent' ? '숫자' : '정수'}를 입력하세요. 고칠 때까지 이전 값을 씁니다.`); return; }
      flag(field, ''); target.settings[key] = value; changed();
    }); destination(key).append(field.wrap);
  }
  if (!language || language === 'java') {
    const main = labeled('Java 실행 클래스', target.settings.mainClass ?? ''); main.input.placeholder = `${fallback.mainClass || 'Main'} (상속)`;
    main.input.addEventListener(live ? 'input' : 'change', () => {
      const value = main.input.value.trim();
      if (value && (value.length > 200 || !JAVA_CLASS.test(value) || value.startsWith('classtime.internal.'))) { flag(main, '패키지를 포함한 클래스 이름을 입력하세요(예: app.Main). 고칠 때까지 이전 값을 씁니다.'); return; }
      flag(main, '');
      if (value) target.settings.mainClass = value; else delete target.settings.mainClass;
      changed();
    }); advancedGrid.append(main.wrap);
  }
  for (const [key, title, options] of [
    ['exhaustionAction', '확인 소진 후', [['auto', '자동 이동'], ['manual', '수동 이동'], ['practice', '계속 연습']]],
    ['feedback', '피드백 공개', [['minimal', '최소 (통과·빌드만)'], ['basic', '기본 (테스트별 출력 차이)'], ['detailed', '상세'], ['full', '전체']]],
    ['comparison', '출력 비교', [['strict', '엄격 비교'], ['trim-lines', '줄 끝 공백 무시'], ['whitespace', '공백 구분 무시']]],
    ['partialCredit', '부분 점수', [['true', '허용'], ['false', '허용 안 함']]],
    ['unlockOnExhaustion', '소진 시 다음 문제 해제', [['true', '해제'], ['false', '유지']]]
  ]) {
    if (language === 'quiz' && key === 'comparison') continue;
    const field = el('label', 'field'); field.append(el('span', 'field-label', title)); const select = el('select', 'field-input');
    const inheritedLabel = options.find(([value]) => value === String(fallback[key]))?.[1] || '프로그램 기본값';
    for (const [value, label] of [['', `상속 (${inheritedLabel})`], ...options]) { const option = el('option', '', label); option.value = value; select.append(option); }
    select.value = target.settings[key] === undefined ? '' : String(target.settings[key]);
    select.addEventListener('change', () => { if (!select.value) delete target.settings[key]; else target.settings[key] = ['partialCredit', 'unlockOnExhaustion'].includes(key) ? select.value === 'true' : select.value; changed(); });
    field.append(select); destination(key).append(field);
  }
  if (advanced) host.append(advanced);
}

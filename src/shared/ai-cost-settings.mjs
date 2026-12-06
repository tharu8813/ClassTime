import { el, action, labeled, confirmAction, toast } from './dom.mjs';

const ELIGIBLE = new Set(['openai', 'anthropic', 'gemini', 'openrouter', 'groq', 'deepseek', 'grok', 'mistral']);
export function dollarsToMicros(value, { positive = false } = {}) {
  const source = String(value).trim();
  if (!/^\d{1,7}(?:\.\d{1,6})?$/.test(source)) throw new Error('USD 금액은 소수점 아래 6자리까지 입력하세요.');
  const [whole, fraction = ''] = source.split('.');
  const micros = Number(whole) * 1000000 + Number(fraction.padEnd(6, '0'));
  if (micros > 1000000000000 || (positive && micros === 0)) throw new Error('금액 범위를 확인하세요.');
  return micros;
}
export function microsToDollars(value) {
  if (!Number.isSafeInteger(value) || value < 0) return '';
  return (value / 1000000).toFixed(6).replace(/\.?0+$/, '') || '0';
}
export function buildCostPolicy(budget, rows, { allowUnpriced = false } = {}) {
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 100) throw new Error('모델 단가를 1~100개 등록하세요.');
  const seen = new Set();
  const rates = rows.map(row => {
    const model = String(row.model || '').trim();
    if (!ELIGIBLE.has(row.provider) || !model || model.length > 150) throw new Error('공급자와 정확한 모델 ID를 입력하세요.');
    const key = row.provider + '\0' + model;
    if (seen.has(key)) throw new Error('같은 공급자와 모델이 중복되었습니다.');
    seen.add(key);
    return { provider: row.provider, model, inputMicrosPerMillion: dollarsToMicros(row.input), outputMicrosPerMillion: dollarsToMicros(row.output) };
  });
  return { sessionBudgetMicros: dollarsToMicros(budget, { positive: true }), rates, ...(allowUnpriced ? { allowUnpriced: true } : {}) };
}

export function renderCostSettings({ status, apply, refresh, onError }) {
  const details = el('details', 'ai-help');
  const policy = status.preferences.costPolicy;
  const available = status.providers.filter(item => ELIGIBLE.has(item.id));
  const active = !!policy;
  details.append(el('summary', '', '추정 비용 제한 · ' + (active ? '사용 중' : '사용 안 함')),
    el('p', 'small-muted', '선택 기능입니다. 공급자 공식 가격표에서 확인한 USD 단가를 직접 입력하세요. 설정 전 요청은 포함되지 않으며 앱을 재시작하면 사용량이 초기화됩니다. 실제 결제 한도가 아닙니다.'),
    el('p', 'small-muted', '기본적으로 등록한 모델에만 예산을 적용합니다. 구독·CLI·로컬 모델 등 단가를 계산하지 않는 연결은 별도 사용량 정책을 따르며, 필요하면 아래에서 차단할 수 있습니다.'));
  const usage = el('p', 'settings-row-hint');
  usage.setAttribute('role', 'status');
  const showUsage = next => {
    const data = next?.costUsage;
    usage.textContent = !data ? '이번 실행의 추정 사용량 확인 불가' :
      '이번 실행 예약·보정 추정액: $' + microsToDollars(data.accountedMicros) + ' · ' + data.requests + '회' +
      (data.unpricedRequests ? ' · 비용 계산 불가 ' + data.unpricedRequests + '회' : '') +
      (data.unknown && next.preferences.costPolicy && !next.preferences.costPolicy.allowUnpriced ? ' · 단가 불명으로 후속 요청 제한' : '') +
      (next.preferences.costPolicy?.sessionBudgetMicros ? ' / 예산 $' + microsToDollars(next.preferences.costPolicy.sessionBudgetMicros) : '');
  };
  showUsage(status);
  const refreshButton = action('사용량 새로 고침', async () => {
    refreshButton.disabled = true;
    try { showUsage(await refresh()); } catch (error) { onError(error); }
    finally { refreshButton.disabled = false; }
  }, 'button subtle compact');
  details.append(usage, refreshButton);
  if (policy?.invalid) details.append(el('p', 'warning-note', '저장된 비용 정책이 올바르지 않습니다. 수정 후 저장하거나 제한을 해제하세요.'));
  const budget = labeled('이번 앱 실행 예산 (USD)', microsToDollars(policy?.sessionBudgetMicros));
  budget.input.inputMode = 'decimal';
  budget.input.placeholder = 'USD';
  details.append(budget.wrap);
  const scope = el('label', 'ai-allow'), strict = el('input');
  strict.type = 'checkbox'; strict.checked = active && policy.allowUnpriced !== true;
  scope.append(strict, el('span', '', '단가를 등록하지 않은 모델 및 별도 요금 방식도 차단'));
  details.append(scope);
  const list = el('div');
  const rows = [];
  const add = (rate = {}) => {
    if (rows.length >= 100) return;
    const row = el('fieldset', 'settings-card');
    row.append(el('legend', 'settings-row-label', '모델 단가 (USD / 100만 토큰)'));
    const provider = el('label', 'field'), providerSelect = el('select', 'field-input');
    provider.append(el('span', 'field-label', '공급자'), providerSelect);
    for (const item of available) {
      const option = el('option', '', item.label); option.value = item.id; providerSelect.append(option);
    }
    providerSelect.value = rate.provider || (available.some(item => item.id === status.preferences.provider) ? status.preferences.provider : available[0]?.id || '');
    const model = labeled('모델 ID', rate.model || status.preferences.models[providerSelect.value] || '');
    model.input.spellcheck = false;
    providerSelect.addEventListener('change', () => { model.input.value = status.preferences.models[providerSelect.value] || ''; });
    const input = labeled('입력 단가', microsToDollars(rate.inputMicrosPerMillion));
    const output = labeled('출력 단가', microsToDollars(rate.outputMicrosPerMillion));
    input.input.inputMode = output.input.inputMode = 'decimal';
    const entry = { provider: providerSelect, model: model.input, input: input.input, output: output.input };
    const remove = action('이 모델 삭제', () => { rows.splice(rows.indexOf(entry), 1); row.remove(); }, 'button subtle compact');
    row.append(provider, model.wrap, input.wrap, output.wrap, remove);
    rows.push(entry); list.append(row);
  };
  for (const rate of policy?.rates || []) add(rate);
  if (!rows.length && available.length) add();
  const addButton = action('모델 단가 추가', () => add(), 'button subtle compact');
  addButton.disabled = !available.length;
  details.append(list, addButton);
  if (!available.length) details.append(el('p', 'small-muted', '이 앱에서 추정 비용 제한을 지원하는 API 연결이 없습니다.'));
  const errorText = el('p', 'warning-note');
  errorText.hidden = true; errorText.setAttribute('role', 'alert');
  let busy = false;
  const save = action(active ? '비용 정책 저장' : '비용 제한 사용', async () => {
    if (busy) return;
    busy = true; save.disabled = true; errorText.hidden = true;
    try {
      const next = buildCostPolicy(budget.input.value, rows.map(row => Object.fromEntries(Object.entries(row).map(([key, field]) => [key, field.value]))), { allowUnpriced: !strict.checked });
      const ok = await confirmAction('추정 비용 제한을 저장할까요?', '저장', { detail: strict.checked ? '등록하지 않은 모델과 지원하지 않는 연결이 차단됩니다. 실제 청구액 제한은 제공자 콘솔에서 별도로 설정해야 합니다.' : '등록한 모델에만 예산 제한을 적용합니다. 그 외 모델은 비용 계산에서 제외되며 실제 요금이 발생할 수 있습니다.' });
      if (!ok) return;
      await apply({ costPolicy: next }); toast('비용 정책을 저장했습니다.', 'success');
    } catch (error) { errorText.textContent = error.message; errorText.hidden = false; }
    finally { busy = false; save.disabled = !available.length; }
  }, 'button primary compact');
  const buttons = el('div', 'row-buttons');
  save.disabled = !available.length;
  buttons.append(save);
  if (active) buttons.append(action('비용 제한 해제', async () => {
    if (busy) return;
    busy = true;
    try {
      if (await confirmAction('비용 제한을 해제할까요?', '해제', { detail: '추정 예산 초과 차단이 해제됩니다. 지금까지의 장부는 이번 실행 동안 유지됩니다.', warning: true })) {
        await apply({ costPolicy: null }); toast('비용 제한을 해제했습니다.', 'success');
      }
    } catch (error) { onError(error); }
    finally { busy = false; }
  }, 'button subtle compact'));
  details.append(errorText, buttons);
  return details;
}

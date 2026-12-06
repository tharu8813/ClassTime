import { bindContextMenu, menuAction, buttonMenuAction, buttonMenuActions, copyMenuAction, textMenuActions, visibleText } from './context-menu.mjs';
import { el, action, clear, normalizeStatusTone } from './dom.mjs';
import { svgIcon } from './icons.mjs';
import { crashNote } from './check-result.mjs';
import { sourcePath } from '../../core/runtime/source-location.mjs';
import { isRunEvent, isRunStarted, createRunEventCursor } from '../../core/runtime/run-event-contract.mjs';

// R3 (docs/RUNTIME_DESIGN.md §3.7): the console panel as a terminal. Output streams in as the
// program prints; the input line at the bottom sends a line on Enter (Ctrl+Z / Ctrl+D = end of
// input). "실행 구성" holds program arguments, the Java main class and "입력 파일에서 읽기".
// All built-in languages and C# Framework console projects support live stdin.
// GUI projects and preview windows keep their isolated batch execution contract.
export function createProblemRunApi(bridge, { language, preview = false, external = false, externalConsole = false, payload, batch, stopBatch }) {
  if (!preview && (!external || (language === 'csharp' && externalConsole)) && ['java', 'python', 'csharp', 'c', 'cpp'].includes(language) && typeof bridge.onRunEvent === 'function') {
    return {
      start: config => bridge.invoke('run:start', { ...payload(), config }),
      input: (runId, text) => bridge.invoke('run:input', { runId, text }),
      eof: runId => bridge.invoke('run:eof', { runId }),
      stop: runId => bridge.invoke('run:stop', { runId }),
      subscribe: callback => bridge.onRunEvent(callback)
    };
  }
  return { batch, stop: stopBatch };
}

const MAX_SOURCE_LINKS = 500;
export function stackTraceLinks(text, language, files = [], { build = false } = {}) {
  const runtime = language === 'csharp' ? /^[ \t]*at[ \t]+[^\r\n]+?[ \t]+in[ \t]+(([^ \r\n][^\r\n]*?\.cs):line[ \t]+(\d+))(?=[ \t]*\r?$)/gim
    : language === 'java' ? /^[ \t]*at[ \t]+([^\s(]+)\((([^():\r\n]+\.java):(\d+))\)/gm
    : language === 'python' ? /^[ \t]*File "([^"\r\n]+)", line (\d+)(?=,|\r?$)/gm : null;
  const compile = language === 'csharp' ? /^[ \t]*(([^\r\n]+?\.cs)\((\d+),(\d+)\)):[ \t]*(?:error|warning)\b/gim
    : language === 'java' ? /^[ \t]*(([^:\r\n]*(?::[^:\r\n]+)?\.java):(\d+)):[ \t]*(?:error|warning|오류|경고)/gm
    : ['c','cpp'].includes(language) ? /^[ \t]*(([^:\r\n]*(?::[^:\r\n]+)?\.(?:c|cpp|cc|cxx|h|hpp)):(\d+)(?::(\d+))?):[ \t]*(?:fatal error|error|warning)\b/gim
    : language === 'python' ? runtime : null;
  const pattern = build ? compile : runtime;
  if (!pattern) return [];
  const links = [];
  for (const match of text.matchAll(pattern)) {
    const java = !build && language === 'java', python = language === 'python';
    const label = java ? match[2] : python ? match[0].trim() : match[1];
    const name = java ? match[3] : python ? match[1] : match[2];
    const line = Number(java ? match[4] : python ? match[2] : match[3]);
    const column = Number(build && !python ? match[4] || 1 : 1);
    if (!Number.isSafeInteger(line) || line < 1 || !Number.isSafeInteger(column) || column < 1) continue;
    const pkg = java ? match[1].split('/').at(-1).split('.').slice(0, -2).join('/') : undefined;
    const file = sourcePath(name, files, pkg);
    if (!file) continue;
    const offset = match.index + match[0].lastIndexOf(label);
    links.push({ start: offset, end: offset + label.length, file, line, column });
    if (links.length >= MAX_SOURCE_LINKS) break;
  }
  return links;
}

const BUFFER = 1024 * 1024, KEEP = 900 * 1024;
const MAX_SPANS = 2048, KEEP_SPANS = 1800;
const MAX_EARLY_EVENTS = 500;
const outputEvent = event => ['stdout', 'stderr', 'build-output'].includes(event.type);
function tailText(text, limit) {
  if (text.length <= limit) return text;
  let start = text.length - limit;
  if (/[\uDC00-\uDFFF]/.test(text[start])) start++;
  return text.slice(start);
}
// Recognize only familiar runtime exception signatures in stderr, not stdout or compilation output.
export function runtimeErrorHint(language, stderr) {
  const text = String(stderr || '').slice(-16384);
  const signatures = {
    java: [
      [/\b(?:java\.lang\.)?(?:ArrayIndexOutOfBoundsException|IndexOutOfBoundsException)\b/, '배열이나 목록의 인덱스가 범위를 벗어났는지 확인하세요.'],
      [/\b(?:java\.lang\.)?NullPointerException\b/, '객체가 null인 상태에서 사용되었는지 확인하세요.'],
      [/\b(?:java\.lang\.)?ArithmeticException\b.*(?:\/ by zero|division by zero)/i, '나누는 값이 0인지 확인하세요.']
    ],
    csharp: [
      [/\b(?:System\.)?(?:IndexOutOfRangeException|ArgumentOutOfRangeException)\b/, '배열이나 목록의 인덱스가 범위를 벗어났는지 확인하세요.'],
      [/\b(?:System\.)?NullReferenceException\b/, '객체가 null인 상태에서 사용되었는지 확인하세요.'],
      [/\b(?:System\.)?DivideByZeroException\b/, '나누는 값이 0인지 확인하세요.']
    ],
    python: [
      [/(?:^|\n)IndexError:/, '배열이나 목록의 인덱스가 범위를 벗어났는지 확인하세요.'],
      [/(?:^|\n)ZeroDivisionError:/, '나누는 값이 0인지 확인하세요.'],
      [/(?:^|\n)NameError:/, '변수 이름의 철자와 선언 또는 대입 위치를 확인하세요.'],
      [/(?:^|\n)ModuleNotFoundError:/, '모듈 이름과 설치 여부를 확인하세요.']
    ]
  };
  return (signatures[language] || []).find(([pattern]) => pattern.test(text))?.[1] || '';
}
const REASONS = {
  normal: null,
  stopped: '실행을 중지했습니다.',
  'cpu-limit': 'CPU 시간 제한을 넘어 중지했습니다. 끝나지 않는 반복이 있는지 확인하세요.',
  'memory-limit': '메모리 제한을 넘어 중지했습니다.',
  'idle-timeout': '30분 동안 입력·출력이 없어 중지했습니다.',
  'output-limit': '출력이 너무 많아(초당 4MB 이상) 중지했습니다.',
  'build-failed': '빌드하지 못했습니다. 진단 탭이나 편집기의 빨간 줄을 확인하세요.',
  error: '실행하지 못했습니다.'
};

/**
 * @param api        { start(config) → {runId}, input(runId, text), eof(runId), stop(runId), subscribe(cb) → unsubscribe }
 * @param hooks      { beforeRun() (save first), onDiagnostics(items, { runtime }), onStatus(text, tone), language }
 */
export function createRunConsole(host, api, hooks = {}) {
  const language = hooks.language || 'java';
  const batch = typeof api.batch === 'function';
  const root = el('div', 'run-console');
  const toolbar = el('div', 'run-toolbar');
  const status = el('span', 'run-status small-muted', '실행 대기 중');
  status.setAttribute('role', 'status');
  const config = el('details', 'run-config');
  config.append(el('summary', '', '실행 구성'));
  const argsField = el('input', 'field-input code-input'); argsField.placeholder = '프로그램 인자 (공백으로 구분, 따옴표로 묶기)'; argsField.setAttribute('aria-label', '프로그램 인자');
  const mainField = el('input', 'field-input code-input'); mainField.placeholder = '메인 클래스 (비우면 자동)'; mainField.setAttribute('aria-label', '메인 클래스');
  const useFile = el('input'); useFile.type = 'checkbox'; useFile.setAttribute('aria-label', '입력 파일에서 읽기');
  const fileLabel = el('label', 'run-config-check'); fileLabel.append(useFile, el('span', '', ' 입력 파일에서 읽기 (아래 내용을 처음에 보내고 입력을 닫음)'));
  const fileText = el('textarea', 'field-input code-input run-input-file'); fileText.rows = 4; fileText.placeholder = '반복해서 넣을 테스트 입력'; fileText.hidden = true;
  useFile.addEventListener('change', () => { fileText.hidden = !useFile.checked; });
  if (batch) {
    config.open = true; fileText.hidden = false;
    fileText.setAttribute('aria-label', '표준 입력');
    fileText.placeholder = '실행 전에 표준 입력을 입력하세요.';
    config.append(el('p', 'small-muted', '이 실행 방식은 실행 전에 입력을 전달하며, 실행이 끝난 뒤 출력을 표시합니다.'), fileText);
  } else config.append(argsField, ...(language === 'java' ? [mainField] : []), fileLabel, fileText);
  const summary = el('p', 'small-muted run-error-summary'); summary.hidden = true;
  summary.setAttribute('role', 'status');
  const setSummary = text => { summary.textContent = text ? '오류 도움말 · ' + text : ''; summary.hidden = !text; };
  const output = el('div', 'run-output'); output.setAttribute('role', 'log'); output.setAttribute('aria-live', 'polite'); output.tabIndex = 0;
  const inputLine = el('div', 'run-input-line');
  const prompt = svgIcon('right', 'run-prompt');
  const input = el('input', 'run-input code-input'); input.disabled = true; input.placeholder = '실행 중일 때 입력 · Enter 전송 · Ctrl+Z 입력 끝'; input.setAttribute('aria-label', '프로그램 입력');
  if (batch) input.placeholder = '이 실행 방식은 실행 전 입력만 지원합니다.';
  inputLine.append(prompt, input);
  const runButton = action('실행', () => run(), 'button primary compact', 'play');
  const rebuildButton = action('다시 빌드 후 실행', () => run({ rebuild: true }), 'button subtle compact', 'refresh');
  const stopButton = action('중지', () => stop(), 'button subtle compact', 'stop'); stopButton.disabled = true;
  const clearButton = action('출력 지우기', () => { clear(output); size = 0; trimmed = false; setSummary(''); setFollow(true); }, 'button subtle compact', 'trash');
  runButton.title = '코드를 실행하고 출력을 이 콘솔에 표시합니다. 입력이 필요하면 아래 입력 줄에 쓰고 Enter를 누르세요.';
  rebuildButton.title = '이전 빌드 결과를 쓰지 않고 처음부터 다시 빌드한 뒤 실행합니다. 결과가 코드와 다르게 보일 때 사용하세요.';
  const followButton = action('자동 스크롤', () => setFollow(!following), 'button subtle compact');
  followButton.title = '새 출력이 들어올 때 마지막 줄로 이동';
  followButton.setAttribute('aria-pressed', 'true');
  if (batch) { runButton.title = '실행 구성에 적은 표준 입력으로 실행하고, 끝나면 출력을 표시합니다.'; rebuildButton.disabled = true; rebuildButton.title = '이 실행 방식은 별도의 다시 빌드 옵션을 지원하지 않습니다.'; }
  toolbar.append(runButton, rebuildButton, stopButton, clearButton, followButton, status);
  bindContextMenu(output, () => [...textMenuActions(output, '콘솔 출력 전체 복사'), null, ...[runButton, rebuildButton, stopButton, clearButton].map(button => buttonMenuAction(button))]);
  root.append(toolbar, config, summary, output, inputLine);
  host.append(root);

  let runId = null, size = 0, trimmed = false, running = false, starting = false, stopRequested = false, disposed = false, logTail = '';
  let sourceContext = null, eventCursor = null, stderrTail = '';
  const early = [];              // events that arrived before run:start returned the runId
  let earlySize = 0;
  const earlyTruncated = new Set();
  function rememberEarlyDrop(id) {
    earlyTruncated.add(id);
    if (earlyTruncated.size > 32) earlyTruncated.delete(earlyTruncated.values().next().value);
  }
  function queueEarly(event) {
    if (outputEvent(event) && event.data.text.length > BUFFER) {
      rememberEarlyDrop(event.runId);
      event = { ...event, data: { ...event.data, text: tailText(event.data.text, KEEP) } };
    }
    early.push(event);
    if (outputEvent(event)) earlySize += event.data.text.length;
    while (early.length > MAX_EARLY_EVENTS || earlySize > BUFFER) {
      const index = early.findIndex(outputEvent);
      const [removed] = early.splice(index < 0 ? 0 : index, 1);
      if (outputEvent(removed)) {
        earlySize -= removed.data.text.length;
        rememberEarlyDrop(removed.runId);
      }
    }
  }
  const history = []; let historyIndex = 0, historyDraft = '';

  let following = true;
  const nearBottom = () => output.scrollHeight - output.scrollTop - output.clientHeight < 40;
  function setFollow(value) {
    following = value;
    followButton.setAttribute('aria-pressed', String(value));
    followButton.textContent = value ? '자동 스크롤 켜짐' : '자동 스크롤 꺼짐';
    if (value) output.scrollTop = output.scrollHeight;
  }
  setFollow(true);
  // Hidden panels report zero geometry. Preserve the user's intent while hidden.
  output.addEventListener('scroll', () => {
    if (output.clientHeight > 0 && following && !nearBottom()) setFollow(false);
  });
  const resizeObserver = typeof globalThis.ResizeObserver === 'function' ? new globalThis.ResizeObserver(() => {
    if (following && output.clientHeight > 0) output.scrollTop = output.scrollHeight;
  }) : null;
  resizeObserver?.observe(output);
  function write(text, kind) {
    if (!text) return;
    if (hooks.onFinished && kind !== 'in') logTail = (logTail + text).slice(-16_000);
    if (kind === 'err') stderrTail = (stderrTail + text).slice(-16384);
    const stick = following;
    // Bound each DOM text span so a long single stream cannot evict its entire tail.
    const chunkLimit = 8192;
    // Avoid constructing DOM nodes for output that would immediately be discarded.
    if (text.length > BUFFER) {
      clear(output); size = 0; trimmed = true;
      text = tailText(text, KEEP);
    }
    for (let offset = 0; offset < text.length;) {
      const last = output.lastChild;
      const available = last?.dataset?.kind === kind && kind !== 'sys' ? chunkLimit - last.textContent.length : 0;
      const merge = available > 1;
      let end = Math.min(text.length, offset + (merge ? available : chunkLimit));
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]) && /[\uDC00-\uDFFF]/.test(text[end])) end--;
      const chunk = text.slice(offset, end);
      if (merge) last.textContent += chunk;
      else { const span = el('span', `run-${kind}`); span.dataset.kind = kind; span.textContent = chunk; output.append(span); }
      offset = end;
    }
    size += text.length;
    if (size > BUFFER || output.children.length > MAX_SPANS) {
      if (output.firstChild?.dataset?.kind === 'trim') output.firstChild.remove();
      while ((size > KEEP || output.children.length > KEEP_SPANS) && output.firstChild) {
        size -= output.firstChild.textContent.length;
        output.firstChild.remove();
      }
      trimmed = true;
    }
    if (trimmed && output.firstChild?.dataset?.kind !== 'trim') {
      const marker = el('span', 'run-sys', '… 앞부분 출력 일부 생략\n');
      marker.dataset.kind = 'trim'; output.prepend(marker);
    }
    if (stick) output.scrollTop = output.scrollHeight;
  }
  // Reassemble each stream independently: stdout or echoed input can arrive
  // between chunks of a single stderr/build location. Keep visible output order.
  function linkOutput() {
    if (!sourceContext?.reveal) return;
    const context = sourceContext;
    const stick = following;
    for (const kind of ['err', 'build']) {
      const spans = []; let combined = '';
      for (const span of Array.from(output.children)) {
        if (span.dataset.kind !== kind) continue;
        const text = span.textContent;
        spans.push({ span, text, start: combined.length });
        combined += text;
      }
      const links = stackTraceLinks(combined, language, context.files, { build: kind === 'build' });
      let first = 0;
      for (const { span, text, start } of spans) {
        const end = start + text.length;
        while (first < links.length && links[first].end <= start) first++;
        const parts = []; let offset = 0;
        for (let i = first; i < links.length && links[i].start < end; i++) {
          const link = links[i], from = Math.max(0, link.start - start), to = Math.min(text.length, link.end - start);
          if (to <= from) continue;
          if (from > offset) parts.push(el('span', '', text.slice(offset, from)));
          const button = el('button', 'run-source-link', text.slice(from, to));
          button.type = 'button';
          button.title = link.file + ':' + link.line + ' 코드로 이동';
          button.setAttribute('aria-label', button.title);
          button.addEventListener('click', event => {
            event.stopPropagation();
            if (disposed || globalThis.getSelection?.()?.toString()) return;
            context.reveal(link.file, link.line, link.column);
          });
          parts.push(button); offset = to;
        }
        if (!parts.length) continue;
        if (offset < text.length) parts.push(el('span', '', text.slice(offset)));
        span.textContent = '';
        span.replaceChildren(...parts);
      }
    }
    if (stick) output.scrollTop = output.scrollHeight;
  }
  const system = text => { const needsBreak = output.lastChild && !output.lastChild.textContent.endsWith('\n'); write(`${needsBreak ? '\n' : ''}${text}\n`, 'sys'); };
  let lastActive = false;
  function notifyActive(active) {
    if (lastActive === active) return;
    lastActive = active;
    hooks.onActiveChange?.(active);
  }
  function setRunning(value) {
    running = value;
    const active = value || starting || !!runId;
    stopButton.disabled = !active;
    runButton.disabled = active;
    rebuildButton.disabled = batch || active;
    for (const field of [argsField, mainField, useFile, fileText]) field.disabled = active;
    input.disabled = !value || batch || useFile.checked;
    // Do not steal focus from the code editor if startup finishes asynchronously.
    if (!input.disabled && root.contains?.(document.activeElement)) input.focus({ preventScroll: true });
    notifyActive(active);
  }
  function setStatus(text, tone = '') { status.textContent = text; status.dataset.tone = normalizeStatusTone(tone); hooks.onStatus?.(text, status.dataset.tone); }

  function handle(event) {
    if (disposed || (!starting && !runId) || !isRunEvent(event)) return;
    if (!runId) { queueEarly(event); return; }
    if (!eventCursor?.accept(event)) return; // stale, duplicate or out-of-order event
    const { type, data } = event;
    if (type === 'build-start') setStatus('빌드 중…', 'info');
    else if (type === 'build-output') write(`${data.text}\n`, 'build');
    else if (type === 'diagnostics') hooks.onDiagnostics?.(data.items || [], { runtime: false });
    else if (type === 'started') {
      if (data.cached) system('(변경 없음 · 빌드 생략)');
      if (useFile.checked) system('미리 입력한 내용을 전달하고 입력을 닫습니다.');
      setStatus(useFile.checked ? '실행 중 · 입력 파일 사용' : '실행 중', 'info'); setRunning(true);
    }
    else if (type === 'stdout') write(data.text, 'out');
    else if (type === 'stderr') write(data.text, 'err');
    else if (type === 'exit') {
      runId = null; eventCursor = null;
      setRunning(false);
      const cpu = Number.isFinite(data.cpuMs) ? ` · CPU ${(data.cpuMs / 1000).toFixed(2)}초` : '';
      const note = data.reason === 'cpu-limit' && Number.isFinite(data.cpuLimitMs)
        ? `CPU 시간 제한(${Math.round(data.cpuLimitMs / 1000)}초)을 넘어 중지했습니다. 끝나지 않는 반복이 있는지 확인하세요.` : REASONS[data.reason];
      if (data.reason === 'normal' && data.exitCode !== 0) {
        setSummary(runtimeErrorHint(language, stderrTail) || (crashNote(data.exitCode) ? '비정상 종료 원인을 확인하세요: ' + crashNote(data.exitCode) : '원본 오류 출력과 종료 코드를 확인하세요.'));
      } else if (data.reason === 'build-failed') setSummary('진단 탭 또는 원본 빌드 오류에서 문제가 발생한 줄을 확인하세요.');
      if (data.reason === 'normal' && crashNote(data.exitCode)) system(`— 비정상 종료: ${crashNote(data.exitCode)}${cpu}`);
      else if (data.reason === 'normal') system(`— 프로그램이 끝났습니다 · 종료 코드 ${data.exitCode}${cpu}`);
      else system(`— ${note || data.reason}${data.message ? ` ${data.message}` : ''}${data.exitCode !== null && data.exitCode !== undefined && !['build-failed', 'stopped', 'cpu-limit', 'idle-timeout', 'output-limit'].includes(data.reason) ? ` · 종료 코드 ${data.exitCode}` : ''}${cpu}`);
      linkOutput();
      if (data.diagnostics?.length && data.reason !== 'build-failed') hooks.onDiagnostics?.(data.diagnostics, { runtime: true });
      setStatus(data.reason === 'normal' ? `종료 코드 ${data.exitCode}${cpu}` : (data.reason === 'build-failed' ? '빌드 오류' : note || '종료'), data.reason === 'normal' && data.exitCode === 0 ? 'ok' : data.reason === 'stopped' ? 'warn' : 'err');
      hooks.onFinished?.(status.textContent, logTail);
    }
  }
  const unsubscribe = batch ? null : api.subscribe(handle);

  function parseArgs(text) {
    const args = []; const pattern = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g; let m;
    while ((m = pattern.exec(text))) args.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m[2] !== undefined ? m[2] : m[3]);
    return args;
  }
  async function run({ rebuild = false } = {}) {
    if (disposed || starting || running || runId || hooks.canRun?.() === false) return;
    starting = true; stopRequested = false;
    clear(output); size = 0; trimmed = false; early.length = 0; earlySize = 0; earlyTruncated.clear(); setFollow(true);
    logTail = ''; stderrTail = ''; setSummary(''); input.value = ''; historyIndex = history.length; historyDraft = '';
    setRunning(false);
    setStatus('시작하는 중…', 'info');
    try {
      await hooks.beforeRun?.();
      if (disposed || stopRequested) return;
      const context = hooks.sourceContext?.();
      sourceContext = context ? { ...context, files: (context.files || []).map(file => file.path ?? file) } : null;
      hooks.onDiagnostics?.([], { runtime: false });
      if (batch) {
        starting = false; setRunning(true);
        setStatus('실행 중…', 'info');
        const result = await api.batch(fileText.value);
        if (disposed) return;
        if (result.stdout) write(result.stdout, 'out');
        if (result.stderr) write(result.stderr, result.stage === 'compile' ? 'build' : 'err');
        linkOutput();
        if (result.error) system(result.error);
        if (result.canceled || stopRequested) system(REASONS.stopped);
        else if (result.timedOut) system('시간 제한을 초과했습니다.');
        else if (result.overflow) system('출력 크기 제한을 초과했습니다.');
        else if (result.memoryLimited) system(REASONS['memory-limit']);
        const failed = result.error || result.stage === 'compile' || result.exitCode !== 0 || result.timedOut || result.overflow || result.memoryLimited || result.canceled || stopRequested;
        if (failed && !stopRequested && !result.canceled && !result.timedOut && !result.overflow && !result.memoryLimited) {
          setSummary(result.stage === 'compile' ? '원본 빌드 오류에서 문제가 발생한 줄을 확인하세요.' : runtimeErrorHint(language, stderrTail) || '원본 오류 출력과 실행 결과를 확인하세요.');
        }
        if (Number.isFinite(result.exitCode)) system('종료 코드 ' + result.exitCode);
        setStatus(stopRequested || result.canceled ? '실행 중지' : failed ? '실행 실패' : '실행 완료', stopRequested || result.canceled ? 'warn' : failed ? 'err' : 'ok');
        hooks.onFinished?.(status.textContent, logTail);
        return;
      }
      const settings = { args: parseArgs(argsField.value), rebuild, ...(mainField.value.trim() ? { mainClass: mainField.value.trim() } : {}), ...(useFile.checked ? { input: fileText.value.endsWith('\n') || !fileText.value ? fileText.value : fileText.value + '\n' } : {}) };
      const started = await api.start(settings);
      if (!isRunStarted(started)) throw new Error('실행 세션 응답이 올바르지 않습니다.');
      if (disposed) { await api.stop(started.runId).catch(() => {}); return; }
      runId = started.runId;
      eventCursor = createRunEventCursor(runId);
      starting = false; setRunning(false);
      trimmed = earlyTruncated.has(runId);
      const pendingEvents = early.splice(0); earlySize = 0; earlyTruncated.clear();
      for (const event of pendingEvents) handle(event);
      if (stopRequested && runId) await api.stop(runId).catch(() => {});
    } catch (error) {
      if (disposed) return;
      system('실행하지 못했습니다: ' + String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
      setSummary('실행 환경과 원본 오류 메시지를 확인하세요.');
      setStatus('실행하지 못함', 'err');
      hooks.onFinished?.(status.textContent, logTail);
    } finally {
      starting = false;
      early.length = 0; earlySize = 0; earlyTruncated.clear();
      if (!runId && !disposed) {
        setRunning(false);
        if (stopRequested && !running && status.textContent === '시작하는 중…') setStatus('실행 중지', 'warn');
      }
    }
  }
  async function stop() {
    stopRequested = true;
    if (batch && running) await api.stop?.().catch(() => {});
    else if (runId) await api.stop(runId).catch(() => {});
  }

  input.addEventListener('keydown', async event => {
    if (!runId || !running || input.disabled || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    const activeRun = runId;
    const stillActive = () => !disposed && runId === activeRun && running;
    if (event.key === 'Enter') {
      event.preventDefault();
      const text = input.value; input.value = '';
      if (text) { history.push(text); if (history.length > 100) history.shift(); }
      historyIndex = history.length; historyDraft = '';
      write(`${text}\n`, 'in');
      try {
        const accepted = await api.input(activeRun, `${text}\n`);
        if (accepted === false && stillActive()) system('입력을 전달하지 못했습니다.');
      } catch (error) {
        if (stillActive()) system('입력을 전달하지 못했습니다: ' + (error?.message || error));
      }
    } else if ((event.key === 'z' || event.key === 'd') && event.ctrlKey) {
      event.preventDefault();
      // Disable further input immediately. An in-flight IPC reply must never close the next run.
      const text = input.value; input.value = ''; input.disabled = true;
      try {
        if (text) {
          write(text, 'in');
          const accepted = await api.input(activeRun, text);
          if (!stillActive()) return;
          if (accepted === false) throw new Error('입력을 전달하지 못했습니다.');
        }
        if (!stillActive()) return;
        system('^Z (입력 끝)');
        const accepted = await api.eof(activeRun);
        if (accepted === false && stillActive()) throw new Error('입력을 닫지 못했습니다.');
      } catch (error) {
        if (stillActive()) { system(String(error?.message || error)); input.disabled = false; }
      }
    } else if (event.key === 'ArrowUp' && history.length) {
      event.preventDefault();
      if (historyIndex === history.length) historyDraft = input.value;
      historyIndex = Math.max(0, historyIndex - 1); input.value = history[historyIndex];
    } else if (event.key === 'ArrowDown' && history.length) {
      event.preventDefault(); historyIndex = Math.min(history.length, historyIndex + 1); input.value = historyIndex === history.length ? historyDraft : history[historyIndex];
    }
  });
  output.addEventListener('click', event => { if (running && !input.disabled && !event.target?.closest?.('button, a') && !globalThis.getSelection?.()?.toString()) input.focus({ preventScroll: true }); });

  return {
    run, stop, element: root,
    get running() { return starting || running || !!runId; },
    get supportsRebuild() { return !batch; },
    get configuredInput() { return batch || useFile.checked ? fileText.value : ''; },
    dispose() { disposed = true; early.length = 0; earlySize = 0; earlyTruncated.clear(); resizeObserver?.disconnect(); notifyActive(false); unsubscribe?.(); if (batch && running) api.stop?.().catch(() => {}); else if (runId) api.stop(runId).catch(() => {}); root.remove(); }
  };
}

/** Diagnostics list for the "진단" tab; clicking an item jumps to the line. */
export function renderDiagnosticsList(host, items, reveal, { runtime = false } = {}) {
  if (!host) return;
  clear(host);
  if (!items.length) { host.append(el('p', 'small-muted', '컴파일 오류와 진단이 여기에 표시됩니다.')); return; }
  const list = el('div', 'run-diagnostics');
  for (const d of items) {
    const row = action('', () => reveal?.(d.file, d.line, d.column), `run-diagnostic ${d.severity === 'warning' ? 'warn' : 'err'}`);
    const severity = runtime ? '실행 오류' : d.severity === 'warning' ? '경고' : '오류';
    row.setAttribute('aria-label', `${severity} · ${d.file} ${d.line}줄 · ${d.message}`);
    row.append(svgIcon(d.severity === 'warning' ? 'warning' : 'error', 'run-diagnostic-icon'), el('span', 'run-diagnostic-where', `${runtime ? '실행 오류 · ' : ''}${d.file}:${d.line}${d.column > 1 ? `:${d.column}` : ''}`), el('span', 'run-diagnostic-message', d.message));
    bindContextMenu(row, () => [buttonMenuAction(row, '오류 위치로 이동'), ...textMenuActions(row, '진단 내용 복사')]);
    list.append(row);
  }
  host.append(list);
}

import { el } from './dom.mjs';
import { bindKeyboardTooltip } from './keyboard-tooltip.mjs';
import { svgIcon } from './icons.mjs';
import { renderMarkdown } from './markdown.mjs';

let editorSequence = 0;
const MAX_HISTORY = 100;

function updateValue(textarea, value, start, end) {
  textarea.value = value;
  textarea.focus();
  textarea.setSelectionRange?.(start, end);
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
}

function wrapSelection(textarea, prefix, suffix, placeholder = '텍스트') {
  const value = textarea.value || '';
  const start = Number.isInteger(textarea.selectionStart) ? textarea.selectionStart : value.length;
  const end = Number.isInteger(textarea.selectionEnd) ? textarea.selectionEnd : start;
  const selected = value.slice(start, end);
  const content = selected || placeholder;
  const next = `${value.slice(0, start)}${prefix}${content}${suffix}${value.slice(end)}`;
  const contentStart = start + prefix.length;
  updateValue(textarea, next, contentStart, contentStart + content.length);
}

function prefixLines(textarea, prefix) {
  const value = textarea.value || '';
  const start = Number.isInteger(textarea.selectionStart) ? textarea.selectionStart : value.length;
  const end = Number.isInteger(textarea.selectionEnd) ? textarea.selectionEnd : start;
  const lineStart = value.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
  let lineEnd = value.indexOf('\n', end);
  if (lineEnd < 0) lineEnd = value.length;
  else if (end > lineStart && value[end - 1] === '\n') lineEnd--;
  const lines = value.slice(lineStart, lineEnd).split('\n');
  const updated = lines.map(line => `${prefix}${line}`).join('\n');
  const next = `${value.slice(0, lineStart)}${updated}${value.slice(lineEnd)}`;
  updateValue(textarea, next, lineStart, lineStart + updated.length);
}

function insertLink(textarea) {
  const value = textarea.value || '';
  const start = Number.isInteger(textarea.selectionStart) ? textarea.selectionStart : value.length;
  const end = Number.isInteger(textarea.selectionEnd) ? textarea.selectionEnd : start;
  const label = value.slice(start, end) || '링크 텍스트';
  const url = 'https://';
  const inserted = `[${label}](${url})`;
  const urlStart = start + label.length + 3;
  updateValue(textarea, `${value.slice(0, start)}${inserted}${value.slice(end)}`, urlStart, urlStart + url.length);
}

function insertCodeBlock(textarea, language) {
  const value = textarea.value || '';
  const start = Number.isInteger(textarea.selectionStart) ? textarea.selectionStart : value.length;
  const end = Number.isInteger(textarea.selectionEnd) ? textarea.selectionEnd : start;
  const selected = value.slice(start, end) || '코드를 입력하세요';
  const before = value.slice(0, start), after = value.slice(end);
  const left = before && !before.endsWith('\n') ? '\n' : '';
  const right = after && !after.startsWith('\n') ? '\n' : '';
  const prefix = `${left}\`\`\`${language}\n`, suffix = `\n\`\`\`${right}`;
  const contentStart = start + prefix.length;
  updateValue(textarea, `${before}${prefix}${selected}${suffix}${after}`, contentStart, contentStart + selected.length);
}

function insertRule(textarea) {
  const value = textarea.value || '';
  const start = Number.isInteger(textarea.selectionStart) ? textarea.selectionStart : value.length;
  const end = Number.isInteger(textarea.selectionEnd) ? textarea.selectionEnd : start;
  const before = value.slice(0, start), after = value.slice(end);
  const left = before && !before.endsWith('\n') ? '\n' : '';
  const right = after && !after.startsWith('\n') ? '\n' : '';
  const inserted = `${left}---${right}`;
  const caret = before.length + left.length + 3;
  updateValue(textarea, `${before}${inserted}${after}`, caret, caret);
}

function createHistory(textarea) {
  const snapshot = () => ({
    value: textarea.value || '',
    start: Number.isInteger(textarea.selectionStart) ? textarea.selectionStart : (textarea.value || '').length,
    end: Number.isInteger(textarea.selectionEnd) ? textarea.selectionEnd : (textarea.value || '').length
  });
  let entries = [snapshot()], index = 0, lastTypedAt = 0, lastWasTyping = false, commandDepth = 0, restoring = false;
  let undoButton = null, redoButton = null;
  const updateButtons = () => {
    if (undoButton) undoButton.disabled = index === 0;
    if (redoButton) redoButton.disabled = index === entries.length - 1;
  };
  const record = typing => {
    if (restoring) return;
    const current = snapshot();
    if (current.value === entries[index].value) return;
    const now = Date.now();
    if (typing && lastWasTyping && now - lastTypedAt < 750 && index === entries.length - 1) {
      entries[index] = current;
    } else {
      entries = entries.slice(0, index + 1);
      entries.push(current);
      if (entries.length > MAX_HISTORY) entries.shift();
      index = entries.length - 1;
    }
    lastWasTyping = typing;
    lastTypedAt = typing ? now : 0;
    updateButtons();
  };
  textarea.addEventListener('input', () => record(commandDepth === 0));
  const restore = target => {
    restoring = true;
    try {
      textarea.value = target.value;
      textarea.focus();
      textarea.setSelectionRange?.(target.start, target.end);
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    } finally { restoring = false; }
    lastWasTyping = false;
    lastTypedAt = 0;
    updateButtons();
  };
  const undo = () => {
    if (index <= 0) return;
    restore(entries[--index]);
  };
  const redo = () => {
    if (index >= entries.length - 1) return;
    restore(entries[++index]);
  };
  textarea.addEventListener('keydown', event => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === 'z') { event.preventDefault(); event.shiftKey ? redo() : undo(); }
    else if (key === 'y') { event.preventDefault(); redo(); }
  });
  updateButtons();
  return {
    undo,
    redo,
    setButtons(undoControl, redoControl) { undoButton = undoControl; redoButton = redoControl; updateButtons(); },
    runCommand(callback) {
      lastWasTyping = false;
      lastTypedAt = 0;
      commandDepth++;
      try { callback(); }
      finally { commandDepth--; }
      record(false);
    }
  };
}

function toolbarButton(group, icon, label, onClick, shortcut = '') {
  const button = el('button', 'markdown-tool-button');
  button.type = 'button';
  button.title = shortcut ? `${label} (${shortcut})` : label;
  button.setAttribute('aria-label', label);
  if (shortcut) button.setAttribute('aria-keyshortcuts', shortcut);
  button.append(svgIcon(icon));
  button.addEventListener('click', onClick);
  bindKeyboardTooltip(button);
  group.append(button);
  return button;
}

function containsElement(parent, node) {
  for (let current = node; current; current = current.parentElement) {
    if (current === parent) return true;
  }
  return false;
}

export function mountMarkdownEditor(host, field, textarea) {
  const sequence = ++editorSequence;
  const tabs = el('div', 'markdown-editor-tabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', '문제 설명 보기');
  const toolbar = el('div', 'markdown-editor-toolbar');
  const preview = el('div', 'markdown-editor-preview');
  preview.setAttribute('role', 'tabpanel');
  preview.setAttribute('aria-label', '마크다운 미리보기');
  preview.hidden = true;
  const history = createHistory(textarea);

  const selectTab = (tab, isPreview) => {
    codeTab.setAttribute('aria-selected', String(!isPreview));
    previewTab.setAttribute('aria-selected', String(isPreview));
    codeTab.tabIndex = isPreview ? -1 : 0;
    previewTab.tabIndex = isPreview ? 0 : -1;
    codeTab.classList.toggle('active', !isPreview);
    previewTab.classList.toggle('active', isPreview);
    field.hidden = isPreview;
    toolbar.hidden = isPreview;
    preview.hidden = !isPreview;
    if (isPreview) renderMarkdown(preview, textarea.value);
  };
  const codeTab = el('button', 'markdown-editor-tab', '코드');
  const previewTab = el('button', 'markdown-editor-tab', '미리보기');
  for (const tab of [codeTab, previewTab]) {
    tab.type = 'button';
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', 'false');
    tab.id = `markdown-editor-tab-${sequence}-${tab === codeTab ? 'code' : 'preview'}`;
    tab.addEventListener('keydown', event => {
      if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      let next;
      if (event.key === 'Home') next = codeTab;
      else if (event.key === 'End') next = previewTab;
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') next = tab === codeTab ? previewTab : codeTab;
      else return;
      event.preventDefault(); event.stopPropagation();
      selectTab(next, next === previewTab); next.focus();
    });
  }
  codeTab.addEventListener('click', () => selectTab(codeTab, false));
  previewTab.addEventListener('click', () => selectTab(previewTab, true));

  const addGroup = label => {
    const group = el('div', 'markdown-tool-group');
    const actions = el('div', 'markdown-tool-actions');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', label);
    group.setAttribute('data-label', label);
    group.append(actions);
    toolbar.append(group);
    return { group, actions };
  };
  const historyGroup = addGroup('실행 취소');
  const undoButton = toolbarButton(historyGroup.actions, 'undo', '실행 취소', history.undo, 'Ctrl+Z');
  const redoButton = toolbarButton(historyGroup.actions, 'redo', '다시 실행', history.redo, 'Ctrl+Y');
  history.setButtons(undoButton, redoButton);

  const inlineGroup = addGroup('글자 서식');
  toolbarButton(inlineGroup.actions, 'bold', '굵게', () => history.runCommand(() => wrapSelection(textarea, '**', '**', '굵은 글씨')));
  toolbarButton(inlineGroup.actions, 'italic', '기울임', () => history.runCommand(() => wrapSelection(textarea, '*', '*', '기울인 글씨')));
  toolbarButton(inlineGroup.actions, 'strikethrough', '취소선', () => history.runCommand(() => wrapSelection(textarea, '~~', '~~', '취소선')));

  const blockGroup = addGroup('문단 서식');
  toolbarButton(blockGroup.actions, 'heading1', '제목 1', () => history.runCommand(() => prefixLines(textarea, '# ')));
  toolbarButton(blockGroup.actions, 'heading2', '제목 2', () => history.runCommand(() => prefixLines(textarea, '## ')));
  toolbarButton(blockGroup.actions, 'bulletList', '글머리 기호 목록', () => history.runCommand(() => prefixLines(textarea, '- ')));
  toolbarButton(blockGroup.actions, 'numberList', '번호 목록', () => history.runCommand(() => prefixLines(textarea, '1. ')));
  toolbarButton(blockGroup.actions, 'quote', '인용', () => history.runCommand(() => prefixLines(textarea, '> ')));
  toolbarButton(blockGroup.actions, 'rule', '구분선', () => history.runCommand(() => insertRule(textarea)));

  const codeGroup = addGroup('코드');
  toolbarButton(codeGroup.actions, 'codeInline', '인라인 코드', () => history.runCommand(() => wrapSelection(textarea, '`', '`', '코드')));
  const codeMenu = el('div', 'markdown-code-menu');
  codeMenu.hidden = true;
  codeMenu.setAttribute('role', 'menu');
  codeMenu.setAttribute('aria-label', '코드 블록 언어');
  const codeOptions = [];
  const codeBlockButton = toolbarButton(codeGroup.actions, 'codeBlock', '코드 블록', () => {
    codeMenu.hidden = !codeMenu.hidden;
    codeBlockButton.setAttribute('aria-expanded', String(!codeMenu.hidden));
    if (!codeMenu.hidden) codeOptions[0]?.focus();
  });
  codeMenu.id = `markdown-code-menu-${sequence}`;
  codeBlockButton.setAttribute('aria-controls', codeMenu.id);
  codeBlockButton.setAttribute('aria-haspopup', 'menu');
  codeBlockButton.setAttribute('aria-expanded', 'false');
  const closeCodeMenu = (returnFocus = false) => {
    codeMenu.hidden = true;
    codeBlockButton.setAttribute('aria-expanded', 'false');
    if (returnFocus) codeBlockButton.focus();
  };
  for (const [language, label] of [['java', 'Java'], ['python', 'Python'], ['csharp', 'C#'], ['c', 'C'], ['cpp', 'C++'], ['text', '일반 텍스트']]) {
    const option = el('button', 'markdown-code-menu-item', label);
    option.type = 'button'; option.tabIndex = -1;
    option.setAttribute('role', 'menuitem');
    option.setAttribute('data-language', language);
    option.addEventListener('click', () => {
      history.runCommand(() => insertCodeBlock(textarea, language));
      closeCodeMenu();
    });
    codeMenu.append(option);
    codeOptions.push(option);
  }
  codeGroup.group.append(codeMenu);
  host.addEventListener('click', event => {
    if (!codeMenu.hidden && !containsElement(codeMenu, event.target) && !containsElement(codeBlockButton, event.target)) closeCodeMenu();
  });
  codeMenu.addEventListener('focusout', event => {
    if (!codeMenu.hidden && event.relatedTarget && !containsElement(codeMenu, event.relatedTarget) && event.relatedTarget !== codeBlockButton) closeCodeMenu();
  });
  codeMenu.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault(); event.stopPropagation(); closeCodeMenu(true); return;
    }
    const current = codeOptions.indexOf(event.target);
    let next;
    if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = codeOptions.length - 1;
    else if (event.key === 'ArrowDown') next = (current + 1) % codeOptions.length;
    else if (event.key === 'ArrowUp') next = current < 0 ? codeOptions.length - 1 : (current - 1 + codeOptions.length) % codeOptions.length;
    else return;
    event.preventDefault(); event.stopPropagation(); codeOptions[next]?.focus();
  });
  const linkGroup = addGroup('삽입');
  toolbarButton(linkGroup.actions, 'link', '링크', () => history.runCommand(() => insertLink(textarea)));

  const colorGroup = addGroup('글자 색');
  const color = el('input', 'markdown-color-input');
  color.type = 'color';
  color.value = '#c62828';
  color.title = '글자 색';
  color.setAttribute('aria-label', '글자 색');
  color.addEventListener('change', () => {
    if (/^#[\da-f]{6}$/i.test(color.value)) {
      history.runCommand(() => wrapSelection(textarea, `<span style="color: ${color.value}">`, '</span>', '색상 텍스트'));
    }
  });
  const colorLabel = el('label', 'markdown-color-control');
  colorLabel.title = '글자 색';
  colorLabel.append(svgIcon('palette'), color);
  colorGroup.actions.append(colorLabel);

  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', 'Markdown 편집 도구');
  toolbar.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing) return;
    event.preventDefault(); event.stopPropagation();
    if (!codeMenu.hidden) closeCodeMenu(true);
    else textarea.focus();
  });

  const codeTabPanelId = `markdown-editor-panel-${sequence}`;
  const previewPanelId = `markdown-editor-preview-${sequence}`;
  codeTab.setAttribute('aria-controls', codeTabPanelId);
  previewTab.setAttribute('aria-controls', previewPanelId);
  field.setAttribute('role', 'tabpanel');
  field.id = codeTabPanelId;
  field.setAttribute('aria-labelledby', codeTab.id);
  preview.id = previewPanelId;
  preview.removeAttribute?.('aria-label');
  preview.setAttribute('aria-labelledby', previewTab.id);
  preview.tabIndex = 0;
  tabs.append(codeTab, previewTab);
  host.classList.add('markdown-editor');
  host.append(tabs, toolbar, field, preview);
  selectTab(codeTab, false);
  return { tabs, toolbar, preview, codeTab, previewTab, undoButton, redoButton };
}

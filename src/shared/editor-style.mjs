import { language as javaLanguage } from 'monaco-editor/languages/definitions/java/java.js';
import { language as cppLanguage } from 'monaco-editor/languages/definitions/cpp/cpp.js';
import { language as csharpLanguage } from 'monaco-editor/languages/definitions/csharp/csharp.js';
import { FONT_FAMILIES, completionEnabled, JAVA_ECLIPSE_COLORS } from './ide-settings.mjs';

const POSTFIX = { java: 'java', python: 'python', cpp: 'cpp', csharp: 'cs' };
const NUMBER_FORMS = ['number', 'number.float', 'number.hex', 'number.octal', 'number.binary'];
const STRING_FORMS = ['string', 'string.invalid', 'string.escape', 'string.escape.invalid'];
const COMMENT_FORMS = ['comment', 'comment.doc', 'comment.doc.invalid'];
export const TOKEN_KEYWORDS = Object.freeze({
  java: javaLanguage.keywords, c: cppLanguage.keywords, cpp: cppLanguage.keywords, csharp: csharpLanguage.keywords
});
export const MONACO_LANGUAGE = Object.freeze({ java: 'java', python: 'python', c: 'c', cpp: 'cpp', csharp: 'csharp' });
export function monacoLanguageId(language) { return MONACO_LANGUAGE[language] || 'plaintext'; }

export function resolveEditorStyle(settings, language) {
  const style = settings.languageStyles?.[language] || {};
  const fontKey = style.fontFamily && style.fontFamily !== 'inherit' ? style.fontFamily : settings.fontFamily;
  return { fontFamily: fontKey || 'cascadia', fontFamilyCss: FONT_FAMILIES[fontKey] || FONT_FAMILIES.cascadia,
    fontSize: style.fontSize || settings.fontSize || 14, tabSize: style.tabSize || 4,
    fontLigatures: style.fontLigatures !== false, lineHeight: style.lineHeight || 0 };
}

export function editorOptionsFor(settings, language) {
  const look = resolveEditorStyle(settings, language);
  const options = settings.completionOptions || {};
  const on = completionEnabled(settings, language);
  return { fontSize: look.fontSize, fontFamily: look.fontFamilyCss, fontLigatures: look.fontLigatures, tabSize: look.tabSize,
    bracketPairColorization: { enabled: language !== 'java' || settings.theme === 'hc-black' },
    lineHeight: look.lineHeight, minimap: { enabled: !!settings.minimap }, lineNumbers: settings.lineNumbers === false ? 'off' : 'on',
    autoIndent: settings.autoIndent === false ? 'none' : 'full', smoothScrolling: !settings.reducedMotion,
    quickSuggestions: on ? { other: true, comments: false, strings: false } : false,
    suggestOnTriggerCharacters: on && options.triggerCharacters !== false,
    wordBasedSuggestions: on && options.wordBased !== false ? 'currentDocument' : 'off',
    acceptSuggestionOnEnter: ['on', 'smart', 'off'].includes(options.acceptOnEnter) ? options.acceptOnEnter : 'on',
    quickSuggestionsDelay: Number.isInteger(options.delay) ? options.delay : 80,
    suggestSelection: options.selection || 'recentlyUsed',
    parameterHints: { enabled: Boolean(on && options.parameterHints !== false) },
    tabCompletion: on && options.snippets !== false ? 'on' : 'off',
    snippetSuggestions: options.snippets === false ? 'none' : 'top',
    suggest: { showKeywords: options.keywords !== false, showSnippets: options.snippets !== false, showWords: options.wordBased !== false } };
}

function colorFor(styles, language, key) {
  if (language === 'cpp') return styles.cpp?.[key] || styles.c?.[key] || '';
  return styles[language]?.[key] || '';
}
function add(rules, tokens, color, fontStyle) {
  if (!color) return;
  const foreground = color.slice(1);
  for (const token of tokens) rules.push({ token, foreground, ...(fontStyle === undefined ? {} : { fontStyle }) });
}
// Monaco matches token text exactly, so keyword.if.java is a different rule from keyword.java.
export function syntaxThemeRules(settings) {
  const styles = settings.languageStyles || {};
  const rules = [];
  for (const [language, postfix] of Object.entries(POSTFIX)) {
    const eclipse = language === 'java' ? JAVA_ECLIPSE_COLORS[settings.theme || 'vs-dark'] : undefined;
    const keyword = colorFor(styles, language, 'keyword') || eclipse?.keyword;
    if (keyword) add(rules, language === 'python' ? [`keyword.${postfix}`] : TOKEN_KEYWORDS[language].map(word => `keyword.${word}.${postfix}`), keyword, eclipse?.keywordStyle);
    const string = colorFor(styles, language, 'string') || eclipse?.string;
    if (string) add(rules, STRING_FORMS.map(token => `${token}.${postfix}`), string);
    const customComment = colorFor(styles, language, 'comment');
    const comment = customComment || eclipse?.comment;
    if (comment) {
      add(rules, [`comment.${postfix}`], comment);
      add(rules, COMMENT_FORMS.slice(1).map(token => `${token}.${postfix}`), customComment || eclipse?.doc || comment);
    }
    const number = colorFor(styles, language, 'number') || eclipse?.number;
    if (number) add(rules, NUMBER_FORMS.map(token => `${token}.${postfix}`), number);
    if (eclipse) {
      add(rules, ['identifier.java'], eclipse.identifier);
      add(rules, ['delimiter.java'], eclipse.delimiter);
      add(rules, ['delimiter.curly.java', 'delimiter.square.java', 'delimiter.parenthesis.java', 'delimiter.angle.java'], eclipse.bracket);
      add(rules, ['annotation.java'], eclipse.annotation, 'italic');
    }
  }
  return rules;
}
export function applySyntaxTheme(monaco, settings) {
  const base = ['vs-dark', 'vs', 'hc-black'].includes(settings?.theme) ? settings.theme : 'vs-dark';
  const rules = syntaxThemeRules(settings || {});
  if (!rules.length || typeof monaco?.editor?.defineTheme !== 'function') {
    monaco?.editor?.setTheme?.(base);
    return base;
  }
  monaco.editor.defineTheme('classtime', { base, inherit: true, rules, colors: {} });
  monaco.editor.setTheme('classtime');
  return 'classtime';
}

'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const monaco = {
  languages: {
    CompletionItemKind: { Method: 1, Class: 2, Text: 3 },
    CompletionItemInsertTextRule: { InsertAsSnippet: 4 }
  },
  MarkerSeverity: { Error: 8, Warning: 4, Info: 2, Hint: 1 }
};
test('JDT 추천의 치환 범위/스니펫/자동 import 변환', async () => {
  const { convertCompletion } = await import(pathToFileURL(path.join(__dirname, '../src/java-lsp.mjs')));
  const suggestion = convertCompletion(monaco, {
    label: 'println(Object x)', kind: 2, insertTextFormat: 2,
    textEdit: { range: { start: { line: 3, character: 8 }, end: { line: 3, character: 10 } }, newText: 'println(${1:value})' },
    additionalTextEdits: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, newText: 'import java.util.Scanner;\n' }]
  }, {});
  assert.equal(suggestion.insertText, 'println(${1:value})');
  assert.equal(suggestion.kind, 1);
  assert.equal(suggestion.range.startLineNumber, 4);
  assert.equal(suggestion.additionalTextEdits[0].range.startLineNumber, 1);
  assert.equal(suggestion.insertTextRules, 4);
});
test('JDT 오류 위치를 Monaco 마커로 변환', async () => {
  const { diagnosticsToMarkers } = await import(pathToFileURL(path.join(__dirname, '../src/java-lsp.mjs')));
  const markers = diagnosticsToMarkers(monaco, [{ message: 'cannot resolve', severity: 1,
    range: { start: { line: 2, character: 4 }, end: { line: 2, character: 8 } } }]);
  assert.equal(markers[0].severity, 8);
  assert.equal(markers[0].startColumn, 5);
  assert.equal(markers[0].startLineNumber, 3);
});

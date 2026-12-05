import 'monaco-editor/nls/lang/ko';
import * as monaco from 'monaco-editor/editor';
import 'monaco-editor/features/register.all';
import 'monaco-editor/languages/definitions/java/register';
import 'monaco-editor/languages/definitions/python/register';
import 'monaco-editor/languages/definitions/cpp/register';
import 'monaco-editor/languages/definitions/csharp/register';
import 'monaco-editor/languages/definitions/xml/register';
import 'monaco-editor/languages/definitions/yaml/register';
import 'monaco-editor/languages/definitions/ini/register';
import 'monaco-editor/languages/definitions/sql/register';
import 'monaco-editor/languages/definitions/markdown/register';
import 'monaco-editor/languages/definitions/html/register';
import 'monaco-editor/languages/definitions/css/register';
import 'monaco-editor/languages/definitions/javascript/register';
import 'monaco-editor/languages/definitions/typescript/register';
import { registerProjectFileLanguages } from './file-types.mjs';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import { setupEditorServices } from './editor-services.mjs';

// Shared Monaco entry point for both app renderers. Role-specific UI is initialized by the caller.
export function initializeEditor(api) {
  self.MonacoEnvironment = { getWorker: () => new EditorWorker() };
  registerProjectFileLanguages(monaco);
  return { monaco, ...setupEditorServices(monaco, api) };
}

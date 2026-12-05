import 'monaco-editor/nls/lang/ko';
import * as monaco from 'monaco-editor/editor';
import 'monaco-editor/features/register.all';
import 'monaco-editor/languages/definitions/java/register';
import 'monaco-editor/languages/definitions/python/register';
import 'monaco-editor/languages/definitions/cpp/register';
import 'monaco-editor/languages/definitions/csharp/register';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import { setupEditorServices } from './editor-services.mjs';

// Shared Monaco entry point for both app renderers. Role-specific UI is initialized by the caller.
export function initializeEditor(api) {
  self.MonacoEnvironment = { getWorker: () => new EditorWorker() };
  return { monaco, ...setupEditorServices(monaco, api) };
}

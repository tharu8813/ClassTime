import 'monaco-editor/nls/lang/ko';
import * as monaco from 'monaco-editor/editor';
import 'monaco-editor/features/register.all';
import 'monaco-editor/languages/definitions/java/register';
import 'monaco-editor/languages/definitions/python/register';
import 'monaco-editor/languages/definitions/cpp/register';
import 'monaco-editor/languages/definitions/csharp/register';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import { api, showError } from './shared/dom.mjs';
import './workspace.css';
import { bootStudentWorkspace } from './student-workspace.mjs';
import { setupEditorServices } from './shared/editor-services.mjs';
import { showFirstRunWizard } from './shared/startup-wizard.mjs';

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };
const { javaLsp, csharpLsp } = setupEditorServices(monaco, api);
const appRoot = document.getElementById('app');

bootStudentWorkspace(monaco, appRoot, () => showFirstRunWizard('student'), javaLsp, csharpLsp).catch(showError);

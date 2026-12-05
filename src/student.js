import { initializeEditor } from './shared/editor-bootstrap.mjs';
import { api, showError } from './shared/dom.mjs';
import './workspace.css';
import './shared/context-menu.css';
import { bootStudentWorkspace } from './student-workspace.mjs';
import { showFirstRunWizard } from './shared/startup-wizard.mjs';

const { monaco, javaLsp, csharpLsp } = initializeEditor(api);
const appRoot = document.getElementById('app');

bootStudentWorkspace(monaco, appRoot, () => showFirstRunWizard('student'), javaLsp, csharpLsp).catch(showError);

import { initializeEditor } from './shared/editor-bootstrap.mjs';
import { api, showError } from './shared/dom.mjs';
import './workspace.css';
import './shared/context-menu.css';
import { bootStudentWorkspace } from './student-workspace.mjs';
import { showFirstRunWizard } from './shared/startup-wizard.mjs';
import { startLoginGate } from './shared/login-screen.mjs';
import { startNotificationCenter } from './shared/notification-center.mjs';

const { monaco, javaLsp, csharpLsp } = initializeEditor(api);
const appRoot = document.getElementById('app');

// Online first: after the first-run wizard, sign in (or choose offline use) before the start screen.
const beforeStart = () => showFirstRunWizard('student').then(() => startLoginGate('student')).finally(() => startNotificationCenter('student'));
bootStudentWorkspace(monaco, appRoot, beforeStart, javaLsp, csharpLsp).catch(showError);

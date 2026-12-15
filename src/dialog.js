import './workspace.css';
import { readIdeSettings, applyIdeChrome } from './shared/ide-settings.mjs';
import { renderMessageBox } from './shared/message-box.mjs';

const bridge = window.classTimeDialog;
const payload = await bridge.ready();
globalThis.classtimeSettingsScope = payload.role;
applyIdeChrome(readIdeSettings());
document.documentElement.classList.add('message-box-page');
document.documentElement.classList.toggle('standalone', payload.standalone === true);
renderMessageBox(document.getElementById('app'), payload, (response, checked) => bridge.answer(response, checked));
await bridge.shown();

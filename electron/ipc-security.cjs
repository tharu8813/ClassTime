'use strict';
// Preload allowlists are convenience, not authorization. Trust the app's fixed build role,
// a main-process registered WebContents, and its top-level teacher document.
const { appPageUrl } = require('./app-page.cjs');
function teacherChannel(channel, role) {
  // run:* is shared by the installed student app, but in the teacher app its resolver
  // can load the teacher reference solution. Preview uses preview:run/check instead.
  // Phase 5 recovery is scoped to the local role's journal and native confirmation.
  if(role==='student'&&['db:recovery-records','db:recover-session'].includes(channel))return false;
  // Teacher-only cloud channels (workspace sync, online publishing, Phase 6C online grading) share the teacher boundary.
  return /^(teacher:|workspace:|db:|ai:agent-|cloud:workspace-|cloud:publish-|cloud:grading-)/.test(channel) || channel === 'ai:author' || channel === 'ai:cancel'
    || (role === 'teacher' && channel.startsWith('run:'));
}
function assertTeacherCaller(event, role, trusted) {
  if (role !== 'teacher' || !event?.sender || !trusted.has(event.sender)
      || !event.senderFrame || event.senderFrame !== event.sender.mainFrame) {
    throw new Error('교사 프로그램의 승인된 창에서만 사용할 수 있습니다.');
  }
  let url;
  try { url = new URL(event.senderFrame.url); } catch { throw new Error('교사 창 주소 오류'); }
  // Hash is used for submission review; no other path/query/origin is authorized.
  const expected = new URL(appPageUrl('teacher'));
  if (url.protocol !== expected.protocol || url.host !== expected.host || url.pathname !== expected.pathname
      || url.username || url.password || url.search) throw new Error('교사 프로그램의 승인된 페이지에서만 사용할 수 있습니다.');
}
function assertAppCaller(event, pages) {
  const page = event?.sender && pages.get(event.sender);
  if (!page || !event.senderFrame || event.senderFrame !== event.sender.mainFrame)
    throw new Error('ClassTime의 승인된 최상위 창에서만 사용할 수 있습니다.');
  let actual;
  try { actual = new URL(event.senderFrame.url); } catch { throw new Error('ClassTime 창 주소 오류'); }
  const expected = new URL(appPageUrl(page === 'preview' ? 'student' : page));
  if (actual.protocol !== expected.protocol || actual.host !== expected.host || actual.pathname !== expected.pathname ||
      actual.username || actual.password || actual.search) throw new Error('ClassTime의 승인된 페이지에서만 사용할 수 있습니다.');
  return page;
}
// Preview may use its isolated learning session and editor diagnostics, not account,
// toolchain installation, application configuration or real student/teacher files.
const PREVIEW_READ = new Set(['app:info','externalide:status','toolchain:overview','toolchains:status',
  'settings:storage','settings:wizard-needed','ai:status','ai:local-status']);
function assertAppChannel(event, channel, pages) {
  const page = assertAppCaller(event, pages);
  // The ClassTime account belongs to the Student/Editor main window only, never the teacher's preview.
  if (page === 'preview' && channel.startsWith('cloud:')) throw new Error('학생 미리보기에서는 ClassTime 계정을 사용할 수 없습니다.');
  if (page === 'preview' && !channel.startsWith('preview:') && !channel.startsWith('java:lsp:') &&
      !channel.startsWith('csharp:completion:') && !PREVIEW_READ.has(channel))
    throw new Error('학생 미리보기에서 사용할 수 없는 동작입니다.');
  if (page !== 'preview' && channel.startsWith('preview:')) throw new Error('미리보기 창에서만 사용할 수 있습니다.');
  if (page !== 'student' && /^(student:|progress:|code:|result:|cloud:enrollment-|cloud:learning-)/.test(channel)) throw new Error('학생 프로그램에서만 사용할 수 있습니다.');
  return page;
}
function guardTeacherIpc(ipc, role, trusted, pages = null) {
  return new Proxy(ipc, { get(target, key) {
    if (key === 'handle' || key === 'handleOnce') return (channel, handler) => target[key](channel, (event, ...args) => {
      if (pages) assertAppChannel(event, channel, pages);
      if (teacherChannel(channel, role)) assertTeacherCaller(event, role, trusted);
      return handler(event, ...args);
    });
    // Event-style/synchronous renderer IPC is not used by this application.
    // Require an explicit guarded request handler instead of accidentally bypassing authorization.
    if (['on','once','addListener','prependListener','prependOnceListener'].includes(key)) return () => { throw new Error('보호된 IPC 요청 핸들러를 사용하세요.'); };
    const value = Reflect.get(target, key);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
}
module.exports = { teacherChannel, assertTeacherCaller, guardTeacherIpc, assertAppCaller, assertAppChannel };

'use strict';
// Preload allowlists are convenience, not authorization. Trust the app's fixed build role,
// a main-process registered WebContents, and its top-level teacher document.
const { appPageUrl } = require('./app-page.cjs');
function teacherChannel(channel, role) {
  // run:* is shared by the installed student app, but in the teacher app its resolver
  // can load the teacher reference solution. Preview uses preview:run/check instead.
  return /^(teacher:|workspace:|db:|ai:agent-)/.test(channel) || channel === 'ai:author' || channel === 'ai:cancel'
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
function guardTeacherIpc(ipc, role, trusted) {
  return new Proxy(ipc, { get(target, key) {
    if (key === 'handle') return (channel, handler) => target.handle(channel, (event, ...args) => {
      if (teacherChannel(channel, role)) assertTeacherCaller(event, role, trusted);
      return handler(event, ...args);
    });
    const value = Reflect.get(target, key);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
}
module.exports = { teacherChannel, assertTeacherCaller, guardTeacherIpc };

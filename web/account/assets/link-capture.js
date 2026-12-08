// /auth/confirm 페이지의 <head>에서 동기 실행된다(모듈·글꼴·외부 스크립트보다 먼저).
// 링크의 질의 문자열과 #조각을 메모리로 옮기고 주소창·방문 기록에서 즉시 지운다.
// 값은 한 번만 꺼낼 수 있다. 콘솔이나 저장소에 쓰지 않는다.
(function captureAuthLink(win) {
  'use strict';
  var loc = win.location;
  var captured = { search: loc.search || '', hash: loc.hash || '' };
  if (captured.search || captured.hash) {
    try {
      win.history.replaceState(null, '', loc.pathname);
    } catch (error) {
      // replaceState가 막힌 환경에서는 링크 처리를 진행하지 않는다.
      captured = { search: '', hash: '', scrubFailed: true };
    }
  }
  var taken = false;
  Object.defineProperty(win, 'ClassTimeAuthLink', {
    configurable: false,
    enumerable: false,
    writable: false,
    value: Object.freeze({
      take: function take() {
        if (taken) return { search: '', hash: '' };
        taken = true;
        var value = captured;
        captured = null;
        return value;
      },
    }),
  });
})(window);

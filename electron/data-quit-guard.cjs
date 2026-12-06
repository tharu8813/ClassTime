'use strict';
// Never automatically force a quit through an in-progress data operation.
// Do not queue an unexpected later exit: the teacher may choose to keep working.
function createDataQuitGuard(reason, notify) {
  let showing = false;
  function assertIdle() {
    const busy = reason();
    if (busy) throw new Error(busy + ' 완료하거나 취소한 뒤 다시 시도해 주세요.');
  }
  function prevent(event) {
    const busy = reason();
    if (!busy) return false;
    event.preventDefault();
    if (!showing) {
      showing = true;
      Promise.resolve().then(() => notify(busy)).catch(() => {}).finally(() => { showing = false; });
    }
    return true;
  }
  return { assertIdle, prevent };
}
module.exports = { createDataQuitGuard };

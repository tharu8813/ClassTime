'use strict';
// Local coding agents are full host processes, not the ClassTime student sandbox.
// Approval is bound to the authenticated profile and provider and is never persisted.
function createCliConsent(confirm = async () => false) {
  const approved = new Set(), pending = new Map();
  return async function authorize({ owner, provider, label, stillCurrent = () => true, signal }) {
    signal?.throwIfAborted();
    if (!owner || !provider || !stillCurrent()) throw new Error('현재 AI 계정이 바뀌었습니다.');
    const key = owner + ':' + provider;
    if (!approved.has(key)) {
      if (!pending.has(key)) {
        const task = Promise.resolve().then(() => confirm({ label, provider }))
          .finally(() => pending.delete(key));
        pending.set(key, task);
      }
      const allowed = await pending.get(key);
      signal?.throwIfAborted();
      if (allowed !== true) throw new Error('로컬 AI CLI 실행을 승인하지 않았습니다. API 또는 로컬 모델 서비스를 선택할 수 있습니다.');
      if (!stillCurrent()) throw new Error('현재 AI 계정이 바뀌었습니다.');
      approved.add(key);
    }
    signal?.throwIfAborted();
    if (!stillCurrent()) throw new Error('현재 AI 계정이 바뀌었습니다.');
  };
}
module.exports = { createCliConsent };

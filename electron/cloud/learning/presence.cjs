'use strict';
// 학생 접속 상태 heartbeat와 교사 실시간 채점 결과 수신 (docs/backend/LIVE_LEARNING_MONITOR.md).
// - 온라인 수업을 열고 있는 동안만 25초마다 PUT /presence를 보낸다(문제 이동은 즉시, 3초 이내 반복은 합친다).
// - 보내는 정보: 수강 ID, 앱 실행 단위 세션 ID, 현재 문제 ID. 키 입력·화면·다른 프로그램 정보는 보내지 않는다.
// - heartbeat 응답의 latestLiveGradeId가 바뀔 때만 결과 목록을 받는다(별도 폴링 없음).
// - 확인한 결과 ID는 문제별 학습 상태 저장소(liveGradeSeenId)에 남겨 재실행 후에도 읽음 상태를 유지한다.
const { randomUUID } = require('node:crypto');
const { CloudError } = require('../errors.cjs');

const DEFAULT_HEARTBEAT_MS = 25_000;
const MIN_SEND_GAP_MS = 3_000;
const OFFLINE_CODES = new Set(['network_unavailable', 'timeout', 'upstream_unavailable', 'rate_limited', 'service_unavailable']);
const ACCESS_CODES = new Set(['forbidden', 'not_found', 'unauthorized', 'enrollment_blocked', 'enrollment_not_active']);

const newer = (a, b) => {
  if (!a) return false;
  if (!b) return true;
  return BigInt(a) > BigInt(b);
};

function createPresenceTracker({
  client,
  store,
  getAccountId,
  emit = () => {},
  heartbeatMs = DEFAULT_HEARTBEAT_MS,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  uuid = randomUUID,
  log = () => {}
} = {}) {
  if (!client || !store || typeof getAccountId !== 'function') throw new TypeError('client, store and getAccountId are required');
  const sessionId = uuid(); // 앱 실행 단위. 다른 PC·다른 실행과 구분한다.
  let current = null; // { accountId, enrollmentId, problemId }
  let timer = null;
  let lastSentAt = 0;
  let sending = null;
  let pendingSend = false;
  const markers = new Map(); // `${accountId}:${enrollmentId}` -> latestLiveGradeId seen from heartbeat
  let lastStatus = null;
  // A server without the live learning routes answers not_found before any heartbeat succeeds.
  // That is "feature not deployed", not a lost enrollment, so the app stays quiet and stops.
  let reachedOnce = false;

  const keyOf = (accountId, enrollmentId) => `${accountId}:${enrollmentId}`;

  function arm(delay = heartbeatMs) {
    if (timer) clearTimer(timer);
    timer = setTimer(() => { timer = null; void send('heartbeat'); }, delay);
    timer?.unref?.();
  }

  function setStatus(next) {
    lastStatus = { ...next, sessionId: undefined };
    emit({ type: 'presence_status', ...next });
  }

  async function send(reason) {
    const target = current;
    if (!target) return null;
    if (sending) { pendingSend = true; return sending; }
    const gap = now() - lastSentAt;
    if (reason === 'problem_change' && gap < MIN_SEND_GAP_MS) { arm(MIN_SEND_GAP_MS - gap); return null; }
    sending = (async () => {
      lastSentAt = now();
      try {
        const res = await client.putPresence({ enrollmentId: target.enrollmentId, sessionId, problemId: target.problemId });
        if (current !== target && current?.enrollmentId !== target.enrollmentId) return res;
        reachedOnce = true;
        setStatus({ enrollmentId: target.enrollmentId, connection: 'online', lastSeenAt: res.lastSeenAt, otherSessionActive: res.otherSessionActive });
        const key = keyOf(target.accountId, target.enrollmentId);
        if (res.latestLiveGradeId && res.latestLiveGradeId !== markers.get(key)) {
          await refreshGrades(target.enrollmentId).catch(error => log(`[presence] live grades refresh failed: ${error?.code || 'error'}`));
          markers.set(key, res.latestLiveGradeId);
        }
        if (current) arm(Math.max(MIN_SEND_GAP_MS, (res.heartbeatSeconds || heartbeatMs / 1000) * 1000));
        return res;
      } catch (error) {
        const code = error instanceof CloudError ? error.code : 'internal';
        if (ACCESS_CODES.has(code)) {
          const unavailable = code === 'not_found' && !reachedOnce;
          setStatus({ enrollmentId: target.enrollmentId, connection: unavailable ? 'unavailable' : 'access_changed', code });
          if (current === target) { current = null; if (timer) clearTimer(timer); timer = null; }
          return null;
        }
        setStatus({ enrollmentId: target.enrollmentId, connection: OFFLINE_CODES.has(code) ? 'offline' : 'error', code });
        if (current) arm();
        return null;
      } finally {
        sending = null;
        if (pendingSend && current) { pendingSend = false; void send('coalesced'); }
      }
    })();
    return sending;
  }

  /** 온라인 수업을 열거나 문제를 옮기거나 닫을 때 렌더러가 부른다. */
  async function update({ enrollmentId, problemId = null, active = true } = {}) {
    const accountId = getAccountId();
    if (!accountId || !active || !enrollmentId) return stop();
    if (current && (current.enrollmentId !== enrollmentId || current.accountId !== accountId)) await stop();
    const changed = !current || current.problemId !== problemId;
    current = { accountId, enrollmentId, problemId: problemId || null };
    if (changed) await send(lastSentAt === 0 || !timer ? 'start' : 'problem_change');
    else if (!timer && !sending) arm();
    return { sessionId, status: lastStatus };
  }

  /** 수업·프로그램 종료: 이 세션의 접속 상태만 정리한다(다른 PC 세션은 유지). 실패해도 TTL로 오프라인이 된다. */
  async function stop() {
    const target = current;
    current = null;
    if (timer) clearTimer(timer);
    timer = null;
    if (!target) return { stopped: false };
    try { await client.putPresence({ enrollmentId: target.enrollmentId, sessionId, problemId: null, closing: true }); } catch { /* TTL로 정리 */ }
    setStatus({ enrollmentId: target.enrollmentId, connection: 'closed' });
    return { stopped: true };
  }

  async function decorate(accountId, enrollmentId, items) {
    const out = [];
    for (const item of items) {
      const state = await store.getProblemState(accountId, enrollmentId, item.problemId);
      out.push({
        ...item,
        unread: newer(item.gradeId, state.liveGradeSeenId || null),
        // 학생이 채점 이후 코드를 바꿨는지(현재 리비전과 채점된 리비전 차이)
        changedSinceReview: Number.isInteger(item.currentRevision) && Number.isInteger(item.reviewedRevision) && item.currentRevision > item.reviewedRevision
      });
    }
    return out;
  }

  /** 재실행·재연결 뒤 누락 결과를 다시 받는 경로이기도 하다. */
  async function refreshGrades(enrollmentId) {
    const accountId = getAccountId();
    if (!accountId) throw new CloudError('unauthorized');
    const items = await decorate(accountId, enrollmentId, await client.listLiveGrades({ enrollmentId }));
    if (getAccountId() !== accountId) throw new CloudError('sync_cancelled');
    emit({ type: 'live_grades', enrollmentId, items });
    return { enrollmentId, items };
  }

  async function acknowledge({ enrollmentId, problemId, gradeId }) {
    const accountId = getAccountId();
    if (!accountId) throw new CloudError('unauthorized');
    if (typeof gradeId !== 'string' || !/^[1-9][0-9]{0,18}$/.test(gradeId)) throw new CloudError('invalid_request');
    const state = await store.getProblemState(accountId, enrollmentId, problemId);
    if (newer(gradeId, state.liveGradeSeenId || null)) {
      await store.updateProblemState(accountId, enrollmentId, problemId, { liveGradeSeenId: gradeId });
    }
    return { acknowledged: true };
  }

  /** 네트워크 재연결 시 즉시 heartbeat로 상태·결과를 다시 맞춘다. */
  function handleConnectivityChange(connectivity) {
    if (current && connectivity?.online !== false) void send('reconnect');
  }

  function handleAccountChange() {
    current = null;
    if (timer) clearTimer(timer);
    timer = null;
    markers.clear();
  }

  return { update, stop, refreshGrades, acknowledge, handleConnectivityChange, handleAccountChange, get sessionId() { return sessionId; } };
}

module.exports = { createPresenceTracker, DEFAULT_HEARTBEAT_MS, MIN_SEND_GAP_MS };

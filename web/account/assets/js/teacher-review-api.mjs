// Explicit local review or private-development teacher application adapter.
import { applicationView } from './teacher-preview.mjs';
import { allowsOnlineTeacher, probeOnlineTeacher } from './teacher-page-mode.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const validId = id => typeof id === 'string' && UUID.test(id) && id !== '00000000-0000-0000-0000-000000000000';
const fail = code => ({ ok: false, code });
function localEndpoint(base) {
  try {
    const url = new URL(base);
    if (!['http:', 'https:'].includes(url.protocol) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.username || url.password || url.search || url.hash || url.pathname !== '/') return null;
    return url.origin + '/v1/multi-teacher/application';
  } catch { return null; }
}
const STATUS_ERRORS = Object.freeze({401:'unauthorized',403:'forbidden',404:'unavailable',409:'state_conflict',429:'rate_limited'});
export function createTeacherReviewApi({ auth, base, review = false, onlineConfig, documentOrigin, fetchImpl = globalThis.fetch }) {
  const online = allowsOnlineTeacher(onlineConfig, documentOrigin) && base === onlineConfig.apiUrl;
  const endpoint = auth?.kind === 'live' && typeof auth.authorizedFetch === 'function'
    ? (online ? base + '/v1/multi-teacher/application' : review === true ? localEndpoint(base) : null) : null;
  async function call(method) {
    if (!endpoint) return fail('unavailable');
    if (online && !await probeOnlineTeacher(onlineConfig, documentOrigin, fetchImpl)) return fail('unavailable');
    try {
      const response = await auth.authorizedFetch(endpoint, {
        method, cache: 'no-store', redirect: 'error', credentials: 'omit',
        signal: AbortSignal.timeout(10000),
        headers: method === 'POST' ? { Accept: 'application/json', 'Content-Type': 'application/json' } : { Accept: 'application/json' },
        ...(method === 'POST' ? { body: '{}' } : {}),
      });
      if (!response.ok) return fail(STATUS_ERRORS[response.status] || 'unavailable');
      const envelope = await response.json();
      const row = envelope?.data;
      if (method === 'GET') {
        if (applicationView(row).state === 'unavailable') return fail('invalid_response');
        return { ok: true, data: row.status === 'none' ? {status:'none'} : row.status === 'legacy_owner' ? {status:row.status,teacherStatus:row.teacherStatus} : {status:row.status,id:row.id,teacherStatus:row.teacherStatus} };
      }
      if (row?.status !== 'pending' || !validId(row.id)) return fail('invalid_response');
      return { ok:true, data:{ status:'pending',id:row.id } };
    } catch { return fail('unavailable'); }
  }
  return Object.freeze({ getStatus: () => call('GET'), request: () => call('POST') });
}

// Shared view session: serialize requests, discard results from signed-out
// sessions and re-read authoritative status after every attempted mutation.
// No optimistic approval and no automatic retry of writes.
export function createTeacherApplicationSession(api, onChange = () => {}) {
  let epoch = 0, signedIn = false, busy = false, row = null, error = null;
  const snapshot = () => ({ signedIn, busy, view:applicationView(row), error });
  const emit = () => onChange(snapshot());
  const current = generation => signedIn && epoch === generation;
  async function operate(write) {
    if (!signedIn || busy || (write && !applicationView(row).canApply)) return false;
    const generation = epoch;
    busy = true;
    error = null;
    row = null;
    emit();
    try {
      if (write) {
        const result = await api.request();
        if (!current(generation)) return false;
        if (!result.ok) error = result.code || 'unavailable';
      }
      const result = await api.getStatus();
      if (!current(generation)) return false;
      if (!result.ok) error = result.code || 'unavailable';
      else if (applicationView(result.data).state === 'unavailable') error = 'invalid_response';
      else row = result.data;
      return !error;
    } catch {
      if (current(generation)) error = 'unavailable';
      return false;
    } finally {
      if (current(generation)) { busy = false; emit(); }
    }
  }
  return Object.freeze({
    snapshot,
    start() { epoch++; signedIn = true; busy = false; row = null; error = null; return operate(false); },
    stop() { epoch++; signedIn = false; busy = false; row = null; error = null; emit(); },
    refresh: () => operate(false),
    request: () => operate(true),
  });
}

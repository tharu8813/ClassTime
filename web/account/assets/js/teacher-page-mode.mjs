// Local browser review and separately opted-in private development profile.
// Local review: both services must be behind the SAME
// disposable loopback origin as the document. Never trust a configured site URL
// as evidence of the actual document origin. No URL query enables this mode.
function origin(value,rootOnly=true){
  try{
    const u=new URL(value);
    if(!['http:','https:'].includes(u.protocol)||!['127.0.0.1','localhost','[::1]'].includes(u.hostname)||
      u.username||u.password||u.search||u.hash||(rootOnly&&u.pathname!=='/'))return null;
    return u.origin;
  }catch{return null;}
}
export const ONLINE_TEACHER_PROFILE = 'private-multi-teacher-v1';
export const ONLINE_TEACHER_ENDPOINTS = Object.freeze({
  account: 'https://account-dev.class-time.app',
  api: 'https://api-dev.class-time.app',
  auth: 'https://ubwtikzzocuusknonxwp.supabase.co',
});
const online = ONLINE_TEACHER_ENDPOINTS;
export function allowsOnlineTeacher(config, documentOrigin) {
  return config?.mode === 'live' && config.features?.teacherReview === ONLINE_TEACHER_PROFILE &&
    documentOrigin === online.account && config.siteRoot === online.account &&
    config.apiUrl === online.api && config.supabaseUrl === online.auth &&
    /^sb_publishable_[A-Za-z0-9_-]{20,200}$/.test(config.publishableKey ?? '') &&
    config.publishableKey !== ['sb','publishable','classtime_fixture_only'].join('_');
}
// Unauthenticated compatibility probe, not a grant of authority. Check before
// enabling credentials and again before each authenticated application call.
export async function probeOnlineTeacher(config, documentOrigin, fetchImpl = globalThis.fetch) {
  if (!allowsOnlineTeacher(config, documentOrigin) || typeof fetchImpl !== 'function') return false;
  try {
    const r = await fetchImpl(online.api + '/v1/health', {
      method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    const allowed = r.status === 200 && !r.redirected &&
      r.headers.get('X-ClassTime-Classroom') === ONLINE_TEACHER_PROFILE;
    await r.body?.cancel();
    return allowed;
  } catch { return false; }
}
export function teacherPageMode(config,documentOrigin){
  if(config?.mode==='mock')return 'mock';
  if(allowsOnlineTeacher(config,documentOrigin))return 'online';
  if(config?.mode!=='live'||config.features?.teacherReview!=='local')return 'disabled';
  const actual=origin(documentOrigin);
  if(!actual||origin(config.apiUrl)!==actual||origin(config.supabaseUrl)!==actual||origin(config.siteRoot,false)!==actual)return 'disabled';
  return 'local';
}

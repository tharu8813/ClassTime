// Separate online review candidate. The current Worker explicitly advertises
// disabled admin mail; no real credentials are sent until a separately
// approved server advertises readiness. Server proof remains authoritative.
export const ONLINE_ADMIN_PROFILE='private-multi-teacher-v1';
export const ONLINE_ADMIN_ENDPOINTS=Object.freeze({
  admin:'https://admin-dev.class-time.app',
  api:'https://api-dev.class-time.app',
  auth:'https://ubwtikzzocuusknonxwp.supabase.co',
});
export function allowsOnlineAdmin(config,documentOrigin){
  const fixed=ONLINE_ADMIN_ENDPOINTS;
  return config?.teacherReview===ONLINE_ADMIN_PROFILE&&documentOrigin===fixed.admin&&
    config.apiBaseUrl===fixed.api&&config.authBaseUrl===fixed.auth&&
    typeof config.publishableKey==='string'&&/^sb_publishable_[A-Za-z0-9_-]{20,200}$/.test(config.publishableKey)&&
    config.publishableKey!==['sb','publishable','classtime_fixture_only'].join('_');
}
export async function probeOnlineAdmin(config,documentOrigin,fetchImpl=globalThis.fetch){
  if(!allowsOnlineAdmin(config,documentOrigin)||typeof fetchImpl!=='function')return false;
  try{
    const r=await fetchImpl(ONLINE_ADMIN_ENDPOINTS.api+'/v1/health',{
      method:'GET',cache:'no-store',redirect:'error',credentials:'omit',signal:AbortSignal.timeout(5000),
    });
    const ready=r.status===200&&!r.redirected&&
      r.headers.get('X-ClassTime-Classroom')===ONLINE_ADMIN_PROFILE&&
      r.headers.get('X-ClassTime-Admin-Auth')==='ready';
    await r.body?.cancel();
    return ready;
  }catch{return false;}
}

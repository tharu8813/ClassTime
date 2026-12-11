// Local-only browser review gate. Both services must be behind the SAME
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
export function teacherPageMode(config,documentOrigin){
  if(config?.mode==='mock')return 'mock';
  if(config?.mode!=='live'||config.features?.teacherReview!=='local')return 'disabled';
  const actual=origin(documentOrigin);
  if(!actual||origin(config.apiUrl)!==actual||origin(config.supabaseUrl)!==actual||origin(config.siteRoot,false)!==actual)return 'disabled';
  return 'local';
}

// Test-only transport. Worker compatibility date 2026-12-07 does not
// enable redirect:'error' by default. Do not forward credentials on redirects.
export async function fetchWithoutRedirect(url:string,init:RequestInit|undefined,transport:typeof fetch=globalThis.fetch):Promise<Response>{
 const response=await transport(url,{...init,redirect:'manual'});
 if([301,302,303,307,308].includes(response.status)){
  await response.body?.cancel();
  throw new Error('Fixture upstream redirect denied');
 }
 return response;
}

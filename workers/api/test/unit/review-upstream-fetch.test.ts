import { describe,expect,it } from 'vitest';
import { fetchWithoutRedirect } from '../integration/review-upstream-fetch.ts';

describe('local review upstream transport',()=>{
 const url='http://127.0.0.1:54321/rest/v1/rpc/verify_live_session';
 it.each([301,302,303,307,308])('rejects redirect %i without following it',async status=>{
  const calls:string[]=[];
  const response=new Response('redirect',{status,headers:{Location:'https://not-a-real-provider.invalid/'}});
  const transport:typeof fetch=async(input,init)=>{
   calls.push(String(input));
   expect(init?.redirect).toBe('manual');
   expect(init?.method).toBe('POST');
   return response;
  };
  await expect(fetchWithoutRedirect(url,{method:'POST',redirect:'follow'},transport)).rejects.toThrow('Fixture upstream redirect denied');
  expect(calls).toEqual([url]);
  expect(response.bodyUsed).toBe(true);
 });
 it.each([200,304,403,503])('preserves non-redirect upstream status %i',async status=>{
  const response=new Response(status===304?null:'fixture',{status});
  const transport:typeof fetch=async(_input,init)=>{
   expect(init?.redirect).toBe('manual');
   return response;
  };
  expect(await fetchWithoutRedirect(url,undefined,transport)).toBe(response);
 });
});

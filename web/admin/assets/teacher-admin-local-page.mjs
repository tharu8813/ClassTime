import {createAdminLocalAuth} from './teacher-admin-local-auth.mjs';
import {createAdminTeacherReviewApi,createAdminTeacherReviewSession} from './teacher-admin-review-api.mjs';
const $=id=>document.getElementById(id);
const config=globalThis.CLASSTIME_ADMIN_CONFIG;
const auth=createAdminLocalAuth({config,documentOrigin:globalThis.location?.origin});
if(auth){
 const api=createAdminTeacherReviewApi({auth,base:config.apiBaseUrl,review:true});
 const messages={unauthorized:'로그인이 필요합니다.',forbidden:'관리 권한 또는 추가 인증을 확인하세요.',incorrect:'코드가 일치하지 않습니다.',rate_limited:'요청 제한에 도달했습니다.',conflict:'상태가 변경되었습니다.',proof_required:'추가 인증이 필요합니다.'};
 const session=createAdminTeacherReviewSession({auth,api,onChange:render});
 function render(state){
  $('disabled-status').hidden=true;
  $('login-form').hidden=state.signedIn;
  for(const id of ['login-email','login-password','login-button'])$(id).disabled=state.signedIn||state.busy;
  $('logout-button').hidden=!state.signedIn;$('logout-button').disabled=!state.signedIn;
  $('auth-status').textContent=state.signedIn?(state.verified?'추가 인증 완료':'추가 인증 필요'):'로그인 필요';
  $('proof-panel').hidden=!state.signedIn;
  $('issue-code').disabled=!state.signedIn||state.busy;
  $('verify-form').hidden=!state.challenge;
  $('verify-code').disabled=!state.challenge||state.busy;
  $('verify-button').disabled=!state.challenge||state.busy;
  $('challenge-info').textContent=state.challenge?'만료: '+new Date(state.challenge.expiresAtMs).toLocaleString('ko-KR'):'';
  $('applications-panel').hidden=!state.verified;
  $('refresh-button').disabled=!state.verified||state.busy;
  $('applications-list').replaceChildren();
  $('action-status').textContent=state.error?(messages[state.error]||'요청을 처리하지 못했습니다.'):state.busy?'처리 중…':'';
  if(!state.verified||state.busy)return;
  for(const row of state.items){
   const item=document.createElement('div');item.className='ops-card-sub';
   const name=document.createElement('strong');name.textContent=row.displayName;
   const date=document.createElement('p');date.textContent=new Date(row.requestedAt).toLocaleString('ko-KR');
   item.append(name,date);
   for(const [decision,label] of [['approved','승인'],['rejected','거절']]){
    const button=document.createElement('button');button.type='button';button.className='ops-btn';button.textContent=label;
    button.addEventListener('click',()=>{if(window.confirm(label+' 작업을 진행할까요?'))void session.decide(row.id,decision);});
    item.append(button);
   }
   $('applications-list').append(item);
  }
  if(!state.items.length)$('applications-list').textContent='승인 대기 신청이 없습니다.';
 }
 $('login-form').addEventListener('submit',e=>{
  e.preventDefault();
  const email=$('login-email').value,password=$('login-password').value;
  $('login-password').value='';
  void session.signIn(email,password);
 });
 $('logout-button').addEventListener('click',()=>{$('verify-code').value='';$('login-password').value='';void session.signOut();});
 $('issue-code').addEventListener('click',()=>{$('verify-code').value='';void session.issue();});
 $('verify-form').addEventListener('submit',e=>{e.preventDefault();const code=$('verify-code').value;$('verify-code').value='';void session.verify(code);});
 $('refresh-button').addEventListener('click',()=>void session.refresh());
 // Only update time-sensitive visibility when the challenge/proof expires.
 let previous='';
 setInterval(()=>{const state=session.snapshot();const key=JSON.stringify([state.verified,state.challenge?.expiresAtMs]);if(key!==previous){previous=key;render(state);}},1000);
 render(session.snapshot());
}

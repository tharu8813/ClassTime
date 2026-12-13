import { createTeacherAdminPreview, PREVIEW_CODE } from './teacher-admin-preview.mjs';
const model=createTeacherAdminPreview();
const $=id=>document.getElementById(id);
const names={pending:'승인 대기',active:'활성',suspended:'정지',revoked:'철회',rejected:'거절',approved:'승인'};
const messages={reauthenticate:'가상 운영자 로그인을 다시 진행하세요.',cooldown:'코드 재발급은 1분 후 가능합니다.',expired:'코드가 만료되었거나 사용할 수 없습니다.',locked:'입력 횟수를 초과했습니다. 코드를 다시 발급하세요.',incorrect:'가상 코드가 일치하지 않습니다.',proof_required:'추가 인증이 필요합니다.',conflict:'현재 상태에서는 변경할 수 없습니다.'};
function report(result) {
  $('action-status').textContent=result.ok?'가상 작업이 완료되었습니다.':(messages[result.code]||'처리할 수 없습니다.');
  render();
}
function card(title,body) {
  const el=document.createElement('div');el.className='ops-card-sub';
  const heading=document.createElement('strong');heading.textContent=title;
  const p=document.createElement('p');p.textContent=body;p.className='ops-muted';
  el.append(heading,p);return el;
}
function action(label,run) {
  const btn=document.createElement('button');btn.type='button';btn.className='ops-btn';btn.textContent=label;
  btn.addEventListener('click',()=>{if(window.confirm(label+' 작업을 가상 계정에 적용할까요?'))report(run());});
  return btn;
}
function render() {
  const state=model.snapshot();
  $('preview-login').textContent=state.signedIn?'가상 운영자 재로그인':'가상 운영자 로그인';
  $('preview-logout').disabled=!state.signedIn;
  $('auth-status').textContent=state.verified?'추가 인증 완료 (미리보기)':state.signedIn?'추가 인증 필요':'가상 세션 없음';
  $('proof-panel').hidden=!state.signedIn;
  $('issue-code').disabled=!state.fresh;
  $('verify-form').hidden=!state.challenge;
  $('challenge-info').textContent=state.challenge?'가상 코드: '+PREVIEW_CODE+' · 남은 입력 횟수 '+state.challenge.remaining:'';
  $('teachers-panel').hidden=!state.verified;
  for(const id of ['teacher-metrics','pending-list','teacher-list','audit-list'])$(id).replaceChildren();
  if(!state.verified)return;
  for(const status of ['pending','active','suspended','revoked']){
    $('teacher-metrics').append(card(names[status],state.rows.filter(r=>r.status===status).length+'명'));
  }
  for(const row of state.rows){
    const item=card(row.name,names[row.status]);
    const actions=document.createElement('div');actions.className='ops-row';
    if(row.status==='pending'){
      actions.append(action('승인',()=>model.decide(row.id,'approved')),action('거절',()=>model.decide(row.id,'rejected')));
    }else if(row.status==='active'||row.status==='suspended'){
      actions.append(row.status==='active'?action('권한 정지',()=>model.changeStatus(row.id,'suspended')):action('권한 복구',()=>model.changeStatus(row.id,'active')),action('권한 철회',()=>model.changeStatus(row.id,'revoked')));
    }
    item.append(actions);$(row.status==='pending'?'pending-list':'teacher-list').append(item);
  }
  if(!state.rows.some(r=>r.status==='pending'))$('pending-list').append(card('대기 신청 없음','모든 가상 신청이 처리되었습니다.'));
  for(const entry of state.audit)$('audit-list').append(card(entry.name+' · '+names[entry.action],new Date(entry.at).toLocaleString('ko-KR')));
  if(!state.audit.length)$('audit-list').append(card('기록 없음','가상 승인 또는 권한 변경 작업이 여기에 표시됩니다.'));
}
$('preview-login').addEventListener('click',()=>{ $('preview-code').value=''; report(model.signIn()); });
$('preview-logout').addEventListener('click',()=>{ $('preview-code').value=''; report(model.signOut()); });
$('issue-code').addEventListener('click',()=>{ $('preview-code').value=''; report(model.issue()); });
$('verify-form').addEventListener('submit',e=>{e.preventDefault();const code=$('preview-code').value;$('preview-code').value='';report(model.verify(code));});
let last='';
setInterval(()=>{const s=model.snapshot();const key=JSON.stringify([s.signedIn,s.fresh,s.verified,s.challenge?.expiresAt,s.challenge?.remaining]);if(key!==last){last=key;render();}},1000);
render();

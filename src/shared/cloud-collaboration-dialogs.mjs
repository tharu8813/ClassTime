// Review-only dialog factory. The caller supplies an account-bound IPC port;
// no default transport, no new production channel exposure.
import {el,action,labeled,createDialog,closeDialog} from './dom.mjs';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const validId=v=>typeof v==='string'&&UUID.test(v)&&v!=='00000000-0000-0000-0000-000000000000';
export function createCollaborationDialogs({review=false,invoke,isCurrent,onChanged=()=>{},now=Date.now}={}){
 if(review!==true||typeof invoke!=='function'||typeof isCurrent!=='function')return null;
 let active=null;
 function open(title){
  if(active||!isCurrent())return null;
  const previous=document.activeElement;
  const dialog=createDialog('app-settings-dialog',{label:title});
  const body=el('div','lesson-settings-body');
  const heading=el('h2','',title);
  const status=el('p','small-muted');status.setAttribute('role','status');
  const footer=el('footer','lesson-settings-foot');
  let closed=false,busy=false;
  const close=()=>{if(closed)return;closed=true;active=null;closeDialog(dialog,previous);};
  const current=()=>!closed&&isCurrent();
  const dismiss=action('닫기',close,'button subtle');
  footer.append(dismiss);dialog.append(heading,body,status,footer);
  dialog.addEventListener('cancel',e=>{e.preventDefault();close();});
  dialog.addEventListener('close',close);
  document.body.append(dialog);active=close;
  if(typeof dialog.showModal==='function')dialog.showModal();else dialog.open=true;
  async function run(fn){
   if(!current()||busy)return;
   busy=true;status.textContent='처리 중…';
   try{await fn(current);}
   catch{if(current())status.textContent='요청을 처리하지 못했습니다. 다시 확인하세요.';}
   finally{busy=false;if(!closed&&!isCurrent())close();}
  }
  return {body,status,close,run,current};
 }
 function invite({workspaceId,title}={}){
  if(!validId(workspaceId))return;
  const d=open('교사 초대');if(!d)return;
  d.body.append(el('p','',title||'강의'),el('p','small-muted','승인된 교사의 계정 ID(UUID)를 입력하세요. 교사 검색 기능은 아직 준비 중입니다.'));
  const field=labeled('교사 계정 ID','');field.input.maxLength=36;
  const submit=action('초대 보내기',()=>d.run(async current=>{
    const teacherId=field.input.value.trim().toLowerCase();
    if(!validId(teacherId)){d.status.textContent='올바른 계정 ID를 입력하세요.';return;}
    submit.disabled=true;
    try{
     const r=await invoke('cloud:workspace-collaboration-invite',{workspaceId,teacherId});
     if(!current())return;
     if(r?.ok!==true){d.status.textContent='초대하지 못했습니다. 권한과 계정 ID를 확인하세요.';return;}
     d.status.textContent='초대를 등록했습니다. 상대방의 수락이 필요합니다.';
     field.input.value='';onChanged();
    }finally{if(current())submit.disabled=false;}
  }),'button primary');
  d.body.append(field.wrap,submit);field.input.focus?.();
 }
 function inbox(){
  const d=open('교사 초대함');if(!d)return;
  const list=el('div','cloud-workspace-list');
  const refresh=action('새로 고침',()=>d.run(load),'button subtle');
  d.body.append(refresh,list);
  async function load(current){
   list.replaceChildren();refresh.disabled=true;
   try{
    const r=await invoke('cloud:workspace-collaboration-inbox',{});
    if(!current())return;
    if(r?.ok!==true||!Array.isArray(r.items)){d.status.textContent='초대 목록을 불러오지 못했습니다.';return;}
    d.status.textContent=r.items.length?'받은 초대 '+r.items.length+'개':'받은 초대가 없습니다.';
    for(const item of r.items){
     if(!validId(item.id))continue;
     const row=el('div','cloud-workspace-row');
     const main=el('div','cloud-workspace-row-main');
     main.append(el('strong','',item.title),el('p','small-muted','만료: '+new Date(item.expiresAt).toLocaleString('ko-KR')));
     row.append(main);
     for(const [decision,label] of [['accepted','수락'],['declined','거절']]){
      const btn=action(label,()=>d.run(async current=>{
       if(Date.parse(item.expiresAt)<=now()){d.status.textContent='만료된 초대입니다.';return;}
       list.replaceChildren();
       const result=await invoke('cloud:workspace-collaboration-respond',{invitationId:item.id,decision});
       if(!current())return;
       if(result?.ok!==true){d.status.textContent='초대 응답에 실패했습니다. 새로 고침하세요.';return;}
       await load(current);
       if(current()){d.status.textContent=result.status==='expired'?'초대가 만료되었습니다.':decision==='accepted'?'초대를 수락했습니다.':'초대를 거절했습니다.';onChanged();}
      }),'button subtle compact');
      btn.disabled=Date.parse(item.expiresAt)<=now();row.append(btn);
     }
     list.append(row);
    }
   }finally{if(current())refresh.disabled=false;}
  }
  void d.run(load);
 }
 return Object.freeze({enabled:true,onInvite:invite,onInbox:inbox,dispose(){active?.();}});
}

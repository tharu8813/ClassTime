// Review-only dialog factory. The caller supplies an account-bound IPC port;
// no default transport, no new production channel exposure.
import {el,action,labeled,closeDialog,confirmAction} from './dom.mjs';
import {createOnlineDialog} from './online-ui.mjs';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const validId=v=>typeof v==='string'&&UUID.test(v)&&v!=='00000000-0000-0000-0000-000000000000';
export function createCollaborationDialogs({review=false,invoke,isCurrent,onChanged=()=>{},now=Date.now}={}){
 if(review!==true||typeof invoke!=='function'||typeof isCurrent!=='function')return null;
 let active=null;
 function open(title,subtitle=''){
  if(active||!isCurrent())return null;
  const previous=document.activeElement;
  const ui=createOnlineDialog({id:'cloud-collaboration-title',title,subtitle,compact:true});
  const {dialog,body}=ui;
  const status=el('p','small-muted');status.setAttribute('role','status');
  let closed=false,busy=false;
  const close=()=>{if(closed)return;closed=true;active=null;closeDialog(dialog,previous);};
  const current=()=>!closed&&isCurrent();
  const dismiss=action('닫기',close,'button subtle');
  // Results stay beside the buttons; `actions` adds the main one.
  const actions=(...buttons)=>{ui.setFooter({start:[status],buttons:[dismiss,...buttons]});};
  actions();
  dialog.addEventListener('cancel',e=>{e.preventDefault();close();});
  dialog.addEventListener('close',close);
  active=close;ui.open();
  async function run(fn){
   if(!current()||busy)return;
   busy=true;status.textContent='처리하는 중…';
   try{await fn(current);}
   catch{if(current())status.textContent='처리하지 못했습니다. 잠시 후 다시 시도하세요.';}
   finally{busy=false;if(!closed&&!isCurrent())close();}
  }
  return {body,status,close,run,current,actions};
 }
 function invite({workspaceId,title}={}){
  if(!validId(workspaceId))return;
  const d=open('교사 초대',`「${title||'강의'}」을(를) 함께 관리할 교사를 초대합니다.`);if(!d)return;
  const field=labeled('교사 이름','');field.input.maxLength=80;field.input.placeholder='두 글자 이상 입력하세요';
  const list=el('div','online-list');
  let generation=0,selected=null;
  const clearSelection=()=>{generation++;selected=null;list.replaceChildren();submit.disabled=true;};
  const submit=action('초대 보내기',()=>d.run(async current=>{
    if(!selected||selected.generation!==generation||field.input.value.trim()!==selected.query)return;
    const teacher=selected;
    clearSelection();
    const r=await invoke('cloud:workspace-collaboration-invite',{workspaceId,teacherId:teacher.id});
    if(!current())return;
    if(r?.ok!==true||!validId(r.invitation?.id)){d.status.textContent='초대하지 못했습니다. 다시 검색하세요.';return;}
    d.status.textContent='초대를 보냈습니다. 상대가 수락하면 함께 관리할 수 있습니다.';
    field.input.value='';onChanged();
  }),'button primary');
  submit.disabled=true;
  const search=action('검색',()=>d.run(async current=>{
    clearSelection();
    const query=field.input.value.trim(),g=generation;
    if(query.length<2||query.length>80||/[\u0000-\u001f\u007f@]/.test(query)){d.status.textContent='교사 이름을 두 글자 이상 입력하세요.';return;}
    search.disabled=true;
    try{
     const r=await invoke('cloud:workspace-collaboration-search',{workspaceId,query});
     if(!current()||g!==generation||field.input.value.trim()!==query)return;
     if(r?.ok!==true||!Array.isArray(r.items)||r.items.length>20){d.status.textContent='검색하지 못했습니다. 잠시 후 다시 시도하세요.';return;}
     const seen=new Set();
     if(r.items.some(item=>!validId(item?.id)||seen.has(item.id)||typeof item.displayName!=='string'||!item.displayName.trim()||item.displayName.length>100||item.displayName.includes('@')||!seen.add(item.id))){d.status.textContent='검색 결과를 확인할 수 없습니다.';return;}
     d.status.textContent=r.items.length?'검색 결과 '+r.items.length+'명':'검색 결과가 없습니다.';
     for(const item of r.items){
      const btn=action(item.displayName,()=>{
       if(!current()||g!==generation||field.input.value.trim()!==query)return;
       selected={id:item.id,query,generation:g};
       submit.disabled=false;
       for(const row of list.children){const on=row===btn;row.classList.toggle('selected',on);row.setAttribute('aria-pressed',String(on));}
       d.status.textContent=item.displayName+' 교사를 선택했습니다.';
      },'online-row');
      btn.setAttribute('aria-pressed','false');
      list.append(btn);
     }
    }finally{if(current())search.disabled=false;}
  }),'button','search');
  field.input.addEventListener('input',()=>{clearSelection();d.status.textContent='검색을 눌러 교사를 고르세요.';});
  field.input.addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.isComposing){event.preventDefault();search.click?.();}});
  const searchRow=el('div','online-field-row');searchRow.append(field.wrap,search);
  d.body.append(searchRow,list);d.actions(submit);field.input.focus?.();
 }
 function inbox(){
  const d=open('교사 초대함','수락하면 그 강의를 함께 관리합니다.');if(!d)return;
  const list=el('div','online-list');
  let rowGeneration=0;
  const refresh=action('새로 고침',()=>d.run(load),'button subtle compact','refresh');
  d.body.append(refresh,list);
  async function load(current){
   const g=++rowGeneration;
   list.replaceChildren();refresh.disabled=true;
   try{
    const r=await invoke('cloud:workspace-collaboration-inbox',{});
    if(!current())return;
    if(r?.ok!==true||!Array.isArray(r.items)){d.status.textContent='초대 목록을 불러오지 못했습니다.';return;}
    d.status.textContent=r.items.length?'받은 초대 '+r.items.length+'개':'받은 초대가 없습니다.';
    for(const item of r.items){
     if(!validId(item.id))continue;
     const row=el('div','online-row');
     const main=el('div','online-row-main');
     main.append(el('strong','online-row-title',item.title),el('p','small-muted',new Date(item.expiresAt).toLocaleString('ko-KR')+'까지 수락할 수 있습니다.'));
     row.append(main);
     for(const [decision,label] of [['declined','거절'],['accepted','수락']]){
      const btn=action(label,()=>d.run(async current=>{
       if(g!==rowGeneration)return;
       if(Date.parse(item.expiresAt)<=now()){d.status.textContent='만료된 초대입니다.';return;}
       rowGeneration++;list.replaceChildren();
       const result=await invoke('cloud:workspace-collaboration-respond',{invitationId:item.id,decision});
       if(!current())return;
       if(result?.ok!==true){d.status.textContent='응답을 보내지 못했습니다. 새로 고침한 뒤 다시 시도하세요.';return;}
       await load(current);
       if(current()){d.status.textContent=result.status==='expired'?'초대가 만료되었습니다.':decision==='accepted'?'초대를 수락했습니다.':'초대를 거절했습니다.';onChanged();}
      }),decision==='accepted'?'button compact':'button subtle compact');
      btn.disabled=Date.parse(item.expiresAt)<=now();row.append(btn);
     }
     list.append(row);
    }
   }finally{if(current())refresh.disabled=false;}
  }
  void d.run(load);
 }
 function roster({workspaceId,title}={}){
  if(!validId(workspaceId))return;
  const d=open('공동 관리 교사',`「${title||'강의'}」`);if(!d)return;
  let cursor=null,rowGeneration=0;
  const list=el('div','online-list');
  const refresh=action('새로 고침',()=>d.run(current=>load(current,null)),'button subtle compact','refresh');
  const next=action('다음 페이지',()=>d.run(current=>load(current,cursor)),'button subtle');
  next.disabled=true;
  d.body.append(refresh,list,next);
  async function load(current,pageCursor){
   const g=++rowGeneration;
   list.replaceChildren();cursor=null;next.disabled=true;refresh.disabled=true;
   try{
    const r=await invoke('cloud:workspace-collaboration-roster',{workspaceId,cursor:pageCursor});
    if(!current())return false;
    if(r?.ok!==true||!Array.isArray(r.items)||r.items.length>50||
      (r.nextCursor!==null&&!validId(r.nextCursor))){d.status.textContent='공동 관리 목록을 불러오지 못했습니다.';return false;}
    cursor=r.nextCursor;next.disabled=cursor===null;
    d.status.textContent=r.items.length?r.items.length+'명':'함께 관리하는 교사가 없습니다.';
    for(const item of r.items){
     if(!validId(item.id)||!['pending','accepted'].includes(item.status))continue;
     const row=el('div','online-row');
     const main=el('div','online-row-main');
     main.append(el('strong','online-row-title',item.displayName),el('p','small-muted',item.status==='pending'?'수락 대기 중':item.eligible?'공동 관리 중':'계정 이용 제한'));
     if(item.status==='pending')main.append(el('p','small-muted','초대 만료: '+new Date(item.expiresAt).toLocaleString('ko-KR')));
     row.append(main);
     const label=item.status==='pending'?'초대 취소':'공동 관리 끝내기';
     const end=action(label,()=>d.run(async current=>{
      if(g!==rowGeneration)return;
      if(!await confirmAction(item.status==='pending'?item.displayName+' 교사에게 보낸 초대를 취소할까요?':item.displayName+' 교사와 공동 관리를 끝낼까요?',label,{warning:true,detail:'상대가 이미 초대를 수락했다면 공동 관리도 끝납니다. 상대의 PC에 저장된 파일은 지워지지 않습니다.'})||!current()||g!==rowGeneration)return;
      rowGeneration++;list.replaceChildren();next.disabled=true;cursor=null;
      const result=await invoke('cloud:workspace-collaboration-end',{invitationId:item.id});
      if(!current())return;
      if(result?.ok!==true||!['canceled','revoked'].includes(result.status)){d.status.textContent='처리하지 못했습니다. 목록을 새로 고침하세요.';return;}
      const refreshed=await load(current,null);
      if(current()){
       const message=(result.status==='revoked'?'공동 관리를 끝냈습니다.':'초대를 취소했습니다.')+(refreshed?'':' 목록을 다시 확인하세요.');
       d.status.textContent=message;
       onChanged(message);
      }
     }),'button subtle danger compact');
     row.append(end);list.append(row);
    }
    return true;
   }finally{if(current())refresh.disabled=false;}
  }
  void d.run(current=>load(current,null));
 }
 return Object.freeze({enabled:true,onInvite:invite,onInbox:inbox,onRoster:roster,dispose(){active?.();}});
}

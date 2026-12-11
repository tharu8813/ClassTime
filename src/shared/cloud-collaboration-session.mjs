// A manager must acquire this port before loading any account-specific rows,
// dispose it on account transition, and never rebind an existing dialog.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const validId=v=>typeof v==='string'&&UUID.test(v)&&v!=='00000000-0000-0000-0000-000000000000';
const channels=new Set(['invite','inbox','roster','search','respond','end'].map(x=>'cloud:workspace-collaboration-'+x));
const canceled=()=>({ok:false,error:{code:'sync_cancelled'}});
export async function bindCollaborationReview({review=false,invoke,isCurrent,loginGeneration}={}){
 if(review!==true||!Number.isSafeInteger(loginGeneration)||loginGeneration<0||typeof invoke!=='function'||typeof isCurrent!=='function'||!isCurrent())return null;
 let r;
 try{r=await invoke('cloud:workspace-collaboration-session',{loginGeneration});}catch{return null;}
 if(!isCurrent()||r?.ok!==true||!validId(r.reviewSessionId))return null;
 const reviewSessionId=r.reviewSessionId;
 let disposed=false;
 const current=()=>!disposed&&isCurrent();
 return Object.freeze({
  isCurrent:current,
  dispose(){disposed=true;},
  async invoke(channel,payload={}){
   if(!current()||!channels.has(channel))return canceled();
   const result=await invoke(channel,{...payload,reviewSessionId});
   return current()?result:canceled();
  }
 });
}

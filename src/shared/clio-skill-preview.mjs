import { el } from './dom.mjs';
import { svgIcon } from './icons.mjs';
import { typingSchedule, typedCount } from './tutor-selection.mjs';

const source = Object.freeze(['int total = 0;', 'for (int i = 1; i <= 3; i++) {', '    total += i;', '}', 'System.out.println(total);']);
const integerSource = Object.freeze(['int count = 2;', 'count += 3;', 'count *= 2;']);
const item = (line, note, extra = {}) => ({ file:'Main.java',startLine:line,endLine:line,source:source[line-1],note,...extra });
const definitions = {
  comment: { lines:source, target:3, comment:'// 현재 값을 합계에 더합니다.', label:'설명 주석 쓰는 중', description:'실제 주석을 타이핑하고 코드에 삽입합니다.' },
  highlight: { lines:source, target:3, label:'코드 강조하는 중', description:'관련 코드 위치로 이동하여 드래그로 강조합니다.' },
  note: { lines:source, target:3, note:'반복할 때마다 현재 i 값을 합계에 더해요.', label:'메모 남기는 중', description:'강조한 코드에 연결된 메모를 그린 뒤 설명을 타이핑합니다.' },
  relation: { lines:source, target:1, second:3, note:'합계 변수의 선언과 사용 위치예요.', label:'코드 관계·흐름 위치 표시 중', description:'서로 관련된 위치를 순서대로 표시하고 연결합니다.', items:[item(1,'합계 변수 선언'),item(3,'합계에 현재 값 더하기')] },
  focus: { lines:source, target:3, label:'코드 집중 위치 표시 중', description:'관련 없는 코드는 흐리게 표시하고 필요한 코드에 집중합니다.' },
  hint: { lines:source, target:3, label:'단계별 힌트 위치 표시 중', description:'학생이 힌트를 열면 커서가 관련 코드로 이동합니다.', items:[item(3,'합계에 무엇을 더하는지 살펴보세요.'),item(5,'출력하는 값의 역할을 생각해 보세요.')] },
  checklist: { lines:source,target:3,label:'학습 체크리스트 위치 표시 중',description:'점검 항목을 체크하고 코드 위치를 다시 확인합니다.',items:[item(1,'초기값 확인'),item(3,'반복문에서 값 변화 확인')] },
  trace: { lines:integerSource,target:1,label:'변수 변화 시각화 위치 표시 중',description:'단계별 정수 계산과 변수의 이전·현재 값을 표시합니다. 실제 실행값은 아닙니다.',items:integerSource.map((line,index)=>item(index+1,'제한된 정수 계산',{source:line,values:{count:[2,5,10][index]}})) },
  'error-trace': { lines:['int count = 0;', 'count += missing;', 'System.out.println(count);'],target:2,note:'missing 변수가 선언되었는지 확인하세요.',label:'오류 원인 추적 위치 표시 중',description:'현재 진단 메시지에서 관련 코드로 이동하여 원인을 확인합니다.',error:'컴파일 오류 · cannot find symbol: missing' },
  compare: { lines:['int count = 0;', 'count++;', 'System.out.println(count);'],target:2,label:'코드 수정 전후 비교 위치 표시 중',description:'직전 질문 이후 실제 수정한 코드와 현재 코드를 비교합니다.',items:[item(2,'변경된 코드입니다.',{source:'count++;',before:'count = count + 1;',after:'count++;',changeType:'replace',oldLine:2,newLine:2})] }
};
export const SKILL_PREVIEW_IDS = Object.freeze(Object.keys(definitions));
const clamp = (n,lo,hi) => Math.max(lo,Math.min(hi,n));
const smooth = t => { t=clamp(t,0,1); return t*t*(3-2*t); };
const lerp=(a,b,t)=>a+(b-a)*t;
export function skillPreviewPosition(menu,row,size,viewport) {
  const gap=10, pad=8, w=size.width,h=size.height;
  const left=menu.left-w-gap, right=menu.right+gap;
  const x=left>=pad?left:right+w<=viewport.width-pad?right:
    clamp(menu.left, pad, Math.max(pad,viewport.width-w-pad));
  const side=left>=pad || right+w<=viewport.width-pad;
  const above=menu.top-h-gap, below=menu.bottom+gap;
  const y=side?row.top:above>=pad?above:below+h<=viewport.height-pad?below:row.top;
  return {left:clamp(x,pad,Math.max(pad,viewport.width-w-pad)),top:clamp(y,pad,Math.max(pad,viewport.height-h-pad))};
}
function codeTokens(line) {
  return String(line).split(/(\/\/.*|\b(?:int|for|System|println)\b|\b\d+\b)/g).filter(Boolean).map(part=>{
    const kind=part.startsWith('//')?'comment':/^\d+$/.test(part)?'number':/^(int|for)$/.test(part)?'keyword':/^(System|println)$/.test(part)?'symbol':'';
    return el('span',kind?'clio-preview-token-'+kind:'',part);
  });
}
function makeScene(tool, factories, staticOnly = false) {
  const def=definitions[tool.id];
  if(!def)return null;
  const root=el('div','clio-preview-scene');
  const editor=el('div','monaco-editor clio-preview-editor');
  const tabs=el('div','clio-preview-tabs');tabs.append(svgIcon('code'),el('span','','Main.java'));
  const code=el('div','clio-preview-code');
  const rows=def.lines.map((line,index)=>{
    const row=el('div','clio-preview-line');
    const content=el('span','clio-preview-source');
    const selected=el('span','clio-code-selection'+(['comment','highlight','note'].includes(tool.id)?'':' clio-skill-'+tool.id));
    selected.classList.add('clio-preview-selection');
    selected.style.width='0%';
    content.append(selected,...codeTokens(line));
    row.append(el('span','clio-preview-number',index+1),content);code.append(row);
    return {row,content,selected};
  });
  editor.append(tabs,code);root.append(editor);
  const below=el('div','clio-preview-below');
  const note=el('div','clio-code-note clio-preview-note'+(['relation','error-trace'].includes(tool.id)?' clio-skill-'+tool.id:''));
  const noteHeader=el('div','clio-code-note-header');noteHeader.append(svgIcon('close'));
  const noteText=el('div','clio-code-note-text');
  const noteContent=el('span','clio-preview-note-content'),noteCaret=el('span','clio-code-note-caret',' ');
  noteText.append(noteContent,noteCaret);note.append(noteHeader,noteText);note.hidden=true;root.append(note);
  const line=el('div','clio-code-note-line clio-preview-note-line');line.hidden=true;root.append(line);
  const edge=el('div','clio-preview-edge');edge.hidden=true;root.append(edge);
  const typing=el('div','clio-typing-row clio-preview-typing');typing.hidden=true;
  const typed=el('span','clio-typing-text');typing.append(typed,el('span','clio-typing-caret'));
  if(def.comment)code.insertBefore(typing,rows[def.target-1].row);
  if(def.error)below.append(el('div','clio-preview-error',def.error));
  let card, boxes=[];
  const demoVisit=async()=>true;
  if(['hint','checklist'].includes(tool.id))card=factories.study?.(tool.id,def.items,demoVisit,staticOnly?{previewComplete:true}:undefined);
  else if(['trace','compare'].includes(tool.id))card=factories.visual?.(tool.id,def.items,demoVisit,staticOnly?{previewComplete:true}:undefined);
  else if(tool.id==='relation')card=factories.relation?.(def.items.map(focus=>({focus,show:el('button','','코드 보기')})));
  if(card) {
    below.append(card);
    boxes=Array.from(card.querySelectorAll?.('input[type="checkbox"]')||[]);
  }
  if(card||def.error)root.append(below);
  const cursor=el('div','clio-selection-cursor clio-preview-cursor has-status');
  const status=el('span','clio-cursor-status','살펴볼 코드 찾는 중');
  cursor.append(svgIcon('tutorPointer'),el('span','clio-cursor-name','클리오 AI'),status);root.append(cursor);
  const ripple=el('div','clio-click-ripple clio-preview-ripple');ripple.hidden=true;root.append(ripple);
  const letters=Array.from(def.note||def.comment||'');
  const schedule=typingSchedule(letters);
  let lastStep=-1;
  function point(element,end=false) {
    const r=element?.getBoundingClientRect?.(),b=root.getBoundingClientRect?.();
    if(!r||!b)return {x:28,y:44};
    return {x:clamp((end?r.right:r.left)-b.left,5,Math.max(5,b.width-15)),y:clamp(r.top-b.top+r.height*.55,5,Math.max(5,b.height-44))};
  }
  function place(p) { cursor.style.transform='translate3d('+p.x+'px,'+p.y+'px,0)';cursor.style.opacity='1';cursor.classList.toggle('is-near-right',p.x>(root.clientWidth||320)-118); }
  function fly(a,b,t) {const f=smooth(t);place({x:lerp(a.x,b.x,f),y:lerp(a.y,b.y,f)-Math.sin(Math.PI*f)*10});}
  const button = name => Array.from(card?.querySelectorAll?.('button')||[]).find(b=>b.textContent===name);
  function clickButton(name) { const b=button(name);if(b&&!b.disabled)b.dispatchEvent(new Event('click')); }
  function checkBox(index){const box=boxes[index];if(box&&!box.disabled&&!box.checked){box.checked=true;box.dispatchEvent(new Event('change'));}}
  function tick(time, staticOnly=false) {
    // Each stage only acts once. All targets are private, synthetic preview elements.
    const t=staticOnly?5200:time;
    const phase=t<650?0:t<1450?1:t<2300?2:t<3300?3:t<4400?4:5;
    const target=rows[def.target-1],second=def.second?rows[def.second-1]:null;
    const cardPoint=()=>point(card?.querySelector?.('button')||below);
    const start={x:Math.max(8,(root.clientWidth||320)-110),y:10};
    const p=point(target.content),q=point(target.content,true);
    const isCard=['hint','checklist','trace','compare'].includes(tool.id);
    if(!staticOnly&&phase!==lastStep){
      if(isCard&&phase>=2&&lastStep<2) {
        if(tool.id==='hint')clickButton('첫 번째 힌트 보기');
        if(tool.id==='checklist')checkBox(0);
      }
      if(tool.id==='trace'&&phase>=3&&lastStep<3)clickButton('다음 단계');
      if(tool.id==='trace'&&phase>=4&&lastStep<4)clickButton('다음 단계');
      if(tool.id==='hint'&&phase>=4&&lastStep<4)clickButton('다음 힌트 보기');
      if(tool.id==='checklist'&&phase>=4&&lastStep<4)checkBox(1);
      lastStep=phase;
    }
    let selected=0,activeRow=target;
    if(isCard){
      activeRow=tool.id==='trace'?rows[phase>=4?2:phase>=3?1:0]:tool.id==='hint'&&phase>=4?rows[4]:target;
      selected=phase>=2?1:0;
    } else if(tool.id!=='comment')selected=smooth((t-650)/800);
    for(const row of rows){
      row.selected.style.width=(row===activeRow?selected*100:row===second?smooth((t-2300)/800)*100:0)+'%';
      row.row.classList.toggle('clio-focus-dim',tool.id==='focus'&&t>=1450&&row!==target);
    }
    if(def.comment){
      typing.hidden=t<650;
      typing.classList.toggle('is-typing',t>=650&&t<2700);
      typed.textContent=letters.slice(0,typedCount(schedule,smooth((t-650)/2000))).join('');
    }
    if(def.note){
      note.hidden=t<1450;line.hidden=t<2300;
      const f=smooth((t-1450)/650);
      note.classList.toggle('is-drawing',t>=1450&&t<2100);
      note.style.setProperty('--clio-note-size',(f*100)+'%');
      note.classList.toggle('is-typing',t>=2100&&t<4200);
      noteContent.textContent=letters.slice(0,typedCount(schedule,smooth((t-2100)/2000))).join('');
      noteCaret.hidden=t<2100||t>=4200;
      if(t>=2300){
        const a=point(target.content),b=point(note);
        line.style.left=a.x+'px';line.style.top=a.y+'px';line.style.width=Math.hypot(b.x-a.x,b.y-a.y)+'px';line.style.transform='rotate('+Math.atan2(b.y-a.y,b.x-a.x)+'rad)';
      }
    }
    if(second&&t>=2800){
      const a=point(target.content,true),b=point(second.content,true);
      edge.hidden=false;edge.style.left=Math.min(a.x,b.x)+'px';edge.style.top=Math.min(a.y,b.y)+'px';edge.style.width=Math.max(16,Math.abs(a.x-b.x)+15)+'px';edge.style.height=Math.max(8,Math.abs(a.y-b.y))+'px';
    }
    if(def.error)rows[1].row.classList.add('clio-preview-diagnostic');
    status.textContent=t<650?'살펴볼 코드 찾는 중':t>=4400?'작업 완료':def.label;
    cursor.classList.toggle('is-dragging',!isCard&&!def.comment&&t>=650&&t<1450);
    if(staticOnly){cursor.style.opacity='0';return;}
    if(t<650)fly(start,isCard?cardPoint():p,t/650);
    else if(def.comment&&t<2700)place(point(typed,true));
    else if(t<1450)fly(isCard?cardPoint():p,isCard?point(activeRow.content):q,(t-650)/800);
    else if(t<2300)fly(q,def.note?point(note):point(activeRow.content),(t-1450)/850);
    else if(t<4400){
      if(def.comment)place(point(typed,true));
      else if(second&&t<3100)fly(q,point(second.content),(t-2300)/800);
      else if(second)place(point(second.content,true));
      else if(def.note)place(point(noteCaret.hidden?noteContent:noteCaret,true));
      else if(isCard&&t>=3300&&t<3650)fly(point(activeRow.content,true),cardPoint(),(t-3300)/350);
      else if(isCard&&t>=3650&&t<4150)fly(cardPoint(),point(activeRow.content),(t-3650)/500);
      else place(point(activeRow.content,true));
    }
    else fly(point(activeRow.content,true),start,(t-4400)/650);
    if(t>=5050)cursor.style.opacity=String(clamp((5500-t)/450,0,1));
    ripple.hidden=!(t>=650&&t<1000);ripple.style.left=p.x+'px';ripple.style.top=p.y+'px';
  }
  return {root,tick,description:def.description};
}
// Exactly one hover timer and one animation-frame loop; no API, workspace or code access.
export function createSkillHoverPreview({menu,factories={},delay=220}={}){
  let timer,frame,anchor,popup,serial=0;
  const stop=()=>{
    serial++;clearTimeout(timer);timer=undefined;
    if(frame!==undefined)globalThis.cancelAnimationFrame?.(frame);
    frame=undefined;anchor=null;popup?.remove();popup=null;
  };
  function show(tool,row){
    stop();anchor=row;const version=serial;
    timer=setTimeout(()=>{
      if(version!==serial||menu.hidden||!row.isConnected||!menu.contains(row))return;
      const menuBounds=menu.getBoundingClientRect(),rowBounds=row.getBoundingClientRect();
      if(rowBounds.bottom<=menuBounds.top||rowBounds.top>=menuBounds.bottom)return;
      const reduced=!!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches||!globalThis.requestAnimationFrame;
      const scene=makeScene(tool,factories,reduced);if(!scene)return;
      popup=el('aside','clio-skill-preview');popup.setAttribute('aria-hidden','true');popup.inert=true;
      const title=el('div','clio-preview-head');title.append(el('strong','',tool.label||tool.token),el('span','','동작 미리보기'));
      popup.append(title,scene.root,el('p','clio-preview-caption',scene.description));
      document.body.append(popup);
      const viewport={width:globalThis.innerWidth||document.documentElement?.clientWidth||800,height:globalThis.innerHeight||document.documentElement?.clientHeight||600};
      let lastHeight=-1;
      function layout(){
        if(!popup)return;
        const bounds=popup.getBoundingClientRect(),m=menu.getBoundingClientRect(),r=row.getBoundingClientRect();
        if(bounds.height===lastHeight)return;
        lastHeight=bounds.height;
        const position=skillPreviewPosition(m,r,bounds,viewport);
        popup.style.left=position.left+'px';popup.style.top=position.top+'px';
      }
      if(reduced){scene.tick(5200,true);layout();return;}
      layout();
      let began;
      function animate(now){
        if(version!==serial||menu.hidden||!row.isConnected||!menu.contains(row)){stop();return;}
        began??=now;const elapsed=now-began;
        scene.tick(Math.min(5500,elapsed));
        layout();
        if(elapsed<5500)frame=globalThis.requestAnimationFrame(animate);
        else frame=undefined;
      }
      frame=globalThis.requestAnimationFrame(animate);
    },delay);
  }
  return {show,hide:stop,scroll:()=>{if(popup)stop();},leave:row=>{if(anchor===row)stop();}};
}

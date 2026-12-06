import { el } from './dom.mjs';
import { svgIcon } from './icons.mjs';
import { createTypingSequence, typingFrame, typingDuration } from './tutor-selection.mjs';
import { NOTE_MOTION, rectanglePoint, rectanglePath, interpolatePoint, noteConnector, paintNoteConnector, relationStroke, RELATION_MOTION, localRect, createCursorBodyLanguage } from './clio-drawing-geometry.mjs';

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
export const PREVIEW_REPLAY_DELAY=1600;
const smooth = t => { t=clamp(t,0,1); return t*t*(3-2*t); };
const lerp=(a,b,t)=>a+(b-a)*t;
export function previewFlight(from,to,progress,arc=true) {
  if(progress<=0)return {...from};
  if(progress>=1)return {...to};
  const f=smooth(progress), lift=arc?Math.min(22,Math.hypot(to.x-from.x,to.y-from.y)*.12):0;
  return {x:lerp(from.x,to.x,f),y:lerp(from.y,to.y,f)-Math.sin(Math.PI*f)*lift};
}
export const previewRectanglePoint=rectanglePoint;
// Time is local to each segment. Even after a dropped frame, render the end
// of the current segment before beginning the next one.
export function createPreviewTimeline(steps, initial) {
  let index=0, began=null, previous=null, from={...initial}, current={...initial}, entered=false, local=0;
  const total=steps.reduce((sum,step)=>sum+step.duration,0)||1;
  return {
    // Overall 0..1 position across every segment, for the preview progress bar.
    get progress(){
      if(index>=steps.length)return 1;
      let done=0;for(let i=0;i<index;i++)done+=steps[i].duration;
      return clamp((done+local*steps[index].duration)/total,0,1);
    },
    tick(now) {
      const step=steps[index];
      if(!step)return {point:current,done:true};
      if(!entered){entered=true;began=now;from={...current};step.enter?.();}
      const p=clamp((now-began)/step.duration,0,1);local=p;
      const dt=previous===null?16.67:clamp(now-previous,0,64);previous=now;
      current=step.draw(p,from,current,dt)||current;
      if(p===1){step.finish?.();index++;entered=false;local=0;}
      return {point:current,done:index>=steps.length};
    }
  };
}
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
  const root=el('div','clio-preview-scene'+(def.note?' clio-preview-with-note':''));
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
  const noteHeader=el('div','clio-code-note-header');
  if(['relation','error-trace'].includes(tool.id))noteHeader.append(el('span','clio-skill-note-title',tool.label));
  noteHeader.append(svgIcon('close'));
  const noteText=el('div','clio-code-note-text');
  const noteContent=el('span','clio-preview-note-content'),noteCaret=el('span','clio-code-note-caret clio-preview-caret',' ');
  noteText.append(noteContent,noteCaret);note.append(noteHeader,noteText);note.hidden=true;root.append(note);
  const line=el('div','clio-code-note-line clio-preview-note-line');
  if(tool.id==='relation')line.classList.add('clio-skill-relation');
  line.hidden=true;root.append(line);
  const ns='http://www.w3.org/2000/svg';
  const edge=document.createElementNS(ns,'svg');edge.setAttribute('class','clio-preview-edge-svg');edge.setAttribute('aria-hidden','true');edge.style.display='none';
  const halo=document.createElementNS(ns,'path'),stroke=document.createElementNS(ns,'path'),dot=document.createElementNS(ns,'circle');
  halo.setAttribute('class','clio-preview-edge-halo');stroke.setAttribute('class','clio-preview-edge-stroke');dot.setAttribute('r','3');dot.setAttribute('fill','#38bdf8');
  edge.append(halo,stroke,dot);root.append(edge);
  const outline=document.createElementNS(ns,'svg');outline.setAttribute('class','clio-preview-note-outline'+(tool.id==='relation'?' clio-skill-relation':''));outline.style.display='none';
  const outlinePath=document.createElementNS(ns,'path');outline.append(outlinePath);root.append(outline);
  const typing=el('div','clio-typing-row clio-preview-typing');typing.hidden=true;
  const typed=el('span','clio-typing-text'),typingCaret=el('span','clio-typing-caret clio-preview-caret');typing.append(typed,typingCaret);
  if(def.comment){typing.hidden=false;typing.style.visibility='hidden';code.insertBefore(typing,rows[def.target-1].row);}
  if(def.error)below.append(el('div','clio-preview-error',def.error));
  let card, boxes=[];
  const demoVisit=async()=>true;
  if(['hint','checklist'].includes(tool.id))card=factories.study?.(tool.id,def.items,demoVisit,staticOnly?{previewComplete:true}:undefined);
  else if(['trace','compare'].includes(tool.id))card=factories.visual?.(tool.id,def.items,demoVisit,staticOnly?{previewComplete:true}:undefined);
  else if(tool.id==='relation')card=factories.relation?.(def.items.map(focus=>({focus,show:el('button','','코드 보기')})));
  if(card) {
    const slot=el('div','clio-preview-card-slot');
    // Reserve the final card height so revealing a hint cannot move the popup
    // or change the editor's coordinate space mid-flight.
    const reserve=!staticOnly&&['hint','checklist'].includes(tool.id)
      ? factories.study?.(tool.id,def.items,demoVisit,{previewComplete:true})
      : !staticOnly&&tool.id==='trace'?factories.visual?.(tool.id,def.items,demoVisit,{previewComplete:true}):null;
    if(reserve){reserve.classList.add('clio-preview-card-reserve');reserve.setAttribute('aria-hidden','true');slot.append(reserve);}
    slot.append(card);below.append(slot);
    boxes=Array.from(card.querySelectorAll?.('input[type="checkbox"]')||[]);
  }
  if(card||def.error)root.append(below);
  const cursor=el('div','clio-selection-cursor clio-preview-cursor has-status');
  const status=el('span','clio-cursor-status','살펴볼 코드 찾는 중');
  cursor.append(svgIcon('tutorPointer'),el('span','clio-cursor-name','클리오 AI'),status);root.append(cursor);
  const ripple=el('div','clio-click-ripple clio-preview-ripple');ripple.hidden=true;root.append(ripple);
  // This is a simulated student's pointer, never the actual OS mouse.
  // Only card actions use it; Clio retains its own independent code position.
  const studentCursor=el('div','clio-preview-student-cursor');
  studentCursor.setAttribute('aria-hidden','true');studentCursor.hidden=true;
  studentCursor.append(svgIcon('tutorPointer'),el('span','clio-preview-student-name','학생'));
  const studentRipple=el('div','clio-preview-student-ripple');studentRipple.hidden=true;
  root.append(studentRipple,studentCursor);
  // Coordinates are relative to the same containing block as the cursor.
  // Measure the tip, not the cursor nameplate; use real text/caret rectangles.
  const sceneWidth=()=>root.clientWidth||root.getBoundingClientRect().width;
  const sceneHeight=()=>root.clientHeight||root.getBoundingClientRect().height;
  const rectOf=element=>localRect(element.getBoundingClientRect(),root);
  function point(element,where='start'){
    if(!element?.getBoundingClientRect)return null;
    const r=rectOf(element),w=sceneWidth(),h=sceneHeight();
    if(!w||!h)return null;
    return {x:clamp(r.x+(where==='end'?r.width:where==='center'?r.width/2:0),2,Math.max(2,w-2)),
      y:clamp(r.y+r.height*.5,2,Math.max(2,h-2))};
  }
  const origin=()=>point(tabs,'end')||{x:28,y:12};
  let lastPosition=null, statusText='';
  const body=createCursorBodyLanguage(cursor);
  function say(text) {
    if(text===statusText)return;
    statusText=text;status.textContent=text;
    cursor.classList.toggle('is-complete',text==='작업 완료');
  }
  function place(p,opacity=1,now) {
    lastPosition=p;
    cursor.style.transform='translate3d('+p.x.toFixed(2)+'px,'+p.y.toFixed(2)+'px,0)';
    cursor.style.opacity=String(opacity);
    body.update(p,now);
    // Clio "Lens": a soft spotlight follows the AI pointer over the code.
    root.style.setProperty?.('--lens-x',p.x.toFixed(1)+'px');
    root.style.setProperty?.('--lens-y',p.y.toFixed(1)+'px');
    root.style.setProperty?.('--lens-on',String(opacity));
    // Keep the label inside the scene without changing the tip position.
    cursor.classList.toggle('is-near-right',p.x>(root.clientWidth||320)-118);
    cursor.classList.toggle('is-near-bottom',p.y>(root.clientHeight||220)-47);
  }
  const target=rows[def.target-1],second=def.second?rows[def.second-1]:null;
  const anchor=(row,where)=>()=>point(row.content,where);
  const startOf=row=>anchor(row,'start'),endOf=row=>anchor(row,'end');
  const button=name=>Array.from(card?.querySelectorAll?.('button')||[]).find(b=>b.textContent===name&&!b.disabled);
  const getButton=name=>()=>button(name);
  const checkBox=index=>()=>boxes[index];
  const codeButton=index=>()=>Array.from(card?.querySelectorAll?.('button')||[]).filter(b=>b.textContent==='코드 보기')[index];
  function clickButton(name){button(name)?.dispatchEvent(new Event('click'));}
  function check(index){const box=boxes[index];if(box&&!box.checked){box.checked=true;box.dispatchEvent(new Event('change'));}}
  function highlight(row,f){row.selected.style.width=(f*100).toFixed(2)+'%';}
  function getNoteLink(row){return noteConnector([rectOf(row.selected)],rectOf(note));}
  function updateNoteLink(row,progress=1){const link=getNoteLink(row);paintNoteConnector(line,link,progress);return link;}
  function relationEndpoints(){
    if(!second)return null;
    const a=point(target.selected,'end'),b=point(second.selected,'end');
    return a&&b?{a,b}:null;
  }
  function updateEdge(progress=1){
    const endpoints=relationEndpoints();if(!endpoints)return null;
    const {a,b}=endpoints,drawn=relationStroke(a,b,sceneWidth(),progress);
    edge.style.display=progress>0?'':'none';edge.setAttribute('viewBox','0 0 '+sceneWidth()+' '+sceneHeight());
    halo.setAttribute('d',drawn.path);stroke.setAttribute('d',drawn.path);
    dot.style.display=progress>=1?'':'none';
    dot.setAttribute('cx',String(b.x));dot.setAttribute('cy',String(b.y));
    return drawn.tip;
  }
  const steps=[];
  function step(duration,draw,enter,finish){steps.push({duration,draw,enter,finish});}
  function move(to,label='살펴볼 코드 찾는 중',duration=480,arc=true,enter,finish){
    step(duration,(p,from,current)=>previewFlight(from,to()||current,p,arc),()=>{
      say(label);cursor.classList.remove('is-dragging');enter?.();
    },finish);
  }
  function hold(duration,label,finish){
    step(duration,(_p,_from,current)=>current,()=>{if(label)say(label);},finish);
  }
  function press(action){
    step(170,(p,from)=>{
      ripple.hidden=false;ripple.style.left=from.x+'px';ripple.style.top=from.y+'px';
      ripple.style.opacity=String(1-p);ripple.style.transform='scale('+(0.25+p*1.35)+')';
      cursor.classList.toggle('is-pressing',p<.65);return from;
    },()=>{cursor.classList.add('is-pressing');},()=>{
      ripple.hidden=true;cursor.classList.remove('is-pressing');action?.();
    });
  }
  function select(row){
    move(startOf(row),def.label,440);
    press();
    step(650,(p,from,current)=>{
      const end=endOf(row)()||current,f=smooth(p);
      highlight(row,f);
      return {x:lerp(from.x,end.x,f),y:lerp(from.y,end.y,f)};
    },()=>{cursor.classList.add('is-dragging');},()=>{
      highlight(row,1);cursor.classList.remove('is-dragging');
    });
  }
  function typeText(text,targetElement,caret,kind){
    const sequence=createTypingSequence(text);
    const isNote=kind==='note';
    step(typingDuration(sequence,kind),(p,from,current,dt)=>{
      const frame=typingFrame(sequence,p);
      if(targetElement.textContent!==frame)targetElement.textContent=frame;
      // The target moves as characters are inserted or wrap. Ease toward
      // the measured caret continuously, using the previous rendered point.
      const to=point(caret,'start')||current;
      const f=p===1?1:1-Math.exp(-dt/42);
      return {x:lerp(current.x,to.x,f),y:lerp(current.y,to.y,f)};
    },()=>{say(isNote?'메모 남기는 중':'설명 주석 쓰는 중');},()=>{
      targetElement.textContent=text;
      if(isNote){noteCaret.hidden=true;note.classList.remove('is-typing');}
      else{typing.classList.remove('is-typing');typingCaret.hidden=true;typing.classList.add('is-committed');}
    });
  }
  function drawNote(row){
    const rect=()=>rectOf(note);
    move(()=>rectanglePoint(rect(),0),'메모 위치로 이동 중',NOTE_MOTION.approach,true,()=>{
      note.hidden=false;note.classList.add('is-drawing','clio-outline-drawing');
    });
    step(NOTE_MOTION.outline,(p,_from,current)=>{
      const r=rect(),f=smooth(p),length=2*(r.width+r.height);
      outline.style.display='';outline.setAttribute('viewBox','0 0 '+sceneWidth()+' '+sceneHeight());
      outlinePath.setAttribute('d',rectanglePath(r));
      outlinePath.setAttribute('stroke-dasharray',String(length));outlinePath.setAttribute('stroke-dashoffset',String(length*(1-f)));
      return rectanglePoint(r,f);
    },()=>say('메모 창 그리는 중'),()=>{
      outline.style.display='none';note.classList.remove('is-drawing','clio-outline-drawing');
    });
    move(()=>getNoteLink(row)?.from||rectanglePoint(rect(),0),'코드와 메모 연결 중',NOTE_MOTION.linkApproach);
    step(NOTE_MOTION.link,(p,_from,current)=>{
      const f=smooth(p),link=updateNoteLink(row,f);
      return link?interpolatePoint(link.from,link.to,f):current;
    },()=>say('코드와 메모 연결 중'),()=>updateNoteLink(row));
    move(()=>point(noteCaret,'start'),'메모 남기는 중',NOTE_MOTION.caret,false,()=>note.classList.add('is-typing'));
    typeText(def.note,noteContent,noteCaret,'note');
  }
  let studentPoint=null,studentFrom=null,studentTarget=null,usesStudent=false;
  // Where the student's pointer waits while Clio works: bottom-right corner.
  const studentRest=()=>({x:Math.max(4,sceneWidth()-26),y:Math.max(4,sceneHeight()-22)});
  function placeStudent(p,opacity=1){
    studentPoint=p;
    studentCursor.style.transform='translate3d('+p.x.toFixed(2)+'px,'+p.y.toFixed(2)+'px,0)';
    studentCursor.style.opacity=String(opacity);
    studentCursor.classList.toggle('is-near-right',p.x>sceneWidth()-65);
    studentCursor.classList.toggle('is-near-bottom',p.y>sceneHeight()-32);
  }
  function cardAction(getTarget,action,label){
    // Student motion is a separate track. Each step returns the *unchanged*
    // Clio point, so AI never flies from a student's button position.
    usesStudent=true;
    step(460,(p,_from,current)=>{
      const to=point(studentTarget,'center');
      if(to)placeStudent(previewFlight(studentFrom,to,p,false));
      return current;
    },()=>{
      studentTarget=getTarget();
      root.classList.add('is-preview-student-action');
      studentFrom=studentPoint||studentRest();
      studentCursor.hidden=false;
      placeStudent(studentFrom);
    });
    step(170,(p,_from,current)=>{
      if(!studentTarget||!studentPoint)return current;
      studentCursor.classList.toggle('is-pressing',p<.65);
      studentRipple.hidden=false;
      studentRipple.style.left=studentPoint.x+'px';studentRipple.style.top=studentPoint.y+'px';
      studentRipple.style.opacity=String(1-p);
      studentRipple.style.transform='scale('+(0.25+p*1.35)+')';
      return current;
    },undefined,()=>{
      studentCursor.classList.remove('is-pressing');studentRipple.hidden=true;
      if(studentTarget&&!studentTarget.disabled)action();
    });
    // Step back a little so the student's pointer does not cover the card,
    // but stay visible: it is Clio's turn now, the student keeps watching.
    let backFrom=null,backTo=null;
    step(180,(p,_from,current)=>{
      if(backFrom&&backTo)placeStudent(previewFlight(backFrom,backTo,p,false));
      return current;
    },()=>{
      backFrom=studentPoint;
      backTo=backFrom&&{x:clamp(backFrom.x+14,4,Math.max(4,sceneWidth()-8)),y:clamp(backFrom.y+12,4,Math.max(4,sceneHeight()-8))};
    },()=>{
      studentTarget=null;
      root.classList.remove('is-preview-student-action');
    });
    hold(100);
  }
  function clearSelections(){for(const row of rows)highlight(row,0);}
  if(def.error)rows[1].row.classList.add('clio-preview-diagnostic');
  if(def.comment){
    move(()=>point(typingCaret),'설명 주석 쓰는 중',500,true,()=>{
      typing.style.visibility='visible';typing.classList.add('is-typing');
    });press();typeText(def.comment,typed,typingCaret,'comment');
  }else if(tool.id==='relation'){
    select(target);select(second);
    move(()=>relationEndpoints()?.a,'코드 관계 연결 중',RELATION_MOTION.approach);
    press();
    step(RELATION_MOTION.draw,(p,_from,current)=>updateEdge(smooth(p))||current,()=>cursor.classList.add('is-dragging'),()=>{updateEdge(1);cursor.classList.remove('is-dragging');});
    if(def.note)drawNote(second);
  }else if(tool.id==='hint'){
    cardAction(getButton('첫 번째 힌트 보기'),()=>clickButton('첫 번째 힌트 보기'),'첫 번째 힌트 보기');
    select(target);hold(240);
    cardAction(getButton('다음 힌트 보기'),()=>clickButton('다음 힌트 보기'),'다음 힌트 보기');
    select(rows[4]);
  }else if(tool.id==='checklist'){
    cardAction(checkBox(0),()=>check(0),'초기값 확인');
    cardAction(codeButton(0),()=>codeButton(0)()?.dispatchEvent(new Event('click')),'코드 보기');select(rows[0]);
    cardAction(checkBox(1),()=>check(1),'반복문 확인');
    cardAction(codeButton(1),()=>codeButton(1)()?.dispatchEvent(new Event('click')),'코드 보기');select(target);
  }else if(tool.id==='trace'){
    cardAction(getButton('코드 보기'),()=>clickButton('코드 보기'),'변수 계산 위치 확인');
    select(rows[0]);
    for(let i=1;i<rows.length;i++){
      cardAction(getButton('다음 단계'),()=>clickButton('다음 단계'),'다음 계산 단계');
      hold(50,'변수 변화 확인',clearSelections);select(rows[i]);
    }
  }else if(tool.id==='compare'){
    cardAction(getButton('코드 보기'),()=>clickButton('코드 보기'),'변경된 코드 위치 확인');select(target);
  }else{
    select(target);
    if(tool.id==='focus')hold(200,'코드 집중',()=>{for(const row of rows)row.row.classList.toggle('clio-focus-dim',row!==target);});
    if(def.note)drawNote(target);
  }
  hold(620,'작업 완료');
  move(origin,'작업 완료',480);
  step(250,(p,_from,current)=>{
    cursor.style.opacity=String(1-p);
    if(usesStudent&&studentPoint)placeStudent(studentPoint,1-p);
    return current;
  },undefined,()=>{studentCursor.hidden=true;});
  let timeline;
  function tick(now,staticFrame=false){
    if(staticFrame){
      if(def.comment){typing.style.visibility='visible';typed.textContent=def.comment;typingCaret.hidden=true;typing.classList.add('is-committed');}
      else {highlight(tool.id==='trace'?rows.at(-1):target,1);if(second){highlight(second,1);updateEdge();}}
      if(tool.id==='focus')for(const row of rows)row.row.classList.toggle('clio-focus-dim',row!==target);
      if(def.note){note.hidden=false;noteContent.textContent=def.note;noteCaret.hidden=true;updateNoteLink(second||target);}
      cursor.style.opacity='0';return true;
    }
    if(!timeline){
      timeline=createPreviewTimeline(steps,origin());place(origin(),1,now);
      // Show both pointers from the first frame in a two-actor demonstration.
      if(usesStudent){studentCursor.hidden=false;placeStudent(studentRest());}
    }
    const state=timeline.tick(now);
    // The fade stage manages opacity separately.
    if(!state.done) {
      const opacity=cursor.style.opacity==='0'&&lastPosition?0:Number(cursor.style.opacity||1);
      place(state.point,opacity,now);
    } else {cursor.style.opacity='0';root.style.setProperty?.('--lens-on','0');body.settle();}
    return state.done;
  }
  return {root,tick,description:def.description,get progress(){return timeline?timeline.progress:0;}};
}

// Mount on pointer enter, with one cancellable animation-frame loop.
export function createSkillHoverPreview({menu,factories={}}={}){
  let frame,anchor,popup,serial=0;
  const stop=()=>{
    serial++;
    if(frame!==undefined)globalThis.cancelAnimationFrame?.(frame);
    frame=undefined;anchor=null;popup?.remove();popup=null;
  };
  function show(tool,row){
    if(anchor===row&&popup)return;
    stop();anchor=row;const version=serial;
      if(version!==serial||menu.hidden||!row.isConnected||!menu.contains(row))return;
      const menuBounds=menu.getBoundingClientRect(),rowBounds=row.getBoundingClientRect();
      if(rowBounds.bottom<=menuBounds.top||rowBounds.top>=menuBounds.bottom)return;
      const reduced=!!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches||!globalThis.requestAnimationFrame;
      const scene=makeScene(tool,factories,reduced);if(!scene)return;
      popup=el('aside','clio-skill-preview');popup.setAttribute('aria-hidden','true');popup.inert=true;
      const title=el('div','clio-preview-head');
      const name=el('strong','');
      if(tool.token)name.append(el('span','clio-preview-token',tool.token));
      if(tool.label&&tool.label!==tool.token||!tool.token)name.append(el('span','',tool.label||tool.id));
      title.append(name,el('span','clio-preview-live',reduced?'완료 상태':'동작 미리보기'));
      // Thin playback bar under the scene; it restarts with each replay.
      const track=el('div','clio-preview-progress'),bar=el('span','clio-preview-progress-bar');
      track.setAttribute('aria-hidden','true');track.append(bar);
      if(reduced)bar.style.width='100%';
      popup.append(title,scene.root,track,el('p','clio-preview-caption',scene.description));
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
      // While the pointer stays on the skill, replay the demonstration after a
      // short pause. The same rAF loop is used so leaving cancels everything.
      let current=scene,finishedAt=null;
      function animate(now){
        if(version!==serial||menu.hidden||!row.isConnected||!menu.contains(row)){stop();return;}
        if(finishedAt===null){
          if(current.tick(now))finishedAt=now;
          bar.style.width=(current.progress*100).toFixed(1)+'%';
        }else if(typeof current.root.replaceWith!=='function'){frame=undefined;return;}
        else if(now-finishedAt>=PREVIEW_REPLAY_DELAY){
          const next=makeScene(tool,factories,false);
          if(!next){frame=undefined;return;}
          next.root.classList.add('is-replay');
          current.root.replaceWith(next.root);current=next;finishedAt=null;
          bar.style.width='0%';
        }
        frame=globalThis.requestAnimationFrame(animate);
      }
      frame=globalThis.requestAnimationFrame(animate);
  }
  return {show,hide:stop,scroll:()=>{if(popup)stop();},leave:row=>{if(anchor===row)stop();}};
}

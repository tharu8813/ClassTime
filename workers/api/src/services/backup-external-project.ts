import { z } from 'zod';
import { invalidBackupSource } from './backup-draft-source.ts';

// Match the scanner's portable path and text inventory restrictions, with
// conservative additional Windows path checks for a restore candidate.
const Path=z.string().min(1).max(240).refine(path=>
  !/[\\:\x00-\x1f\x7f<>"|?*]/.test(path)&&path.split('/').every(part=>
    part!==''&&part!=='.'&&part!=='..'&&!/[. ]$/.test(part)&&
    !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part)));
const skipDirs=new Set(['bin','obj','out','build','target','.vs','.metadata','.settings','.recommenders',
  '.git','.svn','.idea','packages','node_modules','testresults','debug','release']);
const extensions=new Set(['.java','.cs','.resx','.config','.settings','.csproj','.sln','.edmx','.tt',
  '.xsd','.xss','.xsc','.datasource','.sql','.txt','.properties','.xml','.json','.md','.form',
  '.fxml','.css','.html','.htm','.csv','.manifest','.mf']);
const skipSuffixes=['.user','.suo','.cache','.tmp','~'];
const textPath=(path:string)=>{
  const parts=path.toLowerCase().split('/'),name=parts.at(-1)!;
  return parts.length<=13&&!parts.slice(0,-1).some(p=>skipDirs.has(p))&&
    name!=='.classtime'&&!skipSuffixes.some(s=>name.endsWith(s))&&
    (name==='.project'||name==='.classpath'||extensions.has(name.slice(name.lastIndexOf('.'))));
};
const Text=z.string().max(150_000).refine(s=>!s.includes('\0')&&!s.includes('\r')&&!s.startsWith('\uFEFF')&&
  new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(new TextEncoder().encode(s))===s);
export const ExternalProject=z.strictObject({
  files:z.array(z.strictObject({path:Path.refine(textPath),content:Text})).max(300),
  missing:z.array(Path).max(100),
  skipped:z.array(z.strictObject({path:Path,reason:z.enum(['링크','폴더 깊이 제한','제출 대상이 아닌 파일 형식',
    '파일 이름','파일 수 제한(300개)','파일 크기 제한','텍스트 파일이 아님','텍스트 인코딩 오류','전체 크기 제한'])})).max(50),
  syncedAt:z.string().datetime({offset:true}),
});
export const ExternalFileId=z.string().min(9).max(248).refine(id=>id.startsWith('project:')&&Path.safeParse(id.slice(8)).success);
export type ExternalSnapshot=z.infer<typeof ExternalProject>;
export type ExternalPolicy={language:string;title?:string|undefined;projectName?:string|undefined};
type Starter={path:string;targetFileId:string;readOnly:boolean};
type FileRef={fileId:string;path:string;origin:string;sha256:string;sizeBytes:number};
type Expected={targetFileId:string;path:string;origin:'starter'|'external'};
const conflicts=(a:string,b:string)=>a===b||a.startsWith(b+'/')||b.startsWith(a+'/');

function projectName(policy:ExternalPolicy){
  if(policy.projectName){
    if(!/^[\p{L}_][\p{L}\p{N}_]{0,63}$/u.test(policy.projectName))return invalidBackupSource();
    return policy.projectName;
  }
  if(typeof policy.title!=='string'||!policy.title.trim()||policy.title.length>150)return invalidBackupSource();
  const cleaned=policy.title.normalize('NFC').replace(/[^\p{L}\p{N}_]+/gu,'_').replace(/^_+|_+$/g,'').slice(0,48);
  return cleaned&&/^[\p{L}_]/u.test(cleaned)?cleaned:policy.language==='csharp'?'CSharpProject':'JavaProject';
}

/** Verify captured IDE scan metadata against the immutable publication and
 * already verified leaf references. The scanner uses project-relative paths
 * for extra files and logical source paths for starter files. No source is
 * executed, no XML/project config is interpreted, and no disk path is used. */
export async function reconcileReviewExternalProject(snapshot:ExternalSnapshot,policy:ExternalPolicy,
  starters:ReadonlyMap<string,Starter>,refs:readonly FileRef[]){
  if(!['java','csharp'].includes(policy.language)||starters.size>100)return invalidBackupSource();
  const name=projectName(policy),prefix=policy.language==='java'?'src':name;
  const expected=new Map<string,Expected>(),physical=new Map<string,Starter>(),targetIds=new Set<string>();
  for(const [id,node] of starters){
    const p=prefix+'/'+node.path,key=p.toLowerCase();
    if(!Path.safeParse(p).success||[...physical.keys()].some(x=>conflicts(x,key))||
       targetIds.has(node.targetFileId.toLowerCase()))return invalidBackupSource();
    physical.set(key,node);targetIds.add(node.targetFileId.toLowerCase());
    expected.set(id,{targetFileId:node.targetFileId,path:node.path,origin:'starter'});
  }
  const missing=new Set<string>();
  for(const p of snapshot.missing){
    const key=p.toLowerCase(),node=physical.get(key);
    if(!node||node.readOnly||missing.has(key)||p!==prefix+'/'+node.path)return invalidBackupSource();
    missing.add(key);
  }
  const byId=new Map(refs.map(f=>[f.fileId,f]));
  if(byId.size!==refs.length)return invalidBackupSource();
  const extraPaths:string[]=[];let total=0;
  for(const file of snapshot.files){
    const key=file.path.toLowerCase(),id='project:'+file.path,ref=byId.get(id);
    total+=file.content.length;
    if(total>4_000_000||[...physical.keys(),...extraPaths].some(x=>conflicts(x,key))||
      expected.has(id)||targetIds.has(id.toLowerCase())||!ref||ref.path!==file.path||ref.origin!=='external')
      return invalidBackupSource();
    const bytes=new TextEncoder().encode(file.content);
    const sha=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
    if(ref.sizeBytes!==bytes.byteLength||ref.sha256!==sha)return invalidBackupSource();
    extraPaths.push(key);targetIds.add(id.toLowerCase());
    expected.set(id,{targetFileId:id,path:file.path,origin:'external'});
  }
  // Missing starter source is still present in solutionFiles(); missing is
  // grading metadata, not a reason to silently drop its pinned source bytes.
  if(expected.size!==refs.length)return invalidBackupSource();
  return {expected,targetEdits:{} as Record<string,string|null>};
}

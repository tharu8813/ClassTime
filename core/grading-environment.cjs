'use strict';
// Teacher-side evidence only. A fingerprint is not a full OS/SDK snapshot.
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { resolveSettings } = require('./workspace.cjs');
const { isQuiz } = require('./quiz.cjs');
const { toolFor } = require('./multi-runner.cjs');
const { resolveJavaHome } = require('./runtime/java-home.cjs');
const sha = value => createHash('sha256').update(value).digest('hex');

async function hashFile(filename, cache = new Map()) {
  const real = await fs.realpath(filename), stat = await fs.stat(real);
  if (!stat.isFile() || stat.size > 512*1024*1024) throw new Error('실행 환경 파일 크기 또는 형식 오류');
  const key = JSON.stringify([real, stat.size, stat.mtimeMs, stat.ctimeMs]);
  if (!cache.has(key)) {
    const hash = createHash('sha256');
    for await (const bytes of createReadStream(real)) hash.update(bytes);
    const after = await fs.stat(real);
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) throw new Error('실행 환경 파일이 검증 중 변경되었습니다.');
    cache.set(key, hash.digest('hex'));
  }
  return cache.get(key);
}
async function captureEnvironment({workspace,lesson,problem,settings,toolchains={},files=null,cache=new Map()}) {
  const language=settings.language, external=!!problem.externalIde?.enabled;
  const artifacts=[], add=async(label,filename)=>artifacts.push([label,await hashFile(filename,cache)]);
  const addDlls=async(label,folder)=>{
    const names=(await fs.readdir(folder,{withFileTypes:true})).filter(e=>e.isFile()&&/\.dll$/i.test(e.name)).map(e=>e.name).sort();
    if(!names.length) throw new Error('참조 어셈블리 없음');
    for(const name of names) await add(label+'/'+name,path.join(folder,name));
  };
  let version=null;
  if(language==='java') {
    const java=toolFor('java','java',toolchains),javac=toolFor('java','javac',toolchains);
    const home=await resolveJavaHome(java);
    const release=await fs.readFile(path.join(home,'release'),'utf8');
    version=/^JAVA_VERSION="(.*)"$/m.exec(release)?.[1] || null;
    await add('java',java); await add('javac',javac);
    await add('jdk/release',path.join(home,'release')); await add('jdk/modules',path.join(home,'lib','modules'));
    if(problem.tests.some(t=>t.type==='junit') && !workspace.libraries.some(l=>problem.libraryIds.includes(l.id)&&l.purpose==='junit')) await add('junit',toolchains.junitJar);
  } else if(language==='csharp' && external) {
    const { detectVisualStudio, frameworkTargetingPack }=require('./external-ide/ide-detect.cjs');
    const framework=problem.externalIde.csharp.framework;
    const vs=await detectVisualStudio({framework});
    if(!vs.msbuild || !vs.version) throw new Error('Visual Studio MSBuild 확인 불가');
    version=vs.version;
    await add('msbuild',vs.msbuild);
    await addDlls('framework/'+framework,frameworkTargetingPack(framework));
    const { gradingFiles, layout }=require('./external-ide/project-sync.cjs');
    const { sanitizeCsproj, findPackage }=require('./external-ide/judge.cjs');
    const {name}=layout(workspace,lesson,problem);
    const projectFiles=files || gradingFiles({workspace,lesson,problem,sources:problem.files,snapshot:null});
    const project=projectFiles.find(file=>file.path.toLowerCase()===`${name}/${name}.csproj`.toLowerCase()) || projectFiles.find(file=>file.path.toLowerCase().endsWith('.csproj'));
    if(!project) throw new Error('공식 채점 프로젝트 파일 없음');
    const {packages}=sanitizeCsproj(project.content,{name,framework});
    const seen=new Set();
    for(const pkg of packages){
      const label=`nuget/${pkg.id.toLowerCase()}/${pkg.version}/${pkg.file.replaceAll('\\','/')}`;
      if(seen.has(label))continue;seen.add(label);
      const resolved=findPackage(pkg);if(!resolved)throw new Error(`NuGet 패키지 ${pkg.id} ${pkg.version} 없음`);
      await add(label,resolved);
    }
  } else {
    const { resolveToolchain }=require('./runtime/build-cache.cjs');
    const tc=await resolveToolchain(language,toolchains);
    version=tc.version || tc.sdkVersion || null;
    if(language==='python') {
      await add('python',tc.python);
      const root=tc.root;
      if(process.platform==='win32'){
        const names=(await fs.readdir(root)).filter(n=>/^python\d+\.(dll|zip)$/i.test(n)).sort();
        for(const name of names)await add('python/'+name,path.join(root,name));
      }
    } else if(language==='csharp') {
      await add('dotnet',tc.dotnet);await add('roslyn/csc',tc.csc);
      await addDlls('dotnet/ref',tc.refDir);
      const runtime=path.join(tc.root,'shared','Microsoft.NETCore.App',tc.runtimeVersion);
      for(const name of ['System.Private.CoreLib.dll','coreclr.dll'])await add('dotnet/runtime/'+name,path.join(runtime,name));
    } else if(language==='c' || language==='cpp') await add(language+'/compiler',tc.compiler);
    else throw new Error('지원하지 않는 공식 채점 언어');
  }
  for(const id of [...new Set(problem.libraryIds || [])].sort()){
    const lib=workspace.libraries.find(l=>l.id===id);
    if(!lib || sha(Buffer.from(lib.data,'base64'))!==lib.sha256)throw new Error('교사 라이브러리 무결성 오류');
    artifacts.push(['library/'+id,lib.sha256]);
  }
  if(!version)throw new Error('실행 환경 버전 확인 불가');
  artifacts.sort(([a],[b])=>a<b?-1:a>b?1:0);
  const evidence={schemaVersion:1,language,external,version,platform:process.platform,arch:process.arch,artifacts};
  return {...evidence,fingerprint:sha(JSON.stringify(evidence))};
}
const { digest } = require('./db/grading-preflight.cjs');
async function captureDbEvidence(db) {
  if (!db || typeof db.evidence !== 'function') throw new Error('DB 서버 실행 환경 기록을 확인할 수 없습니다.');
  const evidence = await db.evidence();
  if (!['mysql','mssql'].includes(evidence?.engine) || !evidence.settings || !evidence.definitionHash) throw new Error('DB 환경 증거 형식 오류');
  return { ...evidence, fingerprint: digest(evidence) };
}
async function captureDeploymentEnvironments(workspace,toolchains,{capture=captureEnvironment,databaseFor=()=>null}={}){
  const result=Object.create(null),cache=new Map();
  for(const lesson of workspace.lessons)for(const problem of lesson.problems){
    if(isQuiz(problem)||problem.deferredGrading)continue;
    try{
      const evidence=await capture({workspace,lesson,problem,settings:resolveSettings(workspace,lesson,problem),toolchains,cache});
      const hasDb=['mysql','mssql'].includes(problem.externalIde?.database?.engine);
      result[problem.id]={status:'recorded',...evidence,...(hasDb?{database:await captureDbEvidence(databaseFor(problem))}:{})};
    }catch(error){result[problem.id]={status:'unavailable',reason:String(error.message).slice(0,500)};}
  }
  return result;
}
module.exports={hashFile,captureEnvironment,captureDeploymentEnvironments,captureDbEvidence};

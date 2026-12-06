const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const http = require('node:http');
const { runJava } = require('../core/java-engine.cjs');
const { buildSandbox } = require('../scripts/build-sandbox.cjs');
const helper = process.platform === 'win32' ? buildSandbox() : null;
const toolchains = { sandboxRoot: path.resolve('.runtime-test'), sandboxHelper: helper };
test('Windows AppContainer는 외부 파일 읽기·쓰기·네트워크·환경 비밀을 차단', { skip: !helper }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-secret-')), secret = path.join(root, 'outside.txt');
  fs.writeFileSync(secret, 'private');
  const server = http.createServer((req, res) => { res.end('network allowed'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const prior = process.env.CLASSTIME_TEST_SECRET; process.env.CLASSTIME_TEST_SECRET = 'never pass this';
  t.after(() => { if (prior === undefined) delete process.env.CLASSTIME_TEST_SECRET; else process.env.CLASSTIME_TEST_SECRET = prior;
    server.close(); assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)); fs.rmSync(root, { recursive: true, force: true }); });
  const source = `import java.nio.file.*; import java.net.*; public class Main { public static void main(String[] a) throws Exception {
    try { Files.readString(Path.of(${JSON.stringify(secret)})); System.out.println("READ ALLOWED"); } catch(Exception e) { System.out.println("read denied"); }
    try { Files.writeString(Path.of(${JSON.stringify(secret)}),"changed"); System.out.println("WRITE ALLOWED"); } catch(Exception e) { System.out.println("write denied"); }
    try { new Socket("127.0.0.1",${server.address().port}).close(); System.out.println("NETWORK ALLOWED"); } catch(Exception e) { System.out.println("network denied"); }
    System.out.println("secret="+System.getenv("CLASSTIME_TEST_SECRET"));
    Files.writeString(Path.of("allowed.txt"),"working file"); System.out.println(Files.readString(Path.of("allowed.txt")));
  } }`;
  const { withOfficialGrading } = require('../core/official-security.cjs');
  const result = await withOfficialGrading(() => runJava({ files: [{ id: 'm', path: 'Main.java', content: source }], toolchains }));
  assert.equal(result.exitCode, 0, JSON.stringify(result)); assert.equal(result.isolated, true);
  assert.equal(result.isolation, 'appcontainer'); assert.equal(result.isolationConfirmed, true);
  assert.equal(result.stdout.replace(/\r/g, ''), 'read denied\nwrite denied\nnetwork denied\nsecret=null\nworking file\n');
  assert.equal(fs.readFileSync(secret, 'utf8'), 'private');
});
test('Windows 격리 실행의 시간 초과·취소·출력 한도', { skip: !helper }, async () => {
  const infinite = [{ id: 'm', path: 'Main.java', content: 'public class Main { public static void main(String[] a) { while(true){} } }' }];
  const timed = await runJava({ files: infinite, settings: { timeLimitMs: 200 }, toolchains }); assert.equal(timed.timedOut, true, JSON.stringify(timed));
  const controller = new AbortController(), pending = runJava({ files: infinite, signal: controller.signal, toolchains });
  const timer = setTimeout(() => controller.abort(), 1000); const canceled = await pending; clearTimeout(timer); assert.equal(canceled.canceled, true, JSON.stringify(canceled));
  const flooded = await runJava({ files: [{ id: 'm', path: 'Main.java', content: 'public class Main { public static void main(String[] a) { while(true)System.out.println("0123456789"); } }' }], toolchains });
  assert.equal(flooded.overflow, true, JSON.stringify(flooded)); assert.ok(flooded.stdout.length <= 65536);
});
test('내장 Temurin 25 환경에서 Java 8 소스 호환 실행', { skip: !helper || !fs.existsSync('vendor/jdk/bin/java.exe') }, async () => {
  const result = await runJava({ files: [{ id: 'm', path: 'Main.java', content: 'public class Main { public static void main(String[] a){System.out.println(8);} }' }],
    toolchains: { ...toolchains, jdk: path.resolve('vendor/jdk') }, settings: { javaVersion: 8 } });
  assert.equal(result.exitCode, 0, JSON.stringify(result)); assert.equal(result.stdout.trim(), '8'); assert.match(result.runtime.javaVersion, /^25\./); assert.equal(result.runtime.sourceRelease, 8); assert.equal(result.runtime.isolated, true);
});
// .NET Framework (Visual Studio projects of the competition track) reads redirected stdin in the console
// code page — CP949 on Korean Windows — so the judge asks the helper for a UTF-8 console (consoleCodePage).
const frameworkCsc = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
test('.NET Framework 콘솔 프로그램이 UTF-8 콘솔에서 한글 입력을 그대로 받음', { skip: !helper || !fs.existsSync(frameworkCsc) }, async t => {
  const { runInSandbox } = require('../core/windows-sandbox.cjs');
  const { spawnSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-netfx-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'Program.cs'), 'using System;\nclass Program { static void Main() { string s = Console.ReadLine(); Console.WriteLine("이름: [" + s + "] " + s.Length); } }\n', 'utf8');
  const built = spawnSync(frameworkCsc, ['-nologo', '-out:' + path.join(dir, 'kr.exe'), path.join(dir, 'Program.cs')], { cwd: dir, windowsHide: true, encoding: 'utf8' });
  assert.equal(built.status, 0, built.stdout);
  for (const isolation of ['lowintegrity', 'job']) {
    const utf8 = await runInSandbox({ binary: path.join(dir, 'kr.exe'), args: [], cwd: dir, input: '홍길동\n',
      limit: 15000, roots: [], language: 'native', isolation, helper, memoryMb: 512, consoleCodePage: 65001 });
    assert.equal(utf8.exitCode, 0, JSON.stringify(utf8));
    assert.equal(utf8.isolated,false,'Low Integrity/Job-only must not be reported as AppContainer');
    assert.equal(utf8.isolationConfirmed,true);
    assert.equal(utf8.stdout.trim(), '이름: [홍길동] 3', `${isolation}: ${JSON.stringify(utf8)}`);
  }
});
// A JDK folder made by copying a cache entry carries the ready marker; copying it again must still work.
test('JDK 캐시: 원본에 준비 표시 파일이 있어도 복사하고 새로 표시', async t => {
  const { sandboxJdk } = require('../core/windows-sandbox.cjs');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-jdkmark-')), jdk = path.join(base, 'jdk'), cache = path.join(base, 'cache');
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  fs.mkdirSync(path.join(jdk, 'bin'), { recursive: true });
  for (const file of ['bin/java.exe', 'bin/javac.exe', 'release']) fs.writeFileSync(path.join(jdk, file), file);
  fs.writeFileSync(path.join(jdk, '.classtime-ready'), 'stale');
  const copied = await sandboxJdk(jdk, cache);
  assert.notEqual(fs.readFileSync(path.join(copied, '.classtime-ready'), 'utf8'), 'stale');
  assert.equal(fs.readFileSync(path.join(copied, 'bin', 'java.exe'), 'utf8'), 'bin/java.exe');
});

test('Windows helper stops the job when its owning host process exits', {skip:!helper||!fs.existsSync(frameworkCsc),timeout:30000},async t=>{
  const { spawn, spawnSync }=require('node:child_process');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ct-owner-watch-')), work=path.join(dir,'work');
  fs.mkdirSync(work);
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  fs.writeFileSync(path.join(work,'Program.cs'),'using System; using System.Threading; class Program { static void Main() { Console.WriteLine("ready"); while(true) Thread.Sleep(50); } }');
  const exe=path.join(work,'test.exe');
  const build=spawnSync(frameworkCsc,['-nologo','-out:'+exe,path.join(work,'Program.cs')],{windowsHide:true,encoding:'utf8'});
  assert.equal(build.status,0,build.stdout);
  const owner=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});
  t.after(()=>owner.kill());
  await new Promise((resolve,reject)=>{owner.once('spawn',resolve);owner.once('error',reject)});
  const request=path.join(dir,'request.json'),status=path.join(dir,'status.json');
  fs.writeFileSync(request,JSON.stringify({binary:exe,args:[],cwd:work,language:'native',mode:'interactive',isolation:'job',roots:[],ownerPid:owner.pid,timeLimitMs:20000}));
  const proc=spawn(helper,[request,status],{windowsHide:true,stdio:['pipe','pipe','pipe']});
  t.after(()=>proc.kill());
  const exited=new Promise((resolve,reject)=>{proc.once('close',resolve);proc.once('error',reject)});
  let output='';
  proc.stdout.on('data',data=>{output+=data.toString();if(output.includes('ready'))owner.kill();});
  await exited;
  assert.match(output,/ready/);
  const result=JSON.parse(fs.readFileSync(status,'utf8').replace(/^\uFEFF/,''));
  assert.equal(result.created,true,JSON.stringify(result));
  assert.equal(result.canceled,true);
  assert.equal(result.ownerExited,true);
  assert.equal(result.timedOut,false);
});

function findRecoveryJdk() {
  if (!helper) return null;
  const candidates = [path.resolve('vendor/jdk'), process.env.JAVA_HOME].filter(Boolean);
  const found = require('node:child_process').spawnSync('where.exe',['javac.exe'],{windowsHide:true,encoding:'utf8'});
  if(found.status===0)for(const filename of found.stdout.trim().split(/\r?\n/)){
    try{candidates.push(path.dirname(path.dirname(fs.realpathSync(filename.trim()))));}catch{}
  }
  for(const candidate of candidates){
    try{
      const root=fs.realpathSync(candidate);
      if(['bin/java.exe','bin/javac.exe','release'].every(file=>fs.existsSync(path.join(root,file))))return root;
    }catch{}
  }
  return null;
}
const recoveryJdk = findRecoveryJdk();
test('Windows recovery leaves live runs alone and reclaims the crashed helper mapping and profile record', {
  skip: !helper || !recoveryJdk, timeout:120000
},async t=>{
  const { spawn, spawnSync }=require('node:child_process');
  const { randomUUID }=require('node:crypto');
  // Isolate the recovery scan from the parallel CI worker's real temporary journals.
  const testTemp=fs.mkdtempSync(path.join(os.tmpdir(),'ct-recovery-test-'));
  const env={...process.env,TEMP:testTemp,TMP:testTemp};
  const metadata=fs.mkdtempSync(path.join(testTemp,'ct-host-'));
  const work=fs.mkdtempSync(path.join(testTemp,'ct-recovery-work-'));
  const journal=path.join(metadata,'recovery.jsonl'), request=path.join(metadata,'request.json'),status=path.join(metadata,'status.json');
  // Use the same runtime-copy routine as the real Java engine, not a machine-specific JDK path.
  const runtime=await require('../core/windows-sandbox.cjs').sandboxJdk(recoveryJdk,path.join(testTemp,'runtime'));
  const marker='marker-'+randomUUID()+'.txt';
  fs.writeFileSync(path.join(work,marker),'owned by this test');
  fs.writeFileSync(path.join(work,'Main.java'),'public class Main { public static void main(String[] args) throws Exception { System.out.println("ready"); Thread.sleep(30000); } }');
  const compiled=spawnSync(path.join(runtime,'bin','javac.exe'),['-proc:none','Main.java'],{cwd:work,windowsHide:true,encoding:'utf8'});
  assert.equal(compiled.status,0,compiled.stderr);
  // Mirror the product's Java launch: the sandbox caps the job's memory, so the JVM heap must be
  // bounded explicitly instead of using ergonomics derived from the whole machine's RAM.
  fs.writeFileSync(request,JSON.stringify({binary:path.join(runtime,'bin','java.exe'),args:['-Xmx128m','-cp','.', 'Main'],cwd:work,language:'java',mode:'batch',isolation:'appcontainer',roots:[runtime],ownerPid:process.pid,timeLimitMs:45000,memoryMb:768}));
  const proc=spawn(helper,[request,status],{windowsHide:true,stdio:['pipe','pipe','pipe'],env});
  const closed=new Promise((resolve,reject)=>{proc.once('close',resolve);proc.once('error',reject)});
  const recover=()=>spawnSync(helper,['--recover'],{windowsHide:true,encoding:'utf8',timeout:15000,env});
  t.after(async()=>{
    if(proc.exitCode===null){proc.kill();await closed.catch(()=>{});}
    const recovered=recover();
    if(recovered.status===0&&!fs.existsSync(journal)){
      fs.rmSync(testTemp,{recursive:true,force:true,maxRetries:5,retryDelay:100});
    }
  });
  let output='',stderr='';
  proc.stderr.on('data',data=>{stderr+=data.toString()});
  await new Promise((resolve,reject)=>{
    proc.stdout.on('data',data=>{output+=data.toString();if(output.includes('ready'))resolve();});
    proc.once('close',()=>reject(Error('helper closed before ready: '+stderr+' '+(fs.existsSync(status)?fs.readFileSync(status,'utf8'):''))));
    proc.once('error',reject);
  });
  assert.ok(fs.existsSync(journal));
  assert.equal(recover().status,0,'recovery skips an actively locked journal');
  assert.ok(fs.existsSync(journal),'live run record must remain');
  proc.kill();await closed;
  const records=fs.readFileSync(journal,'utf8').trim().split('\n').map(line=>JSON.parse(line));
  const header=records.find(item=>item.kind==='header');
  assert.ok(header,JSON.stringify(records));
  // Windows GetFullPath may expand an 8.3 path from TEMP. The journal records the native path.
  const mapping=records.find(item=>item.kind==='drive'&&item.path.toLowerCase()===header.work.toLowerCase());
  assert.ok(mapping,JSON.stringify(records));
  assert.ok(fs.existsSync(mapping.drive+'\\'+marker),'crashed helper left the temporary mapping');
  const recovered=recover();
  assert.equal(recovered.status,0,recovered.stderr);
  assert.equal(fs.existsSync(journal),false);
  assert.equal(fs.existsSync(mapping.drive+'\\'+marker),false,'old mapping no longer resolves to the work folder');
  assert.equal(fs.readFileSync(path.join(work,marker),'utf8'),'owned by this test');
  assert.equal(recover().status,0,'recovery is idempotent');
});

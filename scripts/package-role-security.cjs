'use strict';
const fs=require('node:fs');
const path=require('node:path');
// Both role builds use the same source marker and UI output. Serialize packaging
// across processes; never silently steal a lock from another build.
function lockPackaging(root){
  const release=path.join(root,'release');
  fs.mkdirSync(release,{recursive:true});
  const lock=path.join(release,'.package-role.lock');
  let fd;
  try{fd=fs.openSync(lock,'wx');}
  catch(error){if(error.code==='EEXIST')throw Error('다른 ClassTime 패키징 작업이 진행 중이거나 이전 빌드 잠금이 남아 있습니다. 빌드가 종료되었는지 확인하세요.');throw error;}
  try{fs.writeFileSync(fd,JSON.stringify({pid:process.pid,createdAt:Date.now()}));}
  catch(error){fs.closeSync(fd);fs.unlinkSync(lock);throw error;}
  let released=false;
  return ()=>{
    if(released)return;
    released=true;
    fs.closeSync(fd);fs.unlinkSync(lock);
  };
}
function verifyPackagedRole(archive,role,extract){
  if(!['teacher','student'].includes(role))throw Error('설치본 역할 오류');
  // Read the actual packed marker, not the source tree or executable name.
  // @electron/asar resolves internal names using the host platform's path API.
  const read=file=>extract(archive,file.split('/').join(path.sep));
  const marker=JSON.parse(read('electron/build-role.json').toString('utf8'));
  if(marker?.role!==role||Object.keys(marker).length!==1)throw Error('설치본 내부 역할 불일치: '+role);
  for(const file of ['electron/main.cjs','electron/role.cjs','electron/preload.cjs','dist/src/'+role+'.html','electron/dialog-preload.cjs','dist/src/dialog.html']){
    if(!read(file).length)throw Error('설치본 파일 누락: '+file);
  }
  return role;
}
// Read the binary, not electron-builder's intended configuration. @electron/fuses
// v1 reports raw ASCII bytes: 0x30 disabled, 0x31 enabled; missing/removed fails.
const REQUIRED_FUSES=Object.freeze({
  RunAsNode:false,EnableCookieEncryption:true,EnableNodeOptionsEnvironmentVariable:false,
  EnableNodeCliInspectArguments:false,EnableEmbeddedAsarIntegrityValidation:true,OnlyLoadAppFromAsar:true
});
async function verifyElectronFuses(executable,api=require(require.resolve('@electron/fuses',{paths:[path.dirname(require.resolve('app-builder-lib'))]}))){
  const wire=await api.getCurrentFuseWire(executable);
  if(wire.version!==api.FuseVersion.V1)throw Error('지원하지 않는 Electron 보안 설정 버전입니다.');
  for(const [name,enabled] of Object.entries(REQUIRED_FUSES)){
    const index=api.FuseV1Options[name];
    if(!Number.isInteger(index)||wire[index]!== (enabled?0x31:0x30))
      throw Error('설치본 Electron 보안 설정 불일치: '+name);
  }
  return true;
}
async function verifyUnpackedSecurity(directory,role,expectedCloudProfile){
  if(!['teacher','student'].includes(role))throw Error('설치본 역할 오류');
  const executable=path.join(directory,role==='teacher'?'ClassTime Editor.exe':'ClassTime Student.exe');
  const resources=path.join(directory,'resources');
  for(const file of [executable,path.join(resources,'app.asar'),path.join(resources,'jdk','bin','javac.exe'),path.join(resources,'native','ClassTimeSandbox.exe')]){
    const stat=fs.lstatSync(file);
    if(!stat.isFile()||stat.isSymbolicLink()||!stat.size)throw Error('설치본 필수 파일 오류: '+path.basename(file));
  }
  // Electron is configured to use only the ASAR. Reject a leftover alternative app tree.
  if(fs.existsSync(path.join(resources,'app'))||fs.existsSync(path.join(resources,'default_app.asar')))
    throw Error('설치본에 대체 Electron 앱 경로가 남아 있습니다.');
  const asar=require(require.resolve('@electron/asar',{paths:[path.dirname(require.resolve('app-builder-lib'))]}));
  verifyPackagedRole(path.join(resources,'app.asar'),role,asar.extractFile);
  const profile=require('./package-cloud-profile.cjs').verifyPackagedCloudProfile(path.join(resources,'app.asar'),asar.extractFile,expectedCloudProfile);
  await verifyElectronFuses(executable);
  return {role,profile,marker:true,fuses:true,requiredFiles:true};
}
module.exports={lockPackaging,verifyPackagedRole,verifyElectronFuses,verifyUnpackedSecurity,REQUIRED_FUSES};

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
  const marker=JSON.parse(extract(archive,'electron/build-role.json').toString('utf8'));
  if(marker?.role!==role||Object.keys(marker).length!==1)throw Error('설치본 내부 역할 불일치: '+role);
  for(const file of ['electron/main.cjs','electron/role.cjs','electron/preload.cjs','dist/src/'+role+'.html']){
    if(!extract(archive,file).length)throw Error('설치본 파일 누락: '+file);
  }
  return role;
}
module.exports={lockPackaging,verifyPackagedRole};

'use strict';
// MySQL 8.0.16–20 lacks account ATTRIBUTE. A per-OS-user record remembers only
// randomly named accounts created successfully by this installation. Never
// adopt a same-name account, store a password, or edit mysql system tables.
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {readRegularFile}=require('../file-security.cjs');
function createLegacyRegistry(root=path.join(process.env.LOCALAPPDATA||os.homedir(),'ClassTime','mysql-scope-v1')){
  const key=(server,database)=>createHash('sha256').update(server+'\0'+database).digest('hex');
  const filename=(server,database)=>path.join(root,key(server,database)+'.json');
  const validate=(record,server,database)=>{
    if(record?.version!==1||record.server!==server||record.database!==database||!/^ctdb_[0-9a-f]{24}$/.test(record.user))
      throw Error('MySQL 구형 계정 소유 기록을 확인할 수 없습니다.');
    return record;
  };
  async function ensureRoot(){
    await fs.mkdir(root,{recursive:true,mode:0o700});
    const info=await fs.lstat(root);
    if(!info.isDirectory()||info.isSymbolicLink())throw Error('MySQL 계정 기록 폴더 오류');
  }
  return {
    async read(server,database){
      await ensureRoot();
      try{return validate(JSON.parse((await readRegularFile(filename(server,database),4096)).toString('utf8')),server,database);}
      catch(error){if(error.code==='ENOENT')return null;throw error;}
    },
    async record(server,database,user){
      await ensureRoot();
      const value=validate({version:1,server,database,user},server,database);
      const handle=await fs.open(filename(server,database),'wx',0o600);
      try{await handle.writeFile(JSON.stringify(value));await handle.sync();}finally{await handle.close();}
    },
    async remove(server,database,user){
      const record=await this.read(server,database);
      if(!record||record.user!==user)throw Error('MySQL 계정 기록이 변경되었습니다.');
      await fs.unlink(filename(server,database));
    }
  };
}
module.exports={createLegacyRegistry};

'use strict';
const path=require('node:path');
const {verifyUnpackedSecurity}=require('./package-role-security.cjs');
async function main(){
  const role=process.argv[2]||'all';
  if(!['student','teacher','all'].includes(role))throw Error('사용법: node scripts/verify-package-security.cjs student|teacher|all [--private-config <absolute JSON>]');
  const profile=require('./package-cloud-profile.cjs').parsePackageProfile(process.argv.slice(3),path.resolve(__dirname,'..'));
  for(const item of role==='all'?['student','teacher']:[role]){
    const directory=path.resolve(__dirname,'..','release',...(profile.profile==='private-classroom'?['private']:[]),item,'win-unpacked');
    const result=await verifyUnpackedSecurity(directory,item,profile);
    console.log(JSON.stringify(result));
  }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});

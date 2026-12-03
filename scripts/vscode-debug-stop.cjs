'use strict';
const fs=require('node:fs');const http=require('node:http');
const {ROOT,ports,stateFile}=require('./vscode-debug-session.cjs');
async function run(role){const p=ports(role);let state;try{state=JSON.parse(fs.readFileSync(stateFile(role),'utf8'));}catch(e){if(e.code==='ENOENT'){console.log('[ClassTime] 종료할 세션이 없습니다.');return;}throw e;}
 if(state.root!==ROOT||state.role!==role||state.port!==p.control||!/^[a-f0-9]{64}$/.test(state.token))throw new Error('디버그 세션 정보가 올바르지 않습니다.');
 await new Promise((resolve,reject)=>{const req=http.request({hostname:'127.0.0.1',port:p.control,path:'/stop',method:'POST',headers:{Authorization:`Bearer ${state.token}`},timeout:15000},res=>{res.resume();res.on('end',()=>res.statusCode===200?resolve():reject(new Error(`종료 요청 거부 (${res.statusCode})`)));});req.on('timeout',()=>req.destroy(new Error('종료 요청 시간 초과')));req.on('error',reject);req.end();});
 const deadline=Date.now()+15000;while(Date.now()<deadline){try{const current=JSON.parse(fs.readFileSync(stateFile(role),'utf8'));if(current.token!==state.token)break;}catch(e){if(e.code==='ENOENT')break;throw e;}await new Promise(r=>setTimeout(r,100));}try{if(JSON.parse(fs.readFileSync(stateFile(role),'utf8')).token===state.token)throw new Error('디버그 호스트 종료 확인 실패');}catch(e){if(e.code!=='ENOENT')throw e;}console.log(`[ClassTime] ${role} 디버그 세션 종료 요청 완료`);
}
if(require.main===module)run(process.argv[2]).catch(e=>{console.error('[ClassTime] '+e.message);process.exitCode=1;});
module.exports={run};

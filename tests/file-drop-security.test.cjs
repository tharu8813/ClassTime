'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateDroppedPaths } = require('../electron/file-drop-security.cjs');
const valid = async()=>({isFile:()=>true,isSymbolicLink:()=>false});
test('native drop validates extension, device/stream/remote paths and counts before opening',async()=>{
  const options={role:'student',platform:'win32',stat:valid};
  assert.deepEqual(await validateDroppedPaths(['C:\\ClassTime\\lesson.CLASSTIME'],options),['C:\\ClassTime\\lesson.CLASSTIME']);
  for(const p of ['lesson.classtime','C:\\a.txt','C:\\a.txt:secret.classtime','\\\\?\\C:\\a.classtime','\\\\server\\share\\a.classtime','\\\\.\\pipe\\a.classtime'])
    await assert.rejects(validateDroppedPaths([p],options));
  await assert.rejects(validateDroppedPaths(['C:\\a.classtime','C:\\b.classtime'],options),/개수/);
  await assert.rejects(validateDroppedPaths(['C:\\a.classtime'],{...options,stat:async()=>({isFile:()=>false})}),/일반 파일/);
  await assert.rejects(validateDroppedPaths(['C:\\a.classtime'],{...options,stat:async()=>({isFile:()=>true,isSymbolicLink:()=>true})}),/일반 파일/);
});
test('teacher drop accepts many results but only one workspace',async()=>{
  const options={role:'teacher',platform:'linux',stat:valid};
  assert.deepEqual(await validateDroppedPaths(['/a.classresult','/b.classresult'],options),['/a.classresult','/b.classresult']);
  await assert.rejects(validateDroppedPaths(['/a.classworkspace','/b.classresult'],options),/한 개/);
  await assert.rejects(validateDroppedPaths(Array(101).fill('/a.classresult'),options),/개수/);
});

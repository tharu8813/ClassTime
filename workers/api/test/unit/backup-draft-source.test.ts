import { describe, expect, it } from 'vitest';
import { verifyReviewBackupDraftSource } from '../../src/services/backup-draft-source.ts';
import { buildStorageObjectKey } from '../../src/storage/keys.ts';

const workspaceId='11111111-1111-4111-8111-111111111111';
const objectRequestId='22222222-2222-4222-8222-222222222222';
const purpose='private_material' as const;
const key=buildStorageObjectKey({workspaceId,objectUuid:objectRequestId,purpose});
const object={key,objectRequestId,purpose,sizeBytes:3,sha256:'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'};
const source={status:'ok',format:'classtime.review.draft-source.v1',workspaceId,draftRevision:'9007199254740993',
  draft:{workspace:{id:workspaceId}},objects:[object],objectCount:1,totalBytes:3};

function fixture(data: string|null, size=3) {
  const reads:string[]=[];
  const bucket={async get(k:string){
    reads.push(k);
    return data===null?null:{size,body:new Response(data).body} as unknown as R2ObjectBody;
  }} as Pick<R2Bucket,'get'>;
  return {bucket,reads};
}

describe('internal review draft source verification',()=>{
  it('verifies exact file bytes and preserves a bigint revision string',async()=>{
    const f=fixture('abc');
    expect(await verifyReviewBackupDraftSource(f.bucket,workspaceId,source)).toEqual({
      draftRevision:source.draftRevision,objectCount:1,totalBytes:3
    });
    expect(f.reads).toEqual([key]);
  });
  it('fails closed for missing, same-size tampered, short and oversized bytes',async()=>{
    for(const f of [fixture(null),fixture('abd'),fixture('ab'),fixture('abcd'),fixture('abc',4)]){
      await expect(verifyReviewBackupDraftSource(f.bucket,workspaceId,source)).rejects.toMatchObject({code:'state_conflict'});
    }
  });
  it('checks all inventory scope and budget before any storage read',async()=>{
    for(const raw of [
      {...source,workspaceId:objectRequestId},
      {...source,totalBytes:4},
      {...source,objectCount:2},
      {...source,objects:[{...object,key:'untrusted/key'}]},
      {...source,objects:[object,object],objectCount:2,totalBytes:6},
      {...source,objects:[{...object,sizeBytes:10000001}],totalBytes:10000001},
      {...source,objects:[object,{...object,objectRequestId:workspaceId}],objectCount:2,totalBytes:6},
    ]){
      const f=fixture('abc');
      await expect(verifyReviewBackupDraftSource(f.bucket,workspaceId,raw)).rejects.toMatchObject({code:'state_conflict'});
      expect(f.reads).toEqual([]);
    }
  });
});

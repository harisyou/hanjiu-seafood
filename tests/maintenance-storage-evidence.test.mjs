import test from 'node:test';
import assert from 'node:assert/strict';
import { correlateStorageEvidence } from '../scripts/review-maintenance-storage-evidence.mjs';

function fixture(){
  const runId='92411962ad6e44ecae2cf72c3b65a8f0';
  const objectPath='maintenance-tests/'+runId+'/blocked.txt';
  const origin='https://disposable.supabase.co';
  const operationId='09384d59-62a2-447f-8d73-519446aed58f';
  const requestId='01a28c5e-d1ac-746f-8b7d-e5435c426321';
  const recordId=()=>crypto.randomUUID();
  const attempt={operationId,objectPath,expectedMaintenanceVersion:'5',startedAt:'2026-12-19T03:36:30Z'};
  const event={requestId,origin,path:'/storage/v1/object/product-images/'+objectPath,method:'POST',status:500};
  return [{origin,runId,operationId,storage:{activeUploadAttempt:attempt,metadata:'ABSENT',apiVisible:'ABSENT',
    s3Visible:'UNVERIFIED',physical:'UNVERIFIED'},http:[{probe:'service-role Storage upload',...attempt,
    status:500,structure:'json_object',fields:[{path:'root',code:'DatabaseError'}],requestIds:{'sb-request-id':requestId}}]},
  {gateway:{...event,recordId:recordId(),role:'service_role',time:'2026-12-19T03:35:54.028Z'},
    storage:{...event,recordId:recordId(),time:'2026-12-19T03:35:54.117Z',originalError:{
      sqlstate:'55000',message:'maintenance_mode_active',context:'PL/pgSQL function storage_object_guard() line 7 at RAISE'}},
    audit:{origin,enabled:{recordId:recordId(),operationId,oldVersion:'4',newVersion:'5',time:'2026-12-19T03:35:52Z'},
      disabled:{recordId:recordId(),oldVersion:'5',newVersion:'6',time:'2026-12-19T03:35:57Z'}}}];
}

test('request-bound Storage error matches version 4 → 5 → 6 despite client clock skew',()=>{
  const [report,evidence]=fixture();
  const verified=correlateStorageEvidence(report,evidence);
  assert.equal(verified.result,'MATCH_REQUIRES_SOURCE_REVIEW');
  assert.equal(report.storage.physical,'UNVERIFIED');
  assert.equal(report.storage.s3Visible,'UNVERIFIED');
});

test('absence and nearby unjoined database errors cannot establish attribution',()=>{
  const [report,evidence]=fixture();
  assert.equal(correlateStorageEvidence(report).result,'AWAITING_SERVER_EVIDENCE');
  delete evidence.storage.originalError;
  evidence.postgres={sqlstate:'55000',message:'maintenance_mode_active'};
  assert.equal(correlateStorageEvidence(report,evidence).reason,'request_bound_database_error_missing');
});

test('correlation rejects other requests, paths, operations, versions and generic error shapes',()=>{
  for(const mutate of [
    (_,e)=>{e.storage.requestId='other';},
    (_,e)=>{e.gateway.requestId='other';},
    (_,e)=>{e.storage.path+='-other';},
    (_,e)=>{e.audit.enabled.operationId='other';},
    (_,e)=>{e.audit.enabled.newVersion='6';},
    (_,e)=>{e.storage.originalError.context='different trigger';},
    (r)=>{r.http[0].structure='unparseable';},
    (r)=>{r.http[0].fields=[];}
  ]){
    const [report,evidence]=fixture();
    mutate(report,evidence);
    assert.equal(correlateStorageEvidence(report,evidence).result,'FAIL');
  }
});

test('validator output contains only fixed results and never source credentials',()=>{
  const [report,evidence]=fixture();
  evidence.storage.authorization='SECRET';
  evidence.storage.originalError.message='SECRET';
  assert.deepEqual(correlateStorageEvidence(report,evidence),{result:'FAIL',reason:'wrong_database_error'});
});

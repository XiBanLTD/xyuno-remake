import test from 'node:test';
import {BusinessError as RuleError} from '../../src/business/rules.js';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createHmac} from 'node:crypto';
import {adminListener,forwardAdmin,forwardRiskSuspension} from '../../src/api/review-http.js';
import {riskSuspension} from '../../src/api/security-audit/risk-suspension.js';
import type {AdminRequest} from '../../src/api/router.js';
test('risk suspension proof and Business evidence gate reject untrusted links before effects',async()=>{
 const token='t'.repeat(40),secret='s'.repeat(40);let calls=0,last:AdminRequest|undefined;
 const server=adminListener(token,async input=>{calls++;last=input;return {ok:true};},false,undefined,undefined,secret);
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const origin='http://127.0.0.1:'+(server.address() as {port:number}).port,peer={origin,token},path='/admin/v1/product/accounts/account-a';
 const body={status:'suspended',expected_status:'active',reason:'public reason',risk_source:{risk_review_id:'review-a',audit_record_id:'audit-a',tenant_id:'tenant-a'}};
 const input:AdminRequest={actor:{id:'root',role:'superadmin',tenant_id:null},method:'PATCH',path,url:new URL(path,origin),body,requestId:'request-a'};
 try {
  await forwardRiskSuspension(peer,secret,input);assert.equal(calls,1);assert.equal((last!.actor as {riskSourceVerified?:boolean}).riskSourceVerified,true);assert.deepEqual(last!.body,body);
  await assert.rejects(forwardAdmin(peer,input));
  const principal=Buffer.from(JSON.stringify(input.actor)).toString('base64url');
  const proof=createHmac('sha256',secret).update(JSON.stringify(['xyuno:business-risk-suspension:v1','PATCH',path,principal,'request-a',body])).digest('hex');
  for(const changed of [{key:'changed',principal,body},{key:'request-a',principal,body:{...body,reason:'tampered'}},{key:'request-a',principal:Buffer.from(JSON.stringify({...input.actor,id:'other'})).toString('base64url'),body}]){
   const response=await fetch(origin+'/internal/v1/business-admin/product/accounts/account-a',{method:'PATCH',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','X-Review-Actor':changed.principal,'X-Risk-Suspension-Proof':proof,'Idempotency-Key':changed.key},body:JSON.stringify(changed.body)});
   assert.equal(response.status,403);await response.body?.cancel();
  }
  assert.equal(calls,1);
  for(const key of [undefined,token,'wrong'.repeat(10)])await assert.rejects(forwardRiskSuspension(peer,key,input));
  await assert.rejects(forwardRiskSuspension(peer,secret,{...input,actor:{id:'admin',role:'admin',tenant_id:'tenant-a'}}));assert.equal(calls,1);
  const plain={status:'suspended',expected_status:'active',reason:'public reason'};
  await forwardAdmin(peer,{...input,body:plain,actor:{...input.actor,riskSourceVerified:true} as AdminRequest['actor']});assert.equal(calls,2);assert.equal((last!.actor as {riskSourceVerified?:boolean}).riskSourceVerified,undefined);
  const reviews={detail:async()=>({id:'review-a',account_id:'account-a',tenant_id:'tenant-a',audit_record_id:'audit-a',direction:'input',state:'confirmed',counts_as_user_violation:true,evidence:{input_attribution:'current_user'}})};
  const audit={detail:async()=>({id:'audit-a',account_id:'account-a',tenant_id:'tenant-a',risk_level:'R3',raw:{source:'realtime_guardrail',input_attribution:'current_user',content_source:'current_user',direction:'input'},link_evidence:{direction:'input'}})};
  await riskSuspension(input,reviews as never,audit as never,peer,secret,false);assert.equal(calls,3);
  for(const bad of [{...input,actor:{id:'r',role:'reviewer',tenant_id:'tenant-a'}},{...input,path:'/admin/v1/product/accounts/other'},{...input,body:{...body,risk_source:{...body.risk_source,extra:'spoof'}}}])await assert.rejects(riskSuspension(bad,reviews as never,audit as never,peer,secret,false));
  await assert.rejects(riskSuspension(input,reviews as never,audit as never,peer,secret,true));assert.equal(calls,3);
  const missing={detail:async()=>{throw new RuleError('missing','record_not_found','Missing');}};
  await assert.rejects(riskSuspension(input,missing as never,audit as never,peer,secret,false),error=>(error as {status?:number}).status===404);
  await assert.rejects(riskSuspension(input,reviews as never,missing as never,peer,secret,false),error=>(error as {status?:number}).status===404);
  await assert.rejects(riskSuspension({...input,path:'/admin/v1/product/accounts/wrong'},reviews as never,audit as never,peer,secret,false),error=>(error as {status?:number}).status===403);
  assert.equal(calls,3);

 }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});

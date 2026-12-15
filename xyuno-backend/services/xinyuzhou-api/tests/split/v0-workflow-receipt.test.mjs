import test from 'node:test';
import assert from 'node:assert/strict';
import {WorkflowService} from '../../src/business/cases/workflows.js';
import {digest} from '../../src/business/cases/service.js';
import {BusinessError} from '../../src/business/rules.js';

const actor={id:'reviewer',role:'admin',tenant_id:'shop'};
const id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',key='original-key';
function fixture(operation='decide',state='unknown'){
  const original_body=operation==='decide'?{revision:2,conclusion:'approved'}:operation==='check'?{revision:2,check_id:'safety',outcome:'issue',reason:'issue'}:operation==='assign'?{revision:2,assignee:'reviewer',reason:'transfer'}:{revision:2};
  const order={id,source:'creator',domain:'creator',state,assignee:actor.id,config:{reviewers:[actor.id]},evidence:{},history:[],command:{actor,key:'work-order:'+id,path:'/decision',body:{status:'approved'}}};
  let finishes=0,lookups=0,found=true;
  const fp=digest(['/admin/v1/product/work-orders/'+id+'/'+operation,original_body,'shop','admin']);
  const tx={prior:async(owner,k,f)=>{if(owner!==actor.id||k!==key)return undefined;if(f!==fp)throw new BusinessError('conflict','idempotency_conflict','changed fingerprint');return id;},order:async()=>order,receipt:()=>assert.fail('must not insert write receipt')};
  const store={transaction:fn=>fn(tx),order:async()=>order,finish:async()=>{finishes++;order.state='completed';}};
  const dispatch={lookup:async()=>{lookups++;return found?{found:true,result:{ok:true}}:{found:false};},execute:()=>assert.fail('must not execute')};
  return {service:new WorkflowService(store,async()=>[]),dispatch,order,request:{actor,query:{},path:'/admin/v1/product/work-orders/'+id+'/receipt',key,body:{lookup_only:true,source:'creator',operation,original_body}},get finishes(){return finishes},get lookups(){return lookups},missing:()=>{found=false}};
}
test('v0 receipt confirms only matched original write and authoritative receipt',async()=>{
 const f=fixture();const result=await f.service.lookupOrderReceipt(f.request,id,f.dispatch);
 assert.equal(result.lookup_matched,true);assert.equal(result.state,'completed');assert.equal(f.finishes,1);assert.equal(f.lookups,1);
});
test('missing authority receipt preserves unknown and never dispatches',async()=>{
 const f=fixture();f.missing();assert.equal((await f.service.lookupOrderReceipt(f.request,id,f.dispatch)).state,'unknown');assert.equal(f.finishes,0);
});
test('missing original key, wrong source and another command actor cannot confirm',async()=>{
 for(const change of ['key','source','actor']){
  const f=fixture();if(change==='key')f.request.key='missing-key';if(change==='source')f.request.body.source='report';if(change==='actor')f.order.command.actor={...actor,id:'someone-else'};
  await assert.rejects(f.service.lookupOrderReceipt(f.request,id,f.dispatch),{code:change==='key'?'lookup_not_found':change==='source'?'invalid_source':'original_actor_required'});assert.equal(f.finishes,0);assert.equal(f.lookups,0);
 }
});
test('claim, assign and check query their original fingerprints without consulting a later decision',async()=>{
 for(const op of ['claim','assign','check']){const f=fixture(op);assert.equal((await f.service.lookupOrderReceipt(f.request,id,f.dispatch)).lookup_matched,true);assert.equal(f.lookups,0);assert.equal(f.finishes,0);}
});
test('failed and externally completed orders cannot become completed through lookup',async()=>{
 for(const state of ['failed','superseded']){const f=fixture('decide',state);assert.equal((await f.service.lookupOrderReceipt(f.request,id,f.dispatch)).state,state);assert.equal(f.lookups,0);assert.equal(f.finishes,0);}
});

test('original body, operation, role, tenant and target must retain their original identity',async()=>{
 for(const change of ['body','operation','role','tenant','id','actor']){
  const f=fixture();let target=id;
  if(change==='body')f.request.body.original_body.revision++;
  if(change==='operation'){f.request.body.operation='reconcile';f.request.body.original_body={revision:2};}
  if(change==='role')f.request.actor={...actor,role:'dealer'};
  if(change==='tenant')f.request.actor={...actor,tenant_id:'elsewhere'};
  if(change==='id')target='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  if(change==='actor')f.request.actor={...actor,id:'another-reviewer'};
  await assert.rejects(f.service.lookupOrderReceipt(f.request,target,f.dispatch),{code:change==='actor'?'lookup_not_found':'idempotency_conflict'});
  assert.equal(f.finishes,0);assert.equal(f.lookups,0);
 }
});

test('archive-only completed orders need their original authoritative receipt',async()=>{
 for(const result of [null,{archive_receipt:true}]){
  const f=fixture('decide','completed');f.order.result=result;f.missing();
  await assert.rejects(f.service.lookupOrderReceipt(f.request,id,f.dispatch),{code:'lookup_unconfirmed'});assert.equal(f.finishes,0);
  const g=fixture('decide','completed');g.order.result=result;
  assert.equal((await g.service.lookupOrderReceipt(g.request,id,g.dispatch)).lookup_matched,true);assert.equal(g.lookups,1);
 }
});

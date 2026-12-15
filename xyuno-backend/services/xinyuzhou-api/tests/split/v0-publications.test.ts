import test from 'node:test';
import assert from 'node:assert/strict';
import {V0Publications,type V0PublicationRecord} from '../../src/business/cases/v0-publications.ts';
import {V0Creators} from '../../src/business/cases/v0-creators.ts';
import {LegacyCreatorPeer} from '../../src/infrastructure/v0/creator-peer.ts';
import type {CaseService} from '../../src/business/cases/service.ts';
import type {WorkOrder} from '../../src/business/ports/workflows.ts';
import type {CaseArchiveEvent} from '../../src/shared/case-archive.ts';
const actor={id:'reviewer',role:'admin',tenant_id:'tenant-a'};
const row:V0PublicationRecord={id:'review-a',tenant_id:'tenant-a',account_id:'user',status:'pending',created_at:'2026-12-07T00:00:00Z',decided_at:null,account_name:'User',publication_id:'pub-a',work_id:'work-a',source_revision:7,snapshot:{name:'Submitted title',content:{text:'Submitted text',imageId:'asset_test'}},requested_visibility:'unlisted'};
function fixture(source='legacy-a'){
 const events:CaseArchiveEvent[]=[];let current=structuredClone(row);let sent:unknown;let receipt:unknown;
 const authority={review:async()=>current,reviews:async()=>[current],reviewers:async()=>[{id:'restricted',name:'restricted',role:'admin',tenant_id:actor.tenant_id,disabled:false,access:'review_tickets'}],
 reviewDecision:async(id:string,body:unknown,key:string)=>{sent={id,body,key};return {id,status:'approved'};},reviewReceipt:async(id:string,body:unknown,key:string)=>{receipt={id,body,key};return {found:false as const};}};
 const cases={receive:async(event:CaseArchiveEvent)=>{events.push(event);},decide:async(_d:string,_id:string,_r:unknown,peer:{execute:(attempt:string)=>Promise<unknown>})=>peer.execute(row.id)} as unknown as CaseService;
 const service=new V0Publications(source,cases,authority);
 const order={id:'order',domain:'review',case_id:'archived-review',tenant_id:'tenant-a',evidence:{legacy_target_id:source,legacy_id:row.id,legacy_attempt:row.id},command:{actor,path:'/admin/v1/product/reviews/archived-review/decision',key:'work-order:original',body:{status:'approved',reason:'Verified',age_rating:'adult'}}} as WorkOrder;
 const request={actor,method:'POST',path:'/admin/v1/product/work-orders/order/decide',requestId:'browser-original',body:{}};
 return {events,service,order,request,authority,cases,setCurrent:(value:V0PublicationRecord)=>{current=value;},sent:()=>sent,receipt:()=>receipt};
}
test('publication sync preserves submitted snapshot and legacy review ID as attempt; repeated sync is deterministic',async()=>{
 const f=fixture();await f.service.sync(actor);await f.service.sync(actor);assert.deepEqual(f.events[0],f.events[1]);assert.equal(f.events[0].attempt_id,row.id);
 assert.deepEqual(f.events[0].evidence.snapshot,row.snapshot);assert.equal(f.events[0].evidence.requested_visibility,'unlisted');assert.equal(JSON.stringify(f.events[0]).includes('expires_at'),false);
 f.setCurrent({...row,status:'cancelled',decided_at:'2026-12-07T01:00:00Z'});await f.service.sync(actor);assert.equal(f.events[2].case_id,f.events[0].case_id);assert.equal(f.events[2].version,'2');
});
test('same legacy ID from separate authorities is isolated',async()=>{const a=fixture('a'),b=fixture('b');await a.service.sync(actor);await b.service.sync(actor);assert.notEqual(a.events[0].case_id,b.events[0].case_id);assert.notEqual(a.events[0].event_id,b.events[0].event_id);});
test('cross tenant rows are refused before archival',async()=>{const f=fixture();f.setCurrent({...row,tenant_id:'tenant-b'});await assert.rejects(f.service.sync(actor),{code:'permission_denied'});assert.equal(f.events.length,0);});
test('dispatch and receipt keep the original key, reason, age rating and authority attempt',async()=>{
 const f=fixture(),d=f.service.dispatch(actor,f.request);await d.execute(f.order);await d.lookup(f.order);
 const expected={id:row.id,body:{status:'approved',reason:'Verified',age_rating:'adult',expectedAttempt:row.id},key:'work-order:original'};assert.deepEqual(f.sent(),expected);assert.deepEqual(f.receipt(),expected);
});
test('external legacy decisions are refused rather than assigned a fabricated receipt',async()=>{const f=fixture();f.setCurrent({...row,status:'approved'});await assert.rejects(f.service.dispatch(actor,f.request).execute(f.order),{code:'external_processed'});assert.equal(f.sent(),undefined);});
test('reconciliation cannot substitute actor or authority',async()=>{const f=fixture();await assert.rejects(f.service.dispatch({...actor,id:'other'},f.request).lookup(f.order),{code:'original_actor_required'});f.order.evidence.legacy_target_id='other';await assert.rejects(f.service.dispatch(actor,f.request).lookup(f.order),{code:'invalid_source'});});
test('restricted operator can be selected only for publication workflows',async()=>{
 const f=fixture();await f.service.directory(actor.tenant_id,['restricted']);
 const creators=new V0Creators('legacy-a',f.cases,f.authority as any);await assert.rejects(creators.directory(actor.tenant_id,['restricted']),{code:'invalid_reviewer'});
});
test('restricted legacy reviewer authenticates publication-only without suspension capability',async()=>{
 const real=globalThis.fetch;globalThis.fetch=async()=>Response.json({...actor,access:'review_tickets'});
 try{const peer=new LegacyCreatorPeer('http://legacy.invalid','http://management.invalid','Bearer isolated-test');await assert.rejects(peer.actor(),{code:'legacy_permission_denied'});const result=await peer.actor({allowPublication:true});assert.equal(result.access,'review_tickets');assert.deepEqual(result.capabilities,[]);}finally{globalThis.fetch=real;}
});

test('restricted publication candidate can claim and decide but cannot configure flows',async()=>{
 const {WorkflowService}=await import('../../src/business/cases/workflows.ts');
 const reviewer={id:'restricted',role:'admin',tenant_id:'tenant-a'},f=fixture();
 const order={...f.order,source:'publication',state:'available',status:'pending',revision:1,history:[],assignee:null,config:{name:'Publication',reviewers:[reviewer.id],actions:['publish'],reasons:[],checks:[]}} as unknown as WorkOrder;
 let executed:WorkOrder|undefined;
 const tx={prior:async()=>undefined,receipt:async()=>{},order:async()=>order,
  assign:async(_id:string,id:string)=>{order.assignee=id;order.state='assigned';order.revision++;},
  decide:async(_id:string,conclusion:string,action:string,reason:string,command:any)=>{Object.assign(order,{conclusion,action,reason,command,state:'executing'});order.revision++;}};
 const store={transaction:async(fn:any)=>fn(tx),order:async()=>order,finish:async(_id:string,state:string)=>{order.state=state as WorkOrder['state'];}};
 const service=new WorkflowService(store as any,async()=>[]);
 const request={actor:reviewer,query:{},key:'restricted-claim-original',path:'/admin/v1/product/work-orders/order/claim',body:{revision:1}};
 const dispatch={lookup:async()=>({found:false as const}),execute:async(o:WorkOrder)=>{executed=structuredClone(o);return {status:'approved'};},definite:()=>false,message:()=>''};
 await service.changeOrder(request,order.id,'claim',dispatch,async()=>{});assert.equal(order.assignee,reviewer.id);
 await service.changeOrder({...request,key:'restricted-decide-original',body:{revision:2,conclusion:'approved',reason:'Reviewed',age_rating:'adult'}},order.id,'decide',dispatch,async()=>{});
 assert.equal(order.state,'completed');assert.deepEqual(executed?.command?.actor,reviewer);assert.equal(executed?.command?.key,'work-order:order');assert.equal(executed?.command?.body.age_rating,'adult');
 await assert.rejects(service.changeFlow({...request,body:{}},undefined,'',async()=>{}),{code:'permission_denied'});
});

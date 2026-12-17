import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';

test('current account, invitation and billing endpoints on the dual database Business ingress',async t=>{
 const f=await endpointFixture(t,'case-extra-endpoints');
 const admin=(method,path,body,options={})=>f.call(method,'/admin/v1/product'+path,body,{actor:'dealer',...options});
 const customer=await admin('POST','/accounts/create',{email:randomUUID()+'@example.test',password:'local-fixture-password',name:'本地验收',is_beta:true});
 assert.ok(customer.id);
 // The hover summary uses the detail's tenant scope and omits contact details and history.
 const brief=await admin('GET','/accounts/'+customer.id+'/summary',undefined,{route:'/admin/v1/product/accounts/:id/summary'});
 assert.deepEqual(Object.keys(brief).sort(),['created_at','id','is_beta','last_active_at','name','product_status','registration_source','tenant_id']);
 assert.equal(brief.name,'本地验收');assert.equal(brief.is_beta,true);assert.equal(brief.registration_source,'admin');
 await admin('GET','/accounts/acc_missing/summary',undefined,{route:'/admin/v1/product/accounts/:id/summary',status:404,code:'not_found'});
 await admin('DELETE','/accounts/'+customer.id,{expected_status:'active'},{route:'/admin/v1/product/accounts/:id'});
 const invitation=await admin('POST','/invite-policy/records',{tenant_id:'tenant-a',enabled:false,bind_reward:7});
 assert.equal(invitation.tenant_id,'tenant-a');
 const policies=await admin('GET','/invite-policy/records');assert.ok(policies.items.some(x=>x.tenant_id==='tenant-a'));
 // Fresh loopback fixtures have no restored ledger history; generate one through
 // the actual ledger functions. Restored/schema archive modes keep their data unchanged.
 if(process.env.XYUNO_CASE_TEST_LOOPBACK==='1' && f.databaseFixture.mode==='fresh-schema' &&
    !process.env.XYUNO_CASE_TEMPLATE && !process.env.XYUNO_ENDPOINT_DATA_SEED && !process.env.XYUNO_ENDPOINT_SCHEMA_ARCHIVE){
  const db=f.reviewClient.business.db,schema=f.reviewClient.business.billing.schema,request=randomUUID();
  await db.query(`INSERT INTO ${schema}.prices(model,mode,input_price,output_price,max_charge) VALUES ('case-extra-model','tokens',1000,2000,100)`);
  const adjusted=await db.query(`SELECT ${schema}.adjust('tenant-a','alice','credit',1000,'isolated endpoint fixture') result`);
  assert.equal(adjusted.rows[0].result.ok,true);
  const reserved=await db.query(`SELECT ${schema}.reserve('tenant-a','alice',$1,'history','case-extra-model',0) result`,[request]);
  assert.equal(reserved.rows[0].result.ok,true);
  const finished=await db.query(`SELECT ${schema}.finish('tenant-a','alice',$1,'success',0,$2,NULL,'') result`,[request,JSON.stringify({prompt_tokens:20,completion_tokens:6,total_tokens:26})]);
  assert.equal(finished.rows[0].result.ok,true);
 }
 const usage=await admin('GET','/model-usage',undefined,{actor:'root'});
 assert.ok(usage.items.length,'restored usage entries are visible to the authorized root');
 const detail=await admin('GET','/billing/request?usage_id='+encodeURIComponent(usage.items[0].id),undefined,{actor:'root',route:'/admin/v1/product/billing/request'});
 assert.equal(detail.id,usage.items[0].id);
});

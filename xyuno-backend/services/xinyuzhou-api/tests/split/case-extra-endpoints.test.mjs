import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';

test('current account, invitation and billing endpoints on the dual database Business ingress',async t=>{
 const f=await endpointFixture(t,'case-extra-endpoints');
 const admin=(method,path,body,options={})=>f.call(method,'/admin/v1/product'+path,body,{actor:'dealer',...options});
 const customer=await admin('POST','/accounts/create',{email:randomUUID()+'@example.test',password:'local-fixture-password',name:'本地验收',is_beta:true});
 assert.ok(customer.id);
 await admin('DELETE','/accounts/'+customer.id,{expected_status:'active'},{route:'/admin/v1/product/accounts/:id'});
 const invitation=await admin('POST','/invite-policy/records',{tenant_id:'tenant-a',enabled:false,bind_reward:7});
 assert.equal(invitation.tenant_id,'tenant-a');
 const policies=await admin('GET','/invite-policy/records');assert.ok(policies.items.some(x=>x.tenant_id==='tenant-a'));
 const usage=await admin('GET','/model-usage',undefined,{actor:'root'});
 assert.ok(usage.items.length,'restored usage entries are visible to the authorized root');
 const detail=await admin('GET','/billing/request?usage_id='+encodeURIComponent(usage.items[0].id),undefined,{actor:'root',route:'/admin/v1/product/billing/request'});
 assert.equal(detail.id,usage.items[0].id);
});

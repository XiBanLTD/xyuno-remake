import test from 'node:test';
import assert from 'node:assert/strict';
import { ProductAdminOperations } from '../../src/business/product/operations-admin.js';
import { adminRoute, adminWriteOperation } from '../../src/api/product/admin-operation-routes.js';
import { WorkflowService } from '../../src/business/cases/workflows.js';
test('price reads and writes reject tenant operators before billing, mutation and audit', async()=>{
 let effects=0;
 const operations=new ProductAdminOperations({transaction:async run=>run({repository:new Proxy({}, {get:()=>async()=>{effects++;throw Error('unexpected repository');}}),requireBilling:async()=>{effects++;throw Error('unexpected billing');}})});
 for(const role of ['admin','dealer']){
  const actor={id:'op',role,tenant_id:'t'};
  await assert.rejects(operations.adminHandle({actor,method:'GET',path:'/prices',query:{},route:adminRoute('GET','/prices')}),{code:'permission_denied'});
  await assert.rejects(operations.adminWrite({requireBilling:async()=>{effects++;}}, {actor,path:'/prices',body:{},tenant:'t',method:'POST',operation:adminWriteOperation('/prices')}),{code:'permission_denied'});
 }
 assert.equal(effects,0);
});
test('work-order tenant query narrows superadmin scope and never widens tenant operator visibility',async()=>{
 const calls=[];
 const service=new WorkflowService({orders:async(...args)=>{calls.push(args);return [];}},async()=>[]);
 const invoke=(role,tenant_id,query)=>service.orders({actor:{id:'op',role,tenant_id},query,body:{},key:'test',path:'/test'});
 await invoke('superadmin',null,{tenant_id:'chosen',source:'support',states:'available'});
 assert.equal(calls[0][0],'chosen');assert.equal(calls[0][3],'support');assert.equal(calls[0][9],'available');
 await invoke('admin','t',{tenant_id:'t'});assert.equal(calls[1][0],'t');assert.equal(calls[1][1],'op');
 await assert.rejects(invoke('admin','t',{tenant_id:'other'}),{code:'permission_denied'});assert.equal(calls.length,2);
});

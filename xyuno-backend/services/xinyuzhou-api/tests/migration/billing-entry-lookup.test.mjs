import test from 'node:test';
import assert from 'node:assert/strict';
import {BillingUseCase} from '../../src/business/billing/service.js';
test('exact ledger lookup validates identity and rejects invalid or ambiguous selectors before reading',async()=>{
 const calls=[];
 const useCase=new BillingUseCase({read:{entries:async(...args)=>{calls.push(args);return [{id:7}];}}});
 const account={tenant_id:'tenant',upstream_user_id:'user'};
 assert.deepEqual(await useCase.entries(account,{entryId:'7',limit:1}),{items:[{id:7}],has_more:false,next_cursor:null});
 assert.deepEqual(calls[0],[['tenant','user'],null,1,undefined,'','7']);
 for(const entryId of ['', '0','-1','01','1.1',' 1','1e2','9223372036854775808',7,null])
  await assert.rejects(useCase.entries(account,{entryId}),{code:'invalid_pagination'});
 for(const selector of [{cursor:''},{sort:''},{kinds:''}])
  await assert.rejects(useCase.entries(account,{entryId:'7',...selector}),{code:'invalid_pagination'});
 assert.equal(calls.length,1);
});

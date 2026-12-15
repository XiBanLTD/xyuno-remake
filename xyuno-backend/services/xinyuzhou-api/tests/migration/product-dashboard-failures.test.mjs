import test from 'node:test';
import assert from 'node:assert/strict';
import {dashboardRead} from '../../src/business/product/dashboard.js';
import {readDashboardSnapshot} from '../../src/business/product/dashboard-snapshots.js';
const query={view:'failures',range:'custom',from:'2026-01-01T00:00:00Z',to:'2026-01-02T00:00:00Z',error_code:'insufficient_balance',failure_page:'2',failure_limit:'10'};
test('failure drilldown preserves exact window, tenant, error and server pagination without snapshot cache',async()=>{
 const repository={failureDetails:async(values,code,feature,limit,offset)=>{
  assert.equal(values[0],'tenant-a');assert.equal(values[1].toISOString(),'2026-01-01T00:00:00.000Z');assert.equal(values[2].toISOString(),'2026-01-02T00:00:00.000Z');
  assert.equal(code,'insufficient_balance');assert.equal(feature,null);assert.equal(limit,10);assert.equal(offset,10);
  return {items:[{id:'event-11',account_id:'actual-user'}],total:12};
 }};
 const store=new Proxy({},{get(){throw Error('must bypass snapshots');}});
 const result=await readDashboardSnapshot(repository,store,{role:'admin'},'tenant-a',query);
 assert.equal(result.total,12);assert.equal(result.items[0].account_id,'actual-user');assert.equal(result.page,2);
});
test('failure drilldown denies cross tenant, unrecognized errors and invalid pagination',async()=>{
 const input={actor:{role:'admin'},tenant:'tenant-a',query};
 for(const patch of [{tenant_id:'tenant-b'},{error_code:'technical_secret'},{failure_page:'-1'},{failure_limit:'101'}]){
  await assert.rejects(()=>dashboardRead({}, {...input,query:{...query,...patch}}));
 }
});

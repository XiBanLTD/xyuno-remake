import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';
import {storedRecordConcurrency} from './fixtures/stored-record-concurrency.mjs';
const concurrency=12;
const burst=operation=>Promise.all(Array.from({length:concurrency},(_,index)=>operation(index)));

test('HTTP concurrency preserves dashboard reads, revision arbitration, idempotent payment and ledger conservation without pg query overlap warnings',{timeout:(process.env.XYUNO_ENDPOINT_DATA_SEED||process.env.XYUNO_CASE_TEMPLATE)?180000:60000},async t=>{
 const warnings=[];
 const onWarning=warning=>{if(warning.name==='DeprecationWarning'&&warning.message.includes('Calling client.query() when the client is already executing a query'))warnings.push(warning.message);};
 process.on('warning',onWarning);
 const f=await endpointFixture(t,'pg_concurrency');
 t.after(()=>process.removeListener('warning',onWarning));
 const alice=await f.account('alice'),bob=await f.account('bob'),carol=await f.account('carol');
 const user=(method,path,body,options={})=>f.call(method,'/api/v1'+path,body,{verify:r=>assert.ok(r&&typeof r==='object'),...options,route:'/api/v1'+(options.route||path.split('?')[0])});
 const admin=(method,path,body,options={})=>f.call(method,'/admin/v1/product'+path,body,{actor:'dealer',verify:r=>assert.ok(r&&typeof r==='object'),...options,route:'/admin/v1/product'+(options.route||path.split('?')[0])});

 await t.test('12 concurrent same-key creates insert exactly one owned work, and different actors remain isolated',async()=>{
  const key=randomUUID(),body={kind:'character',name:'并发作品',content:{identity:'并发测试角色'}};
  const copies=await burst(()=>user('POST','/works',body,{key}));
  const workId=copies[0].id;assert.equal(new Set(copies.map(row=>row.id)).size,1);
  assert.equal((await f.db.query('SELECT count(*)::int n FROM personal_works WHERE account_id=$1',[alice.account_id])).rows[0].n,1);
  const actors=['alice','bob','carol'];
  await burst(async index=>{const actor=actors[index%actors.length];const me=await user('GET','/me',undefined,{actor});assert.equal(me.account_id,{alice,bob,carol}[actor].account_id);const works=await user('GET','/works',undefined,{actor});assert.deepEqual(works.items.map(row=>row.id),actor==='alice'?[workId]:[]);});
  await user('GET','/works/'+workId,undefined,{actor:'bob',status:404,code:'not_found',route:'/works/:id'});
 });

 await t.test('12 distinct requests with the same revision commit one winner and roll back every loser',async()=>{
  const work=(await user('GET','/works')).items[0];
  const attempts=await burst(async index=>{
   const path='/api/v1/works/'+work.id,body={revision:0,name:'争抢版本-'+index};
   const item={method:'PATCH',route:'/api/v1/works/:id',path,actor:'alice',request:body,expectedStatuses:[200,409],assertions:['one successful revision winner across burst','losers preserve revision_conflict','persisted winner matches response']};
   try{
    const response=await fetch(f.base+path,{method:'PATCH',headers:{Authorization:'Bearer '+f.token('alice'),Origin:f.base,'Content-Type':'application/json','Idempotency-Key':randomUUID()},body:JSON.stringify(body)});const result=await response.json();item.actualStatus=response.status;item.response=result;
    assert.ok(response.status===200||response.status===409,JSON.stringify(result));if(response.status===409)assert.equal(result.error.code,'revision_conflict');else assert.equal(result.revision,1);
    f.record({...item,passed:true});return{status:response.status,result};
   }catch(error){f.record({...item,passed:false,failure:error.message});throw error;}
  });
  const winners=attempts.filter(row=>row.status===200);assert.equal(winners.length,1);assert.equal(attempts.filter(row=>row.status===409).length,concurrency-1);
  const saved=await user('GET','/works/'+work.id,undefined,{route:'/works/:id'});assert.equal(saved.name,winners[0].result.name);assert.equal(saved.revision,1);
 });

 await t.test('concurrent same-order payment and refund produce one entry per effect and conserve balance',async()=>{
  const product=await admin('POST','/catalog',{name:'并发充值积分',kind:'credits',price:0,config:{credits:10000}});
  const order=await user('POST','/commerce/orders',{product_id:product.id});
  await burst(()=>user('POST','/commerce/orders/'+order.id+'/pay-sandbox',{}, {route:'/commerce/orders/:id/pay-sandbox',verify:r=>assert.equal(r.status,'paid')}));
  let ledger=await user('GET','/commerce/ledger');assert.equal(ledger.items.length,1);assert.equal(ledger.items[0].operation_id,'adjust:order:'+order.id);assert.equal(BigInt(ledger.items[0].amount),10000n);
  assert.equal(BigInt((await user('GET','/commerce/wallet')).balance),10000n);
  // Distinct idempotency keys exercise the order-state guard, not just HTTP request replay.
  await burst(()=>user('POST','/commerce/orders/'+order.id+'/refund',{}, {route:'/commerce/orders/:id/refund',verify:r=>assert.equal(r.status,'refunded')}));
  ledger=await user('GET','/commerce/ledger');assert.equal(ledger.items.length,2);assert.equal(new Set(ledger.items.map(row=>row.operation_id)).size,2);assert.equal(ledger.items.reduce((sum,row)=>sum+BigInt(row.amount),0n),0n);
  assert.equal(BigInt((await user('GET','/commerce/wallet')).balance),0n);
  assert.equal(BigInt((await user('GET','/commerce/wallet',undefined,{actor:'bob'})).balance),0n);
  assert.equal((await user('GET','/commerce/orders')).items[0].status,'refunded');
  // Separate accounts remain usable while the original account drains repeated payment requests.
  const orders=await Promise.all(['alice','bob'].map(actor=>user('POST','/commerce/orders',{product_id:product.id},{actor})));
  const actors=['alice','bob'];await burst(index=>user('POST','/commerce/orders/'+orders[index%2].id+'/pay-sandbox',{}, {actor:actors[index%2],route:'/commerce/orders/:id/pay-sandbox'}));
  for(const actor of actors){assert.equal(BigInt((await user('GET','/commerce/wallet',undefined,{actor})).balance),10000n);const entries=(await user('GET','/commerce/ledger',undefined,{actor})).items;assert.equal(entries.filter(row=>row.operation_id==='adjust:order:'+orders[actors.indexOf(actor)].id).length,1);}
 });

 await t.test('18 concurrent dashboard reads retain every view and tenant access across the fixed main pool',async()=>{
  await f.server.business.product.sampleDashboardPresence();
  const views=['overview','realtime','features','users','works','push'];
  const checks={overview:r=>assert.equal(typeof r.kpis.new_users,'number'),realtime:r=>assert.equal(typeof r.online.running_tasks,'number'),features:r=>assert.ok(Array.isArray(r.features)),users:r=>assert.ok(Array.isArray(r.dau)),works:r=>assert.ok(Array.isArray(r.works)),push:r=>assert.equal(typeof r.push_total,'number')};
  await Promise.all(Array.from({length:18},(_,index)=>{const view=views[index%views.length];return admin('GET','/dashboard?view='+view,undefined,{verify:r=>{assert.equal(r.range,'24h');checks[view](r);}});}));
  assert.equal(f.db.pool.options.max,8,'main pool stays at the 1212 size of 8; no expansion used to hide overlapping work');
  await burst(index=>user('GET','/commerce/wallet',undefined,{actor:index%2?'alice':'bob',verify:r=>assert.equal(BigInt(r.balance),10000n)}));
 });
 if(f.databaseFixture?.existingBusinessRows)await storedRecordConcurrency(t,f);
 // pg emits warnings on nextTick. Observe them rather than muting emitWarning or stderr.
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(warnings,[],'same-client overlap must be removed, not merely hidden');
});

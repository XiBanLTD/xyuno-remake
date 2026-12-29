import test from 'node:test';
import assert from 'node:assert/strict';
import {adminFixture} from '../helpers/admin-operations-fixture.mjs';
// Batch 2 (H3, H4, H5): the operator publishes purpose prices and benefits through the product admin entry.
const P=1_000_000;
const prices=(expected,extra={})=>({expected_revision:expected,rules:[{purpose:'turn',model:'m1',price:5*P,free_price:3*P,allow_free:true},{purpose:'candidate',model:'m1',price:2*P,free_price:0,allow_free:false}],...extra});
test('purpose prices: superadmin only, revisioned, replayed by key and audited',async t=>{
 const f=await adminFixture(t);
 const read=who=>f.call('/purpose-prices',{who});
 assert.equal((await read(f.root)).revision,0);
 for(const who of [f.admin,f.dealer]){
  await assert.rejects(read(who),{code:'permission_denied'});
  await assert.rejects(f.call('/purpose-prices',{method:'POST',who,body:prices(0)}),{code:'permission_denied'});
 }
 await assert.rejects(f.call('/purpose-prices',{method:'PATCH',who:f.root,body:prices(0)}),{code:'method_not_allowed',status:405});
 await assert.rejects(f.call('/purpose-prices/x',{who:f.root}),{code:'not_found'});
 await assert.rejects(f.call('/purpose-prices',{method:'POST',who:f.root,body:prices(0,{rules:[]})}),{code:'invalid_price'});
 await assert.rejects(f.call('/purpose-prices',{method:'POST',who:f.root,body:{...prices(0),extra:1}}),{code:'unknown_field'});
 assert.equal(await f.count('SELECT count(*) n FROM product_operations'),0,'a refused write leaves no audit');
 const first=await f.call('/purpose-prices',{method:'POST',who:f.root,body:prices(0,{settings:{short_memory:{charge_below:12,default_interval:10}}}),key:'pp-key-1'});
 assert.equal(first.revision,1);assert.equal(first.settings.short_memory.default_interval,10);
 const replay=await f.call('/purpose-prices',{method:'POST',who:f.root,body:prices(0,{settings:{short_memory:{charge_below:12,default_interval:10}}}),key:'pp-key-1'});
 assert.deepEqual(replay,first,'a replayed key publishes nothing new');
 await assert.rejects(f.call('/purpose-prices',{method:'POST',who:f.root,body:prices(0),key:'pp-key-1'}),{code:'idempotency_conflict'});
 await assert.rejects(f.call('/purpose-prices',{method:'POST',who:f.root,body:prices(0),key:'pp-key-2'}),{code:'revision_conflict'});
 const audit=await f.one("SELECT action,tenant_id,actor_id,resource_id FROM product_operations WHERE action='POST /purpose-prices'");
 assert.deepEqual(audit,{action:'POST /purpose-prices',tenant_id:'*',actor_id:'root',resource_id:'1'});
 assert.equal(await f.count('SELECT count(*) n FROM product_operations'),1);
 const second=await f.call('/purpose-prices',{method:'POST',who:f.root,body:prices(1,{rules:[{purpose:'turn',model:'m1',price:6*P,free_price:3*P,allow_free:true}]}),key:'pp-key-3'});
 assert.equal(second.revision,2);
 assert.equal((await read(f.root)).rules.length,1);
 assert.equal(await f.count("SELECT count(*) n FROM admin_dispatch_billing.purpose_prices"),2,'both versions are kept');
});
test('benefits: superadmin only, revisioned, replayed by key and audited',async t=>{
 const f=await adminFixture(t);
 const body=(expected,extra={})=>({expected_revision:expected,daily_plan:true,opening:5,daily:20,free_rounds:20,tiers:[{id:'vip',name:'月卡',opening:100,daily:50,unlimited:true}],...extra});
 const initial=await f.call('/benefits',{who:f.root});
 assert.deepEqual([initial.revision,initial.daily_plan,initial.free_rounds],[0,false,20]);
 await assert.rejects(f.call('/benefits',{who:f.admin}),{code:'permission_denied'});
 await assert.rejects(f.call('/benefits',{method:'POST',who:f.admin,body:body(0)}),{code:'permission_denied'});
 await assert.rejects(f.call('/benefits',{method:'POST',who:f.root,body:body(0,{free_rounds:0})}),{code:'invalid_benefits'});
 const one=await f.call('/benefits',{method:'POST',who:f.root,body:body(0),key:'ben-key-1'});
 assert.deepEqual([one.revision,one.daily_plan,one.tiers[0].id],[1,true,'vip']);
 assert.deepEqual(await f.call('/benefits',{method:'POST',who:f.root,body:body(0),key:'ben-key-1'}),one);
 await assert.rejects(f.call('/benefits',{method:'POST',who:f.root,body:body(0),key:'ben-key-2'}),{code:'revision_conflict'});
 const two=await f.call('/benefits',{method:'POST',who:f.root,body:body(1,{free_rounds:40}),key:'ben-key-3'});
 assert.deepEqual([two.revision,two.free_rounds],[2,40]);
 assert.equal((await f.call('/benefits',{who:f.root})).free_rounds,40);
 assert.equal(await f.count("SELECT count(*) n FROM product_operations WHERE action='POST /benefits'"),2);
 await assert.rejects(f.db.query("DELETE FROM admin_dispatch_billing.benefit_policies"),/append-only/);
});

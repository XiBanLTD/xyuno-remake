import test from 'node:test';
import assert from 'node:assert/strict';
import {adminFixture} from '../helpers/admin-operations-fixture.mjs';
import {createPayments} from '../../src/runtime/payments.js';
// Batch 3 (E5, H11): the operator publishes real offers by revision; the product service answers on its admin routes.
const offer=(sku,expected,extra={})=>({sku,expected_revision:expected,kind:'credits',name:'6电量',amount_minor:600,base_points:6,first_bonus_points:2,regular_bonus_points:1,days:null,channels:['wechat'],enabled:true,...extra});
test('offers publish by revision, validate, replay and stay append-only',async t=>{
 const f=await adminFixture(t,{schema:'pay_offers_admin'});
 f.product.payments=createPayments(f.db,f.billing,{channels:[],processing:false,newOrders:new Set()});
 const read=who=>f.call('/payment-offers',{who});
 const publish=(body,{who=f.root,key}={})=>f.call('/payment-offers',{method:'POST',who,body,key});
 await t.test('only a superadmin reads or publishes; a tenant operator is refused',async()=>{
  await assert.rejects(read(f.admin),{code:'permission_denied'});
  await assert.rejects(publish({items:[offer('a',0)]},{who:f.admin}),{code:'permission_denied'});
  assert.deepEqual((await read(f.root)).items,[]);
 });
 await t.test('a first publication starts at revision 1 and is audited with the revision it made',async()=>{
  const result=await publish({items:[offer('pack6',0),offer('vip',0,{kind:'membership',name:'月卡',amount_minor:3000,base_points:0,first_bonus_points:0,regular_bonus_points:0,days:30,channels:['alipay','wechat']})]});
  assert.deepEqual(result.changed,['pack6@1','vip@1']);
  assert.deepEqual(result.items.map(i=>[i.sku,i.revision,i.channels,i.updated_by]),[['pack6',1,['wechat'],'root'],['vip',1,['alipay','wechat'],'root']]);
  const audit=await f.one("SELECT action,actor_id,resource_id FROM product_operations WHERE action='POST /payment-offers'");
  assert.deepEqual(audit,{action:'POST /payment-offers',actor_id:'root',resource_id:'pack6@1,vip@1'});
 });
 await t.test('a stale revision refuses the whole publication and reports the current one',async()=>{
  await assert.rejects(publish({items:[offer('pack6',1,{amount_minor:700}),offer('vip',0)]}),{code:'revision_conflict'});
  assert.equal(await f.one("SELECT count(*)::int n FROM product_operations WHERE action='POST /payment-offers'").then(r=>r.n),1,'a refused publication leaves no audit');
  assert.equal((await read(f.root)).items.find(i=>i.sku==='pack6').amount_minor,600,'nothing was applied');
  assert.equal((await f.one("SELECT count(*)::int n FROM payment_offers")).n,2);
 });
 await t.test('unchanged content adds nothing and a change adds one revision, keeping the old',async()=>{
  assert.deepEqual((await publish({items:[offer('pack6',1)]})).changed,[]);
  assert.equal((await f.one("SELECT count(*)::int n FROM payment_offers WHERE sku='pack6'")).n,1);
  const next=await publish({items:[offer('pack6',1,{amount_minor:700})]});
  assert.deepEqual(next.changed,['pack6@2']);
  assert.deepEqual((await f.db.query("SELECT revision,amount_minor FROM payment_offers WHERE sku='pack6' ORDER BY revision")).rows,[{revision:1,amount_minor:600},{revision:2,amount_minor:700}]);
  await assert.rejects(f.db.query("UPDATE payment_offers SET amount_minor=1 WHERE sku='pack6'"),{code:'23000'});
 });
 await t.test('invalid offers are refused before any revision is read',async()=>{
  const bad=async(change,code='invalid_offer')=>assert.rejects(publish({items:[{...offer('x',0),...change}]}),{code});
  await bad({amount_minor:0});await bad({amount_minor:2147483648});await bad({amount_minor:1.5});await bad({sku:'bad sku'});await bad({name:'  '});
  await bad({base_points:0});await bad({base_points:999999,first_bonus_points:2});await bad({days:30});await bad({channels:['wechat','wechat']});await bad({channels:['apple']});
  await bad({enabled:'yes'});await bad({kind:'decoration'});await bad({kind:'membership',base_points:0,first_bonus_points:0,regular_bonus_points:0,days:0});
  await bad({expected_revision:-1});await bad({extra:1},'unknown_field');
  await assert.rejects(publish({items:[offer('x',0),offer('x',0)]}),{code:'invalid_offer'});
  await assert.rejects(publish({items:[]}),{code:'invalid_offer'});
  assert.equal((await f.one("SELECT count(*)::int n FROM payment_offers")).n,3);
 });
 await t.test('the catalog an account sees follows the published offers',async()=>{
  await f.db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('p1','tenant','up-p1','{}')");
  const catalog=await f.product.payments.unit.transaction(s=>f.product.payments.service.catalog(s,{id:'p1',tenant_id:'tenant'},false));
  assert.deepEqual(catalog.items.concat(catalog.first_recharge.offer?[catalog.first_recharge.offer]:[]).map(i=>i.sku),['pack6'],'no channel is open, so no one can buy, but the offer is listed empty of channels');
 });
});

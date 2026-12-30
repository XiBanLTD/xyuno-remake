import test from 'node:test';
import assert from 'node:assert/strict';
import {creatorFixture as setup,P} from '../helpers/creator-fixture.mjs';
import {createCreatorRevenue} from '../../src/runtime/creator-revenue.js';
// Batch 5 (H7, F1): what the operator reads and publishes. The rules are the superadmin's; a tenant operator sees only their authors.
const body=(over={})=>({action:'rules',version:1,enabled:true,rate:20,cost:0.03,factor:0.1,exchange:10,minimum:1,settle_time:'15:30',...over});
async function stack(t,schema){
 const f=await setup(t,schema);
 await f.db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('o1','other','dev-o1','{\"name\":\"外租户作者\"}'),('or1','other','dev-or1','{}')");
 await f.db.query("INSERT INTO shared_works(id,account_id,kind,name,content,visibility) VALUES('pubo','o1','character','外租户作品','{}','public')");
 await f.rule(await f.ago(8));
 const day=await f.ago(2);
 const c1=await f.copy('r1','w1','pub1'),co=await f.copy('or1','wo','pubo');
 await f.charge('r1',await f.task('r1',c1),1000*P,day);
 await f.charge('or1',await f.task('or1',co),500*P,day);
 return {...f,day};
}
test('the operator reads a day per author and work, with the rules and the latest batches, narrowed to their tenant',async t=>{
 const f=await stack(t,'creator_admin_read');
 await t.test('a day that is not settled yet is read from the ledger as it stands',async()=>{
  const page=await f.call('/creator-revenue',{who:f.root,query:'day='+f.day});
  assert.deepEqual([page.day,page.page,page.total,page.settled_at,page.day_version],[f.day,1,2,null,2]);
  assert.deepEqual(page.items.map(i=>[i.author_id,i.publication_id,i.title,i.micros,i.reversed]),[['a1','pub1','作品一',String(1000*P),'0'],['o1','pubo','外租户作品',String(500*P),'0']]);
  assert.deepEqual([page.net,page.estimated],[String(1500*P),'22'],'what would be posted if it were settled now');
  assert.deepEqual([page.can_configure,page.can_reconcile],[true,true]);
  assert.equal(page.items[0].author,'玩家a1');
  assert.deepEqual(page.items.map(i=>i.tenant_id),['tenant','other'],'the tenant of each author, for addressing a request');
  assert.deepEqual(page.tenants,[{id:'other',total:2},{id:'tenant',total:4}],'a superadmin can name the tenant whose reviewers decide a request');
  assert.ok(!JSON.stringify(page).includes('r1')&&!JSON.stringify(page).includes('or1'),'no reader appears');
 });
 await t.test('the default day is yesterday, and a tenant operator sees only the authors of their tenant',async()=>{
  assert.equal((await f.call('/creator-revenue',{who:f.root})).day,await f.ago(1));
  const own=await f.call('/creator-revenue',{who:f.admin,query:'day='+f.day});
  assert.deepEqual(own.items.map(i=>i.author_id),['a1']);
  assert.deepEqual([own.can_configure,own.can_reconcile,own.net],[false,false,String(1000*P)]);
  assert.deepEqual(own.tenants,[],'a tenant operator is bound to theirs');
  const other=await f.call('/creator-revenue',{who:f.other,query:'day='+f.day});
  assert.deepEqual(other.items.map(i=>i.author_id),['o1']);
  await assert.rejects(f.call('/creator-revenue',{who:f.admin,query:'tenant_id=other'}),{code:'permission_denied'});
  assert.deepEqual((await f.call('/creator-revenue',{who:f.root,query:'day='+f.day+'&tenant_id=other'})).items.map(i=>i.author_id),['o1'],'a superadmin may narrow to one tenant');
 });
 await t.test('search and paging',async()=>{
  assert.deepEqual((await f.call('/creator-revenue',{who:f.root,query:'day='+f.day+'&q=pubo'})).items.map(i=>i.author_id),['o1']);
  assert.deepEqual((await f.call('/creator-revenue',{who:f.root,query:'day='+f.day+'&q=没有这个'})).items,[]);
  assert.equal((await f.call('/creator-revenue',{who:f.root,query:'day='+f.day+'&page=2'})).items.length,0);
  for(const bad of ['day=2026-02-30','day=x','q='+'x'.repeat(121)]) await assert.rejects(f.call('/creator-revenue',{who:f.root,query:bad}),/./,bad);
 });
 await t.test('once settled, the day is read from its own totals, with the batch and what it paid',async()=>{
  await f.settleDay(f.day);
  const page=await f.call('/creator-revenue',{who:f.root,query:'day='+f.day});
  assert.ok(page.settled_at);
  assert.deepEqual([page.net,page.issued,page.items.length],[String(1500*P),'22',2]);
  assert.deepEqual(page.batches.map(b=>[b.day,b.version,b.unassigned,b.issued]),[[f.day,2,0,'22']]);
  const own=await f.call('/creator-revenue',{who:f.admin,query:'day='+f.day});
  assert.deepEqual([own.issued,own.batches[0].issued,own.batches[0].unassigned],['15','15',null],'a tenant operator is told only about their tenant, and not the global count');
  assert.equal(page.rules.length,2);
  assert.deepEqual(page.rules.map(r=>[r.version,r.active]),[[2,true],[1,true]]);
 });
});
test('only a superadmin publishes a rule; it takes effect tomorrow and replaces only the version that was read',async t=>{
 const f=await stack(t,'creator_admin_rule');
 const today=f.today;
 const tomorrow=(await f.db.query('SELECT ($1::date+1)::text d',[today])).rows[0].d;
 const publish=(over,key,who=f.root)=>f.call('/creator-revenue',{method:'POST',who,body:body({version:2,...over}),key});
 await assert.rejects(publish({},undefined,f.admin),{code:'permission_denied'});
 const done=await publish({},'rule-key-0001');
 assert.deepEqual([done.id,done.effective_day],['3',tomorrow]);
 assert.deepEqual(await publish({},'rule-key-0001'),done,'the same key replays the same answer');
 assert.equal((await f.db.query('SELECT count(*)::int n FROM creator_revenue_rules')).rows[0].n,3,'and writes nothing more');
 const row=(await f.db.query('SELECT enabled,rate::text,cost::text,factor::text,exchange,minimum,settle_time::text,actor_id FROM creator_revenue_rules WHERE version=3')).rows[0];
 assert.deepEqual(row,{enabled:true,rate:'20.000000',cost:'0.030000',factor:'0.100000',exchange:10,minimum:1,settle_time:'15:30:00',actor_id:'root'});
 await assert.rejects(publish({},'rule-key-0002'),{code:'revision_conflict'},'version 2 is no longer the latest');
 assert.deepEqual(await f.call('/creator-revenue',{who:f.root}).then(p=>p.rules.map(r=>[r.version,r.active])),[[3,false],[2,true],[1,true]],'the new rule is not active until its day');
 const audit=(await f.db.query("SELECT actor_id,tenant_id,resource_id FROM product_operations WHERE action LIKE 'POST %creator-revenue'")).rows;
 assert.deepEqual(audit,[{actor_id:'root',tenant_id:'*',resource_id:'3'}],'one audited write, naming the version it published');
 await t.test('the rule is checked',async()=>{
  for(const over of [{rate:101},{rate:'1.1234567'},{rate:-1},{cost:10000},{factor:101},{exchange:0},{exchange:1.5},{minimum:10000},{enabled:'yes'},{settle_time:'24:00'},{settle_time:'9:00'},{rate:50,factor:5,exchange:10},{x:1},{action:'nope'}])
   await assert.rejects(publish({version:3,...over}),/./,JSON.stringify(over));
  assert.equal((await f.db.query('SELECT count(*)::int n FROM creator_revenue_rules')).rows[0].n,3);
 });
});
test('the scheduler\'s call settles one due day, logs what fails and leaves the next call to try again',async t=>{
 const f=await setup(t,'creator_admin_worker');
 const creators=createCreatorRevenue(f.db,f.billing.schema);
 await f.rule(await f.ago(2));
 assert.equal((await creators.settleNext()).id,await f.ago(10));
 const failures=[],log=console.error;
 console.error=(...args)=>failures.push(args);
 try{
  await f.db.query('ALTER TABLE creator_revenue_batches RENAME TO creator_revenue_batches_gone');
  assert.equal(await creators.settleNext(),undefined);
 }finally{console.error=log;}
 assert.equal(failures.length,1);
 assert.equal(failures[0][0],'creator_revenue_settlement_failed');
 await f.db.query('ALTER TABLE creator_revenue_batches_gone RENAME TO creator_revenue_batches');
 assert.equal((await creators.settleNext()).id,await f.ago(9),'the next call carries on');
});

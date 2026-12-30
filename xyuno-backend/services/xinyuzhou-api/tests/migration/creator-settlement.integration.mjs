import test from 'node:test';
import assert from 'node:assert/strict';
import {creatorFixture as setup,P} from '../helpers/creator-fixture.mjs';
import {Database} from '../../src/data/database.js';
import {applyMigrations} from '../../src/data/migrations/runner.js';
import {componentMigrations} from '../../src/data/migrations/manifest.js';
// Batch 5 (H7): settling a day again and reversing part of a work's day are requests; they change no account until a work order approves them.
async function stack(t,schema){
 const f=await setup(t,schema);
 await f.db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('o1','other','dev-o1','{}'),('or1','other','dev-or1','{}')");
 await f.db.query("INSERT INTO shared_works(id,account_id,kind,name,content,visibility) VALUES('pubo','o1','character','外租户作品','{}','public')");
 await f.db.query('UPDATE case_archive_settings SET enabled=true');
 await f.rule(await f.ago(8));
 const day=await f.ago(2);
 const c1=await f.copy('r1','w1','pub1'),co=await f.copy('or1','wo','pubo');
 await f.charge('r1',await f.task('r1',c1),1000*P,day);
 await f.charge('r1',await f.task('r1',c1),1000*P,day,'11:00');
 await f.charge('or1',await f.task('or1',co),600*P,day);
 await f.settleDay(day);
 const reverse=(over={},who=f.root,key)=>f.call('/creator-revenue',{method:'POST',who,key,body:{action:'reverse',tenant_id:'tenant',day,author:'a1',publication:'pub1',previous:'0',target:String(1000*P),reason:'核对后撤销',...over}});
 const retry=(over={},who=f.root,key)=>f.call('/creator-revenue',{method:'POST',who,key,body:{action:'retry',tenant_id:'tenant',day,reason:'补账',...over}});
 const decide=(id,body,{who=f.root,attempt=id,key}={})=>f.call('/creator-adjustments/'+id+'/decision',{method:'POST',who,body:{work_order_revision:1,...body},expectedCaseAttempt:attempt,key});
 const operator={...f.admin,permissions:['product.creator.settle']};
 const state=async()=>({packs:[await f.packs('a1'),await f.packs('o1')],entries:(await f.db.query('SELECT count(*)::int n FROM creator_battery_entries')).rows[0].n,
  reversed:(await f.db.query("SELECT reversed::text r FROM creator_revenue_daily WHERE publication_id='pub1'")).rows[0].r});
 return {...f,day,reverse,retry,decide,operator,state};
}
test('who may ask, and what: a request is checked against the day as it stands and only records itself',async t=>{
 const f=await stack(t,'creator_req');
 const before=await f.state();
 assert.deepEqual(before,{packs:['30','9'],entries:2,reversed:'0'});
 await assert.rejects(f.reverse({},f.admin),{code:'permission_denied'},'a tenant operator without the permission');
 await assert.rejects(f.retry({},f.operator),{code:'permission_denied'},'settling a whole day again is the superadmin\'s');
 await assert.rejects(f.reverse({tenant_id:'other'},f.operator),{code:'permission_denied'},'an operator is bound to their tenant');
 await assert.rejects(f.reverse({tenant_id:'other'}),{code:'permission_denied'},'and the author must belong to the tenant that reviews it');
 await assert.rejects(f.reverse({tenant_id:undefined}),{code:'tenant_required'});
 await assert.rejects(f.reverse({tenant_id:'nowhere'}),{code:'tenant_required'});
 for(const [over,code] of [[{previous:'5'},'invalid_reversal'],[{target:'0'},'invalid_reversal'],[{target:String(2000*P+1)},'invalid_reversal'],[{publication:'pubo'},'not_found'],[{author:'nobody'},'not_found'],
   [{day:await f.ago(3)},'not_found'],[{day:f.today},'invalid_day'],[{day:'2026-02-30'},'invalid_day'],[{reason:''},'invalid_field'],[{reason:'x'.repeat(301)},'invalid_field'],[{target:'-1'},'invalid_reversal'],[{target:'1.5'},'invalid_reversal']])
  await assert.rejects(f.reverse(over),{code},JSON.stringify(over));
 await assert.rejects(f.reverse({x:1}),/./);
 await assert.rejects(f.retry({day:await f.ago(40)}),{code:'settlement_not_ready'});
 await assert.rejects(f.retry({author:'a1'}),/./,'a day has no author');
 assert.deepEqual(await f.state(),before);
 assert.equal((await f.db.query('SELECT count(*)::int n FROM creator_adjustments')).rows[0].n,0);
 await t.test('a request is frozen with the work as it was, tells nobody and moves nothing',async()=>{
  const made=await f.reverse({},f.operator,'reverse-key-0001'.padEnd(16,'0'));
  assert.deepEqual([made.status,made.kind,made.day],['pending','reverse',f.day]);
  assert.deepEqual(await f.reverse({},f.operator,'reverse-key-0001'.padEnd(16,'0')),made,'the same key replays the same answer');
  const row=(await f.db.query('SELECT tenant_id,account_id,kind,day::text,author_id,publication_id,evidence,status,conclusion FROM creator_adjustments')).rows;
  assert.deepEqual(row,[{tenant_id:'tenant',account_id:'operator',kind:'reverse',day:f.day,author_id:'a1',publication_id:'pub1',
   evidence:{reason:'核对后撤销',previous:'0',target:String(1000*P),title:'作品一',author_name:'玩家a1',micros:String(2000*P)},status:'pending',conclusion:null}]);
  assert.deepEqual(await f.state(),before,'no account changed');
  await assert.rejects(f.reverse({target:String(500*P)}),{code:'adjustment_pending'},'one open request for the same work and day');
  await assert.rejects(f.db.query("UPDATE creator_adjustments SET evidence='{}'"),/frozen/);
  await assert.rejects(f.db.query('DELETE FROM creator_adjustments'),/kept/);
  const audit=(await f.db.query("SELECT actor_id,tenant_id,resource_id,details FROM product_operations WHERE action='creator.reverse.request'")).rows;
  assert.deepEqual([audit.length,audit[0].actor_id,audit[0].tenant_id,audit[0].resource_id],[1,'operator','tenant',made.id]);
  assert.deepEqual([audit[0].details.author,audit[0].details.previous,audit[0].details.target],['a1','0',String(1000*P)]);
 });
 await t.test('a day settled again is one open request, too',async()=>{
  const made=await f.retry();
  assert.equal(made.kind,'retry');
  await assert.rejects(f.retry(),{code:'adjustment_pending'});
  assert.deepEqual(await f.state(),before);
 });
});
test('approving carries the request out in the order\'s own step; rejecting, repeating and a stale request are all safe',async t=>{
 const f=await stack(t,'creator_decide');
 const before=await f.state();
 const made=await f.reverse();
 await t.test('a decision is only taken from a work order, for that request',async()=>{
  await assert.rejects(f.call('/creator-adjustments/'+made.id+'/decision',{method:'POST',body:{conclusion:'approved',reason:'',work_order_revision:1}}),{code:'workflow_decision_required'});
  await assert.rejects(f.decide(made.id,{conclusion:'approved',reason:''},{attempt:'other'}),{code:'case_superseded'});
  await assert.rejects(f.decide(made.id,{conclusion:'rejected',reason:''}),{code:'invalid_field'},'a rejection needs its reason');
  await assert.rejects(f.decide(made.id,{conclusion:'maybe',reason:'x'}),/./);
  await assert.rejects(f.decide(made.id,{conclusion:'approved',reason:'',work_order_revision:0}),{code:'revision_required'});
  await assert.rejects(f.decide('nope',{conclusion:'approved',reason:''},{attempt:'nope'}),{code:'not_found'});
  await assert.rejects(f.decide(made.id,{conclusion:'approved',reason:''},{who:f.other}),{code:'not_found'},'another tenant\'s operator does not see it');
  assert.deepEqual(await f.state(),before);
 });
 await t.test('approving settles the day with the reversal and posts the negative difference',async()=>{
  const done=await f.decide(made.id,{conclusion:'approved',reason:'金额核对无误'},{key:'decision-key-0001'});
  assert.deepEqual([done.status,done.result],['approved',{postings:1,unassigned:0}]);
  assert.deepEqual(await f.state(),{packs:['15','9'],entries:3,reversed:String(1000*P)},'a1: 2,000 points less 1,000 reversed = 15 packs');
  assert.deepEqual((await f.entries('a1',f.day)).at(-1),{kind:'reverse',delta:'-15',publication_id:'pub1',reason:'核对后撤销',rd:String(1000*P)});
  assert.deepEqual((await f.db.query("SELECT status,conclusion,reviewed_by,reason,result FROM creator_adjustments WHERE id=$1",[made.id])).rows[0],
   {status:'approved',conclusion:'approved',reviewed_by:'root',reason:'金额核对无误',result:{postings:1,unassigned:0}});
  assert.equal((await f.db.query("SELECT actor_id FROM creator_battery_entries ORDER BY id DESC LIMIT 1")).rows[0].actor_id,'root','the approver is on the entry');
  assert.equal((await f.db.query("SELECT count(*)::int n FROM product_operations WHERE action='creator.reverse.apply'")).rows[0].n,1);
 });
 await t.test('the same decision again returns what was decided; another is refused; nothing is posted twice',async()=>{
  const again=await f.decide(made.id,{conclusion:'approved',reason:'金额核对无误'});
  assert.deepEqual([again.status,again.replay],['approved',true]);
  await assert.rejects(f.decide(made.id,{conclusion:'rejected',reason:'反悔'}),{code:'idempotency_conflict'});
  await assert.rejects(f.decide(made.id,{conclusion:'approved',reason:'金额核对无误'},{who:{...f.root,id:'someone-else'}}),{code:'idempotency_conflict'});
  assert.equal((await f.state()).entries,3);
 });
 await t.test('a request made on a work that has moved since fails whole and stays open',async()=>{
  const stale=await f.reverse({previous:String(1000*P),target:String(300*P),reason:'部分恢复'});
  // Someone settles another reversal of the same work first (by the same route), so the frozen `previous` is stale.
  await f.settleDay(f.day,'x',{author:'a1',publication:'pub1',previous:String(1000*P),target:String(700*P),reason:'另一处理'});
  const mid=await f.state();
  await assert.rejects(f.decide(stale.id,{conclusion:'approved',reason:'ok'}),{code:'invalid_reversal'});
  assert.deepEqual(await f.state(),mid,'the failed step wrote nothing');
  assert.equal((await f.db.query('SELECT status FROM creator_adjustments WHERE id=$1',[stale.id])).rows[0].status,'pending');
  const dropped=await f.decide(stale.id,{conclusion:'rejected',reason:'已变化，驳回重提'});
  assert.deepEqual([dropped.status,dropped.result],['rejected',null]);
  assert.deepEqual(await f.state(),mid);
  const again=await f.reverse({previous:String(700*P),target:String(300*P),reason:'重提'});
  assert.equal(again.status,'pending','a rejected request frees the slot for a new one');
 });
 await t.test('settling a day again is carried out the same way, and finds nothing new when nothing is late',async()=>{
  const one=await f.retry({reason:'再核一遍'});
  const done=await f.decide(one.id,{conclusion:'approved',reason:'同意'});
  assert.deepEqual(done.result,{postings:0,unassigned:0});
  await f.charge('r1',await f.task('r1',await f.copy('r1','w9','pub1')),500*P,f.day,'22:00');
  const late=await f.retry({reason:'迟到流水'});
  assert.deepEqual((await f.decide(late.id,{conclusion:'approved',reason:'补入'})).result,{postings:1,unassigned:0});
  assert.equal((await f.entries('a1',f.day)).at(-1).kind,'supplement');
 });
});
test('a rejected request writes nothing and says why; the request keeps its decision',async t=>{
 const f=await stack(t,'creator_reject');
 const before=await f.state();
 const made=await f.retry();
 const done=await f.decide(made.id,{conclusion:'rejected',reason:'不需要'});
 assert.deepEqual([done.status,done.result],['rejected',null]);
 assert.deepEqual(await f.state(),before);
 assert.deepEqual((await f.db.query('SELECT status,conclusion,reason,reviewed_by,decided_at IS NOT NULL decided FROM creator_adjustments')).rows[0],{status:'rejected',conclusion:'rejected',reason:'不需要',reviewed_by:'root',decided:true});
 await assert.rejects(f.db.query("UPDATE creator_adjustments SET status='approved',conclusion='approved'"),/frozen/,'a decided request cannot be changed');
 await t.test('the page lists the requests of its scope',async()=>{
  await f.reverse({},f.operator);
  const own=await f.call('/creator-revenue',{who:f.admin,query:'day='+f.day});
  assert.deepEqual(own.adjustments.map(a=>[a.kind,a.status]),[['reverse','pending'],['retry','rejected']]);
  assert.deepEqual((await f.call('/creator-revenue',{who:f.other})).adjustments,[]);
  assert.equal(own.adjustments[0].evidence.title,'作品一');
  assert.ok(!JSON.stringify(own.adjustments).includes('r1'),'no reader appears');
 });
});
test('product v29 upgrades a populated v28 schema; the older case domains are captured as before and a correction names its own tenant',async t=>{
 const f=await setup(t,'creator_adj_up');
 const product=componentMigrations('product',f.db.schema);
 const other=new Database(f.db.pool.options,'creator_adj_old');
 t.after(()=>other.close());
 await other.migrate();
 await other.transaction(c=>applyMigrations(c,other.schema,product.slice(0,28)));
 await other.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('a','t','u','{}')");
 await assert.rejects(other.query('SELECT 1 FROM creator_adjustments'),/creator_adjustments/);
 const rules=(await other.query('SELECT version,effective_day::text FROM creator_revenue_rules')).rows;
 await other.transaction(c=>applyMigrations(c,other.schema,product));
 assert.deepEqual((await other.query('SELECT version,effective_day::text FROM creator_revenue_rules')).rows,rules);
 await other.query('UPDATE case_archive_settings SET enabled=true');
 await other.query("INSERT INTO product_creators(id,account_id,statement,status) VALUES('c1','a','我','pending')");
 assert.equal((await other.query("SELECT count(*)::int n FROM case_archive_submissions WHERE domain='creator' AND tenant_id='t'")).rows[0].n,1);
 await other.query("INSERT INTO creator_adjustments(id,tenant_id,account_id,kind,day,evidence,status) VALUES('x1','t','operator-1','retry','2026-01-01','{\"reason\":\"r\"}','pending')");
 assert.equal((await other.query("SELECT count(*)::int n FROM case_archive_submissions WHERE domain='creator_settlement' AND tenant_id='t' AND account_id='operator-1'")).rows[0].n,1,'the request reads its tenant from itself, not from an account');
 await other.query("INSERT INTO notice_batches(id,tenant_id,account_id,title,text,reward,evidence,status) VALUES('n1','t','operator-1','x','y','general','{\"expected\":1}','pending')");
 assert.equal((await other.query("SELECT count(*)::int n FROM case_archive_submissions WHERE domain='notice_grant' AND tenant_id='t'")).rows[0].n,1,'the notice case is captured as before');
 await assert.rejects(other.query("INSERT INTO creator_adjustments(id,tenant_id,account_id,kind,day,author_id,evidence,status) VALUES('x2','t','o','retry','2026-01-01','a','{}','pending')"),/check/i,'a day has no author');
 await assert.rejects(other.query("INSERT INTO creator_adjustments(id,tenant_id,account_id,kind,day,evidence,status) VALUES('x3','t','o','retry','2026-01-01','{}','pending')"),/creator_adjustment_open/,'one open request for a day');
 await other.transaction(c=>applyMigrations(c,other.schema,product));
});

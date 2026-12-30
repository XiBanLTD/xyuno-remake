import test from 'node:test';
import assert from 'node:assert/strict';
import {adminFixture} from '../helpers/admin-operations-fixture.mjs';
import {Database} from '../../src/data/database.js';
import {applyMigrations} from '../../src/data/migrations/runner.js';
import {componentMigrations} from '../../src/data/migrations/manifest.js';
// Batch 4 (G3): a notice without a reward goes out at once; one with a reward is only recorded until a work order approves it;
// a claim pays once, from the ledger, in the claimant's own transaction.
const P=1_000_000;
async function setup(t,schema){
 const f=await adminFixture(t,{schema});
 for(const [id,tenant,status] of [['a1','tenant','active'],['a2','tenant','active'],['a3','tenant','active'],['gone','tenant','deactivated'],['b1','other','active']])
  await f.db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display,product_status) VALUES($1,$2,$3,$4,$5)",[id,tenant,'dev-'+id,JSON.stringify({name:'玩家'+id}),status]);
 await f.db.query('UPDATE case_archive_settings SET enabled=true');
 await f.call('/benefits',{method:'POST',who:f.root,body:{expected_revision:0,daily_plan:true,opening:0,daily:20,free_rounds:20,tiers:[{id:'vip',name:'尊享',opening:0,daily:50,unlimited:true}]}});
 const account=id=>({id,tenant_id:id==='b1'?'other':'tenant',upstream_user_id:'dev-'+id,display:{name:id},grants:['chat:text','history:read'],credential:'x'});
 let n=0;
 const play=(id,method,path,body={})=>f.product.handle({account:account(id),method,path:'/api/v1'+path.split('?')[0],url:new URL('http://local/api/v1'+path),body,requestId:method==='GET'?undefined:'notice-req-'+(++n)});
 const send=(body,who=f.root,key)=>f.call('/notices',{method:'POST',who,body:{tenant_id:'tenant',title:'活动',text:'正文',all:true,ids:[],expected:3,reward:'none',...body},key});
 const decide=(batch,body,{who=f.root,attempt=batch,key}={})=>f.call('/notice-batches/'+batch+'/decision',{method:'POST',who,body,expectedCaseAttempt:attempt,key});
 const sender={...f.admin,permissions:['product.notice.send']};
 const events=async(who,kind='system_notice')=>(await f.db.query('SELECT seq,resource_id,payload FROM product_events WHERE account_id=$1 AND kind=$2 ORDER BY seq',[who,kind])).rows;
 const wallet=async id=>Number((await f.billing.wallet({tenant_id:id==='b1'?'other':'tenant',upstream_user_id:'dev-'+id})).balance);
 return {...f,play,send,decide,sender,events,wallet};
}
test('who may send, and to whom: one tenant, active accounts only, the confirmed head count',async t=>{
 const f=await setup(t,'notices_send');
 await assert.rejects(f.send({},f.admin),{code:'permission_denied'});
 await assert.rejects(f.call('/notices',{who:f.admin}),{code:'permission_denied'});
 await assert.rejects(f.send({tenant_id:undefined}),{code:'tenant_required'});
 await assert.rejects(f.send({tenant_id:'other'},f.sender),{code:'permission_denied'},'a tenant operator is bound to their tenant');
 await t.test('the send page lists tenants for a superadmin, the head count, tiers, and the caps',async()=>{
  const page=await f.call('/notices',{who:f.root,query:'tenant_id=tenant'});
  assert.deepEqual([page.tenant_id,page.total,page.tiers,page.timed_limit,page.history],['tenant',3,[{id:'vip',name:'尊享'}],9999,[]]);
  assert.deepEqual(page.tenants,[{id:'other',total:1},{id:'tenant',total:3}]);
  const own=await f.call('/notices',{who:f.sender});
  assert.deepEqual([own.tenant_id,own.total,own.tenants],['tenant',3,[]]);
  assert.deepEqual((await f.call('/notices',{who:f.sender,query:'q=a2'})).items,[{id:'a2',name:'玩家a2'}]);
  assert.deepEqual((await f.call('/notices',{who:f.sender,query:'q=gone'})).items,[],'a deactivated account is not offered');
  assert.deepEqual((await f.call('/notices',{who:f.sender,query:'q=b1'})).items,[],'nor an account of another tenant');
 });
 await t.test('a notice without a reward reaches every active account of the tenant, once, and is not a case',async()=>{
  await assert.rejects(f.send({expected:2}),{code:'audience_changed'});
  assert.equal(await f.count("SELECT count(*) n FROM product_events WHERE kind='system_notice'"),0,'a refused send writes nothing');
  assert.equal(await f.count('SELECT count(*) n FROM notice_batches'),0);
  const sent=await f.send({},f.sender,'send-key-0001');
  assert.deepEqual([sent.status,sent.total],['sent',3]);
  assert.deepEqual((await f.send({},f.sender,'send-key-0001')),sent,'the same key replays the same answer');
  assert.equal(await f.count("SELECT count(*) n FROM product_events WHERE kind='system_notice'"),3,'and writes nothing more');
  assert.deepEqual([(await f.events('a1')).length,(await f.events('gone')).length,(await f.events('b1')).length],[1,0,0]);
  assert.deepEqual((await f.events('a1'))[0].payload,{title:'活动',text:'正文',reward:'none',label:''});
  assert.equal(await f.count('SELECT count(*) n FROM case_archive_submissions'),0,'no case, no work order');
  const row=(await f.db.query('SELECT status,sent_count,reward FROM notice_batches')).rows[0];
  assert.deepEqual([row.status,row.sent_count,row.reward],['sent',3,'none']);
 });
 await t.test('named accounts: all must be active accounts of the tenant, and the count must be the confirmed one',async()=>{
  await assert.rejects(f.send({all:false,ids:['a1','gone'],expected:2}),{code:'audience_changed'});
  await assert.rejects(f.send({all:false,ids:['a1','b1'],expected:2}),{code:'audience_changed'});
  await assert.rejects(f.send({all:false,ids:['a1','a1'],expected:1}),{code:'invalid_audience'});
  await assert.rejects(f.send({all:false,ids:[],expected:1}),{code:'invalid_audience'});
  await assert.rejects(f.send({all:true,ids:['a1'],expected:3}),{code:'invalid_audience'});
  const sent=await f.send({all:false,ids:['a1','a2'],expected:2,title:'点名'});
  assert.equal(sent.total,2);
  assert.deepEqual([(await f.events('a1')).length,(await f.events('a2')).length,(await f.events('a3')).length],[2,2,1]);
  const history=(await f.call('/notices',{who:f.root,query:'tenant_id=tenant'})).history;
  assert.deepEqual(history.map(h=>[h.title,h.status,h.total,h.claimed]),[['点名','sent',2,0],['活动','sent',3,0]]);
 });
 await t.test('the text, reward and deadline are checked',async()=>{
  for(const body of [{title:''},{title:'x'.repeat(81)},{text:' '},{reward:'gold'},{reward:'general',points:0},{reward:'general',points:1000001},{reward:'timed_general',points:10000},
    {reward:'membership',sku:'nope',days:3},{reward:'membership',sku:'vip',days:0},{reward:'general',points:5,deadline:'2020-01-01T00:00:00Z'},{reward:'none',deadline:new Date(Date.now()+864e5).toISOString()},{x:1}])
   await assert.rejects(f.send(body),/./,JSON.stringify(body));
 });
});
test('a reward notice is recorded and sent to the case archive, and nobody hears of it until it is approved',async t=>{
 const f=await setup(t,'notices_reward');
 const deadline=new Date(Date.now()+864e5).toISOString();
 const batch=await f.send({reward:'general',points:5,deadline,title:'奖励'});
 assert.deepEqual([batch.status,batch.total],['pending',3]);
 assert.equal(await f.count("SELECT count(*) n FROM product_events WHERE kind='system_notice'"),0,'no recipient event before approval');
 const submission=(await f.db.query("SELECT domain,case_id,tenant_id,account_id,evidence FROM case_archive_submissions")).rows;
 assert.equal(submission.length,1);
 assert.deepEqual([submission[0].domain,submission[0].case_id,submission[0].tenant_id,submission[0].account_id],['notice_grant',batch.id,'tenant','root']);
 assert.deepEqual([submission[0].evidence.title,submission[0].evidence.reward,submission[0].evidence.evidence.points,submission[0].evidence.evidence.expected],['奖励','general',5,3]);
 await assert.rejects(f.play('a1','POST','/commerce/notices/claim',{id:batch.id}),{code:'notice_unavailable'},'there is nothing to claim yet');
 await t.test('the decision is a work order’s command: it needs the case attempt, a revision, and a reason to reject',async()=>{
  await assert.rejects(f.call('/notice-batches/'+batch.id+'/decision',{method:'POST',who:f.root,body:{conclusion:'approved',work_order_revision:2}}),{code:'workflow_decision_required'});
  await assert.rejects(f.decide(batch.id,{conclusion:'approved',work_order_revision:2},{attempt:'other'}),{code:'case_superseded'});
  await assert.rejects(f.decide(batch.id,{conclusion:'rejected',reason:'',work_order_revision:2}),{code:'invalid_field'});
  await assert.rejects(f.decide(batch.id,{conclusion:'approved',work_order_revision:0}),{code:'revision_required'});
  await assert.rejects(f.decide(batch.id,{conclusion:'approved',work_order_revision:2,extra:1}),{code:'unknown_field'});
  await assert.rejects(f.decide('nope',{conclusion:'approved',work_order_revision:2},{attempt:'nope'}),{code:'not_found'});
  await assert.rejects(f.decide(batch.id,{conclusion:'approved',work_order_revision:2},{who:{...f.admin,tenant_id:'other'}}),{code:'not_found'},'an operator of another tenant cannot see the batch');
 });
 await t.test('if the audience changed since the application, the approval is refused and the batch stays pending',async()=>{
  await f.db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('late','tenant','dev-late','{}')");
  await assert.rejects(f.decide(batch.id,{conclusion:'approved',work_order_revision:2}),{code:'audience_changed'});
  assert.equal((await f.db.query('SELECT status FROM notice_batches WHERE id=$1',[batch.id])).rows[0].status,'pending');
  assert.equal(await f.count("SELECT count(*) n FROM product_events WHERE kind='system_notice'"),0);
  await f.db.query("UPDATE accounts SET product_status='deactivated' WHERE id='late'");
 });
 await t.test('approval writes the notices once; a repeat answers what was decided; a different conclusion is refused',async()=>{
  const body={conclusion:'approved',reason:'同意',work_order_revision:2};
  const done=await f.decide(batch.id,body,{key:'decide-key-0001'});
  assert.deepEqual([done.status,done.sent_count],['approved',3]);
  assert.deepEqual((await f.decide(batch.id,body,{key:'decide-key-0001'})),done);
  assert.equal((await f.decide(batch.id,body,{key:'decide-key-0002'})).replay,true,'a new key with the same decision is a replay of it');
  await assert.rejects(f.decide(batch.id,{...body,conclusion:'rejected',reason:'改主意'},{key:'decide-key-0003'}),{code:'idempotency_conflict'});
  assert.equal(await f.count("SELECT count(*) n FROM product_events WHERE kind='system_notice'"),3);
  const row=(await f.db.query('SELECT status,conclusion,reason,reviewed_by,sent_count FROM notice_batches WHERE id=$1',[batch.id])).rows[0];
  assert.deepEqual([row.status,row.conclusion,row.reason,row.reviewed_by,row.sent_count],['approved','approved','同意','root',3]);
  const payload=(await f.events('a1'))[0].payload;
  assert.deepEqual([payload.reward,payload.points,payload.label,payload.deadline],['general',5,'永久通用电量 × 5',deadline]);
 });
 await t.test('a decided batch cannot be changed or removed',async()=>{
  await assert.rejects(f.db.query("UPDATE notice_batches SET title='改' WHERE id=$1",[batch.id]),/frozen/);
  await assert.rejects(f.db.query("UPDATE notice_batches SET status='rejected',conclusion='rejected' WHERE id=$1",[batch.id]),/frozen/);
  await assert.rejects(f.db.query('DELETE FROM notice_batches WHERE id=$1',[batch.id]),/kept/);
 });
 await t.test('a rejected batch sends nothing',async()=>{
  const second=await f.send({reward:'timed_general',points:3,title:'驳回我'});
  const done=await f.decide(second.id,{conclusion:'rejected',reason:'不合适',work_order_revision:2});
  assert.deepEqual([done.status,done.sent_count],['rejected',0]);
  assert.equal(await f.count("SELECT count(*) n FROM product_events WHERE kind='system_notice' AND resource_id=$1",[second.id]),0);
  await assert.rejects(f.play('a1','POST','/commerce/notices/claim',{id:second.id}),{code:'notice_unavailable'});
 });
});
test('a claim pays once, in the claimant’s transaction, and only the recipient may make it',async t=>{
 const f=await setup(t,'notices_claim');
 const make=async(body,title)=>{const batch=await f.send({title,...body});await f.decide(batch.id,{conclusion:'approved',work_order_revision:2});return batch;};
 const general=await make({reward:'general',points:5,deadline:new Date(Date.now()+864e5).toISOString()},'永久');
 await t.test('twelve simultaneous claims leave one ledger entry and one claim row',async()=>{
  const results=await Promise.allSettled(Array.from({length:12},()=>f.play('a1','POST','/commerce/notices/claim',{id:general.id})));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,12,'every call is answered: the first claims, the rest are told it is claimed');
  assert.equal(results.filter(r=>r.value?.replay!==true).length,1);
  assert.equal(await f.wallet('a1'),5*P);
  assert.equal(await f.count("SELECT count(*) n FROM notice_claims"),1);
  assert.equal(await f.count("SELECT count(*) n FROM notices_claim_billing.entries WHERE user_id='dev-a1' AND operation_id LIKE '%notice:%'"),1,'one ledger entry for the notice');
 });
 await t.test('a claim is told apart by its notice: the claimed time shows in the event list, and the others are untouched',async()=>{
  const page=await f.play('a1','GET','/social/events?category=system');
  assert.ok(page.items.find(i=>i.resource_id===general.id).payload.claimed_at);
  const other=await f.play('a2','GET','/social/events?category=system');
  assert.equal(other.items.find(i=>i.resource_id===general.id).payload.claimed_at,undefined);
  assert.equal(await f.wallet('a2'),0);
 });
 await t.test('someone who was not sent the notice, or not in this tenant, or not active, cannot claim it',async()=>{
  await assert.rejects(f.play('b1','POST','/commerce/notices/claim',{id:general.id}),{code:'notice_unavailable'});
  await f.db.query("UPDATE accounts SET product_status='suspended' WHERE id='a3'");
  await assert.rejects(f.play('a3','POST','/commerce/notices/claim',{id:general.id}),{code:'account_unavailable'});
  await assert.rejects(f.play('a2','POST','/commerce/notices/claim',{id:'nope'}),{code:'notice_unavailable'});
  await assert.rejects(f.play('a2','POST','/commerce/notices/claim',{id:general.id,x:1}),{code:'unknown_field'});
  await f.db.query("UPDATE accounts SET product_status='active' WHERE id='a3'");
 });
 await t.test('a notice that is no longer open cannot be claimed',async()=>{
  await f.db.query("UPDATE product_events SET payload=jsonb_set(payload,'{deadline}',to_jsonb(($1::timestamptz)::text)) WHERE resource_id=$2 AND account_id='a2'",[new Date(Date.now()-1000).toISOString(),general.id]);
  await assert.rejects(f.play('a2','POST','/commerce/notices/claim',{id:general.id}),{code:'notice_expired'});
  assert.equal(await f.wallet('a2'),0);
 });
 const timed=await make({reward:'timed_general',points:4},'限时');
 await t.test('timed credit is granted whole, and refused rather than trimmed when it passes the holding limit',async()=>{
  const claimed=await f.play('a1','POST','/commerce/notices/claim',{id:timed.id});
  assert.ok(claimed.claimed_at);
  assert.equal(Number((await f.db.query("SELECT coalesce(sum(remaining),0) n FROM notices_claim_billing.timed_grants WHERE user_id='dev-a1'")).rows[0].n),4*P);
  await f.call('/benefits',{method:'POST',who:f.root,body:{expected_revision:1,daily_plan:true,opening:0,daily:20,free_rounds:20,tiers:[],rewards:{sources:{registration:{bucket:'general'},checkin:{bucket:'timed_general'}},limits:{timed:{limit:9999,overflow:'partial'},timed_general:{limit:6,overflow:'partial'}}}}});
  const another=await make({reward:'timed_general',points:4},'再来');
  await assert.rejects(f.play('a1','POST','/commerce/notices/claim',{id:another.id}),{code:'timed_balance_limit'});
  assert.equal(await f.count("SELECT count(*) n FROM notice_claims WHERE account_id='a1'"),2,'the refused claim left no claim row');
  assert.ok((await f.play('a2','POST','/commerce/notices/claim',{id:another.id})).claimed_at,'someone with room can claim');
 });
 await f.call('/benefits',{method:'POST',who:f.root,body:{expected_revision:2,daily_plan:true,opening:0,daily:20,free_rounds:20,tiers:[{id:'vip',name:'尊享',opening:0,daily:50,unlimited:true}]}});
 const member=await make({reward:'membership',sku:'vip',days:30},'会员');
 await t.test('a membership gift extends the tier once',async()=>{
  await f.play('a2','POST','/commerce/notices/claim',{id:member.id});
  await f.play('a2','POST','/commerce/notices/claim',{id:member.id});
  const rows=(await f.db.query("SELECT product_id,order_id,config,expires_at-starts_at AS term FROM product_entitlements WHERE account_id='a2'")).rows;
  assert.equal(rows.length,1);
  assert.deepEqual([rows[0].product_id,rows[0].order_id,rows[0].config.source,rows[0].term.days],['vip','notice:'+(await f.events('a2')).find(e=>e.resource_id===member.id).seq,'notice',30]);
 });
 await t.test('a deactivated account takes its claim records away with its events',async()=>{
  assert.equal(await f.count("SELECT count(*) n FROM notice_claims WHERE account_id='a1'"),2);
  await f.play('a1','POST','/account/deactivation',{confirmation:'DELETE'});
  assert.equal(await f.count("SELECT count(*) n FROM notice_claims WHERE account_id='a1'"),0);
 });
});
test('product v26 upgrades a populated v25 schema; the case archive keeps capturing the older domains',async t=>{
 const f=await setup(t,'notices_up');
 const versions=componentMigrations('product',f.db.schema);
 const other=new Database(f.db.pool.options,'notices_old');
 t.after(()=>other.close());
 await other.migrate();
 await other.transaction(c=>applyMigrations(c,other.schema,versions.slice(0,25)));
 await other.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('a','t','u','{}')");
 await other.query("INSERT INTO product_events(account_id,kind,resource_id,payload) VALUES('a','like','r','{}')");
 await assert.rejects(other.query('SELECT 1 FROM notice_batches'),/notice_batches/);
 const before=(await other.query('SELECT seq,account_id,kind,payload FROM product_events')).rows;
 await other.transaction(c=>applyMigrations(c,other.schema,versions));
 assert.deepEqual((await other.query('SELECT seq,account_id,kind,payload FROM product_events')).rows,before);
 await other.query('UPDATE case_archive_settings SET enabled=true');
 await other.query("INSERT INTO product_creators(id,account_id,statement,status) VALUES('c1','a','我','pending')");
 assert.equal((await other.query("SELECT count(*)::int n FROM case_archive_submissions WHERE domain='creator' AND tenant_id='t'")).rows[0].n,1,'an older domain is captured as before, tenant read from the account');
 await other.query("INSERT INTO notice_batches(id,tenant_id,account_id,title,text,reward,evidence,status) VALUES('n1','t','operator-1','x','y','general','{\"expected\":1}','pending')");
 assert.equal((await other.query("SELECT count(*)::int n FROM case_archive_submissions WHERE domain='notice_grant' AND tenant_id='t' AND account_id='operator-1'")).rows[0].n,1,'the notice case reads its tenant from the batch');
 await other.query("INSERT INTO notice_batches(id,tenant_id,account_id,title,text,reward,evidence,status,sent_count) VALUES('n2','t','operator-1','x','y','none','{\"expected\":1}','sent',1)");
 assert.equal((await other.query("SELECT count(*)::int n FROM case_archive_submissions WHERE domain='notice_grant'")).rows[0].n,1,'a notice without a reward is not a case');
 await other.query("INSERT INTO product_events(account_id,kind,resource_id,payload) VALUES('a','system_notice','n1','{}')");
 await assert.rejects(other.query("INSERT INTO product_events(account_id,kind,resource_id,payload) VALUES('a','system_notice','n1','{}')"),/notice_recipient/,'one notice per account and batch');
 await other.transaction(c=>applyMigrations(c,other.schema,versions));
});

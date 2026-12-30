import test from 'node:test';
import assert from 'node:assert/strict';
import {adminFixture} from '../helpers/admin-operations-fixture.mjs';
import {billingCalls} from '../helpers/wallet-db.mjs';
import {Database} from '../../src/data/database.js';
import {applyMigrations} from '../../src/data/migrations/runner.js';
import {componentMigrations} from '../../src/data/migrations/manifest.js';
import {CreatorRevenue} from '../../src/business/creators/revenue.js';
import {PgCreatorRevenueUnit} from '../../src/data/repositories/creator-revenue.js';
// Batch 5 (F1): readers' permanent general credit spent on someone else's published work is shared with the author once a day.
// Days are Beijing calendar days; the ledger is only read; a day is recomputed and only the difference is posted.
const P=1_000_000;
const RULE=[true,15,0.02374,0.1,10,1];
async function setup(t,schema){
 const f=await adminFixture(t,{schema});
 const revenue=new CreatorRevenue(new PgCreatorRevenueUnit(f.db,f.billing.schema));
 const ledger=billingCalls(f.db,f.billing.schema);
 for(const [id,tenant] of [['a1','tenant'],['a2','tenant'],['r1','tenant'],['r2','tenant']])
  await f.db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES($1,$2,$3,$4)",[id,tenant,'dev-'+id,JSON.stringify({name:'玩家'+id})]);
 const publish=async(id,author,name)=>f.db.query("INSERT INTO shared_works(id,account_id,kind,name,content,visibility) VALUES($1,$2,'character',$3,'{}','public')",[id,author,name]);
 await publish('pub1','a1','作品一');await publish('pub2','a2','作品二');await publish('pub3','a1','作品三');
 // A reader's copy of a published work, and a conversation on it.
 const copy=async(reader,work,source)=>{
  await f.db.query("INSERT INTO personal_works(id,account_id,kind,name,content,source_publication_id) VALUES($1,$2,'character','副本','{}',$3)",[work,reader,source]);
  await f.db.query("INSERT INTO conversations(id,account_id,work_id,title,kind,work_snapshot) VALUES($1,$2,$3,'会话','character','{}')",['c-'+work,reader,work]);
  return 'c-'+work;
 };
 let n=0;
 // A turn's task. The trigger freezes where it came from.
 const task=async(reader,conversation,{kind='turn',status='completed'}={})=>{
  const request='req-'+(++n);
  await f.db.query("INSERT INTO generation_jobs(id,account_id,conversation_id,request_id,kind,fingerprint,input,status) VALUES($1,$2,$3,$4,$5,'f','{}',$6)",['job-'+request,reader,conversation,request,kind,status]);
  return request;
 };
 // A charged turn in the ledger, settled at a given Beijing day and time.
 const charge=async(reader,request,micros,day,time='10:00',{state='charged',reason='chat_turn',column='amount'}={})=>{
  const user='dev-'+reader,action='turn:'+reader+':'+request;
  await f.db.query(`INSERT INTO ${f.billing.schema}.wallets(tenant_id,user_id) VALUES('tenant',$1) ON CONFLICT DO NOTHING`,[user]);
  await f.db.query(`INSERT INTO ${f.billing.schema}.chat_turns(action_id,account_id,tenant_id,user_id,intent,operation,model,price,general_share,state,request_id,deadline,decided_at)
   VALUES($1,$2,'tenant',$3,'i','turn','m',$4,$4,$5,$6,now()+interval '1 hour',now())`,[action,reader,user,micros,state,request]);
  await f.db.query(`INSERT INTO ${f.billing.schema}.entries(tenant_id,user_id,operation_id,kind,amount,timed_general_amount,reason,metadata,created_at)
   VALUES('tenant',$1,'chat:end:'||$2::text,'settle',$3,$4,$5,jsonb_build_object('action_id',$2::text),(($6::date+$7::time)::timestamp AT TIME ZONE 'Asia/Shanghai'))`,
   [user,action,column==='amount'?-micros:0,column==='timed'?-micros:0,reason,day,time]);
 };
 const today=(await f.db.query("SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date::text d")).rows[0].d;
 const ago=async days=>(await f.db.query('SELECT ($1::date-$2::integer)::text d',[today,days])).rows[0].d;
 // The seed rule is off and starts today; the tests move it back and add rules that settle at once.
 const seed=(await f.db.query('SELECT version,enabled,rate::text,factor::text,settle_time::text,effective_day::text,actor_id FROM creator_revenue_rules')).rows[0];
 await f.db.query('ALTER TABLE creator_revenue_rules DISABLE TRIGGER creator_revenue_rules_append_only');
 await f.db.query("UPDATE creator_revenue_rules SET effective_day=$1::date-10,created_at=now()-interval '10 days'",[today]);
 await f.db.query('ALTER TABLE creator_revenue_rules ENABLE TRIGGER creator_revenue_rules_append_only');
 const rule=async(effective,{enabled=true,rate=15,factor=0.1,time='00:00'}={})=>(await f.db.query(
  "INSERT INTO creator_revenue_rules(effective_day,enabled,rate,cost,factor,exchange,minimum,settle_time,actor_id) VALUES($1,$2,$3,0.02374,$4,10,1,$5,'test') RETURNING version",[effective,enabled,rate,factor,time])).rows[0].version;
 const settleDay=(day,actor='op',change=null)=>unit.transaction(scope=>revenue.settle(scope,day,actor,change));
 const unit=new PgCreatorRevenueUnit(f.db,f.billing.schema);
 const packs=async author=>(await f.db.query('SELECT packs::text p FROM creator_battery_wallets WHERE author_id=$1',[author])).rows[0]?.p;
 const entries=async(author,day)=>(await f.db.query('SELECT kind,delta::text,publication_id,reason,reversal_delta::text rd FROM creator_battery_entries WHERE author_id=$1 AND day=$2::date ORDER BY id',[author,day])).rows;
 const sources=async()=>(await f.db.query('SELECT account_id,request_id,kind,conversation_id,publication_id,author_id,completed_at FROM creator_turn_sources ORDER BY request_id')).rows;
 return {...f,seed,revenue,unit,ledger,copy,task,charge,today,ago,rule,settleDay,packs,entries,sources,publish};
}
test('the first rule is off, and rules and posted entries are append-only',async t=>{
 const f=await setup(t,'creator_seed');
 const seed=f.seed;
 assert.deepEqual([seed.version,seed.enabled,seed.rate,seed.factor,seed.settle_time,seed.actor_id],[1,false,'15.000000','0.100000','14:00:00','system'],'an upgrade pays nobody until an operator publishes a rule');
 assert.equal(seed.effective_day,f.today,'it starts today, Beijing time');
 await assert.rejects(f.db.query('UPDATE creator_revenue_rules SET enabled=true'),/append-only/);
 await assert.rejects(f.db.query('DELETE FROM creator_revenue_rules'),/append-only/);
 await assert.rejects(f.db.query("INSERT INTO creator_revenue_rules(effective_day,enabled,rate,cost,factor,exchange,minimum,settle_time,actor_id) VALUES(now(),true,50,0,5,10,1,'14:00','x')"),/check/i,'a return rate of 100% or more is refused');
 await f.rule(await f.ago(3));
 await f.charge('r1',await f.task('r1',await f.copy('r1','w1','pub1')),100*P,await f.ago(2));
 await f.settleDay(await f.ago(2));
 await assert.rejects(f.db.query('UPDATE creator_battery_entries SET delta=0'),/append-only/);
 await assert.rejects(f.db.query('DELETE FROM creator_battery_entries'),/append-only/);
});
test('a turn\'s author is frozen when its task is created: only another reader\'s copy of a published work counts',async t=>{
 const f=await setup(t,'creator_sources');
 const c1=await f.copy('r1','w1','pub1'),c2=await f.copy('r2','w2','pub2'),own=await f.copy('a1','w3','pub1');
 await f.db.query("INSERT INTO personal_works(id,account_id,kind,name,content) VALUES('plain','r1','character','自制','{}')");
 await f.db.query("INSERT INTO conversations(id,account_id,work_id,title,kind,work_snapshot) VALUES('c-plain','r1','plain','会话','character','{}')");
 await f.db.query("INSERT INTO personal_works(id,account_id,kind,name,content,source_publication_id) VALUES('lost','r1','character','失联','{}','gone')");
 await f.db.query("INSERT INTO conversations(id,account_id,work_id,title,kind,work_snapshot) VALUES('c-lost','r1','lost','会话','character','{}')");
 const a=await f.task('r1',c1,{status:'pending'}),b=await f.task('r2',c2,{kind:'candidate',status:'pending'});
 await f.task('a1',own);await f.task('r1','c-plain');await f.task('r1','c-lost');await f.task('r1',c1,{kind:'inner_os'});
 assert.deepEqual((await f.sources()).map(s=>[s.account_id,s.request_id,s.kind,s.publication_id,s.author_id,s.completed_at]),
  [['r1',a,'turn','pub1','a1',null],['r2',b,'candidate','pub2','a2',null]],
  'the author reading their own copy, a work with no published source, a source that is gone and other task kinds leave nothing');
 assert.equal((await f.db.query('SELECT 1 FROM creator_turn_sources WHERE conversation_id=$1',['c-plain'])).rows.length,0);
 await t.test('completion is noted once, and only a completed task is noted',async()=>{
  await f.db.query("UPDATE generation_jobs SET status='running' WHERE request_id=$1",[a]);
  assert.equal((await f.sources())[0].completed_at,null);
  await f.db.query("UPDATE generation_jobs SET status='completed' WHERE request_id=$1",[a]);
  const first=(await f.sources())[0].completed_at;
  assert.ok(first);
  await f.db.query("UPDATE generation_jobs SET status='failed' WHERE request_id=$1",[b]);
  assert.equal((await f.sources())[1].completed_at,null);
 });
 await t.test('what is frozen stays when the reader deletes the copy and the conversation',async()=>{
  await f.db.query("DELETE FROM generation_jobs WHERE request_id=$1",[b]);
  await f.db.query("DELETE FROM conversations WHERE id='c-w2'");
  await f.db.query("DELETE FROM personal_works WHERE id='w2'");
  assert.equal((await f.sources()).length,2);
 });
});
test('a day is the readers\' permanent general credit on other people\'s works, shared by the rule, rounded down, and posted once',async t=>{
 const f=await setup(t,'creator_day');
 const day=await f.ago(2),next=await f.ago(1);
 await f.rule(await f.ago(8));
 const c1=await f.copy('r1','w1','pub1'),c2=await f.copy('r2','w2','pub1'),c3=await f.copy('r1','w3','pub2'),own=await f.copy('a1','w4','pub1'),c5=await f.copy('r2','w5','pub3');
 const q1=await f.task('r1',c1),q2=await f.task('r2',c2),q3=await f.task('r1',c3),q4=await f.task('a1',own),q5=await f.task('r2',c5),q6=await f.task('r1',c1,{kind:'candidate'});
 await f.charge('r1',q1,1000*P,day);await f.charge('r2',q2,500*P,day,'23:59:59');await f.charge('r1',q3,300*P,day);
 await f.charge('a1',q4,900*P,day);
 await t.test('what is not a permanent general charge is not counted',async()=>{
  await f.charge('r2',q5,700*P,day,'09:00',{column:'timed'});
  await f.charge('r1',q6,400*P,day,'09:00',{state:'released'});
  await f.charge('r1',await f.task('r1',c1),400*P,day,'09:00',{reason:'refund'});
 });
 await t.test('a charge settled just after midnight belongs to the next day',async()=>{
  await f.charge('r1',await f.task('r1',c1),111*P,next,'00:00:00');
 });
 const settled=await f.settleDay(day);
 assert.deepEqual(settled,{id:day,postings:2,unassigned:0});
 const rows=(await f.db.query('SELECT author_id,publication_id,title,micros::text,reversed::text FROM creator_revenue_daily WHERE day=$1::date ORDER BY publication_id',[day])).rows;
 assert.deepEqual(rows,[{author_id:'a1',publication_id:'pub1',title:'作品一',micros:String(1500*P),reversed:'0'},{author_id:'a2',publication_id:'pub2',title:'作品二',micros:String(300*P),reversed:'0'}],
  'the author\'s own use and the credit that is timed, released or not a chat charge are left out');
 // 1,500 points × 15% × 0.1 = 22.5 packs, 300 points = 4.5: rounded down, per author and day.
 assert.deepEqual([await f.packs('a1'),await f.packs('a2')],['22','4']);
 assert.deepEqual(await f.entries('a1',day),[{kind:'settle',delta:'22',publication_id:null,reason:'',rd:'0'}]);
 assert.deepEqual((await f.db.query('SELECT day::text,unassigned,actor_id,version FROM creator_revenue_batches')).rows,[{day,unassigned:0,actor_id:'op',version:2}]);
 await t.test('the next day only has its own charge',async()=>{
  const nextDay=await f.settleDay(next);
  assert.equal(nextDay.postings,1,'111 points make 1.665 packs: rounds to 1');
  assert.deepEqual(await f.entries('a1',next),[{kind:'settle',delta:'1',publication_id:null,reason:'',rd:'0'}]);
  assert.equal(await f.packs('a1'),'23');
 });
});
test('running a day again writes nothing; a charge that settled late is added as a supplement; ten at once post once',async t=>{
 const f=await setup(t,'creator_repeat');
 const day=await f.ago(3);
 await f.rule(await f.ago(8));
 const c1=await f.copy('r1','w1','pub1');
 await f.charge('r1',await f.task('r1',c1),1000*P,day);
 await f.settleDay(day);
 assert.deepEqual([await f.packs('a1'),(await f.entries('a1',day)).length],['15',1]);
 const again=await f.settleDay(day,'op2');
 assert.deepEqual(again,{id:day,postings:0,unassigned:0});
 assert.deepEqual([await f.packs('a1'),(await f.entries('a1',day)).length],['15',1],'same day, same facts: no new entry, no new packs');
 await t.test('ten settlements of the same day at once post once',async()=>{
  const day2=await f.ago(4);
  await f.charge('r1',await f.task('r1',c1),2000*P,day2);
  const results=await Promise.all(Array.from({length:10},()=>f.settleDay(day2)));
  assert.equal(results.reduce((n,r)=>n+r.postings,0),1);
  assert.equal((await f.entries('a1',day2)).length,1);
  assert.equal(await f.packs('a1'),'45');
 });
 await t.test('a late charge raises the day; only the difference is posted, as a supplement',async()=>{
  await f.charge('r1',await f.task('r1',c1),1000*P,day,'15:00');
  const late=await f.settleDay(day);
  assert.equal(late.postings,1);
  assert.deepEqual((await f.entries('a1',day)).map(e=>[e.kind,e.delta]),[['settle','15'],['supplement','15']],'2,000 points make 30 packs, 15 were already paid');
  assert.equal((await f.db.query("SELECT micros::text m FROM creator_revenue_daily WHERE day=$1::date",[day])).rows[0].m,String(2000*P));
  assert.equal(await f.packs('a1'),'60');
  assert.equal((await f.settleDay(day)).postings,0);
 });
});
test('the day\'s rule decides: a rule takes effect on its day, a rule that is off only gets its batch, and a day that is not due is refused',async t=>{
 const f=await setup(t,'creator_rules');
 const [d3,d2,d1]=[await f.ago(3),await f.ago(2),await f.ago(1)];
 await f.rule(await f.ago(8),{rate:10,factor:0.1});
 await f.rule(d2,{rate:20,factor:0.1});
 await f.rule(d1,{enabled:false});
 const c1=await f.copy('r1','w1','pub1');
 for(const day of [d3,d2,d1]) await f.charge('r1',await f.task('r1',c1),1000*P,day);
 await f.settleDay(d3);await f.settleDay(d2);
 assert.deepEqual([(await f.entries('a1',d3))[0].delta,(await f.entries('a1',d2))[0].delta],['10','20'],'1,000 points: 10% before the new rule\'s day, 20% on it');
 assert.deepEqual((await f.db.query('SELECT day::text,version FROM creator_revenue_batches ORDER BY day')).rows.map(r=>r.version),[2,3]);
 const off=await f.settleDay(d1);
 assert.deepEqual(off,{id:d1,postings:0,unassigned:0});
 assert.equal((await f.db.query('SELECT 1 FROM creator_revenue_daily WHERE day=$1::date',[d1])).rows.length,0,'a day under a rule that is off shares nothing');
 assert.equal((await f.db.query('SELECT 1 FROM creator_revenue_batches WHERE day=$1::date',[d1])).rows.length,1);
 await assert.rejects(f.settleDay(await f.ago(12)),{code:'settlement_not_ready'},'before the first rule');
 await f.rule(await f.ago(1),{time:'23:59:59'});
 await assert.rejects(f.settleDay(d1),{code:'settlement_not_ready'},'the day\'s settlement time has not come');
});
test('charges whose publication has gone are counted as unassigned, not paid',async t=>{
 const f=await setup(t,'creator_unassigned');
 const day=await f.ago(2);
 await f.rule(await f.ago(8));
 const c1=await f.copy('r1','w1','pub1'),c2=await f.copy('r2','w2','pub2');
 await f.charge('r1',await f.task('r1',c1),1000*P,day);
 await f.charge('r2',await f.task('r2',c2),1000*P,day);
 await f.db.query("DELETE FROM shared_works WHERE id='pub2'");
 const settled=await f.settleDay(day);
 assert.deepEqual([settled.postings,settled.unassigned],[1,1]);
 assert.equal(await f.packs('a2'),undefined);
 assert.equal((await f.db.query('SELECT unassigned FROM creator_revenue_batches')).rows[0].unassigned,1);
});
test('the scheduler settles the earliest day that has no batch, one a call, and then has nothing to do',async t=>{
 const f=await setup(t,'creator_next');
 await f.rule(await f.ago(6));
 const c1=await f.copy('r1','w1','pub1');
 await f.charge('r1',await f.task('r1',c1),1000*P,await f.ago(5));
 await f.charge('r1',await f.task('r1',c1),1000*P,await f.ago(3));
 const days=[];
 for(;;){const r=await f.revenue.settleNext();if(!r)break;days.push(r.id);}
 const expected=[];for(let i=10;i>=1;i--)expected.push(await f.ago(i));
 assert.deepEqual(days,expected,'from the first rule\'s day up to yesterday, oldest first');
 assert.equal(await f.packs('a1'),'30');
 assert.equal(await f.revenue.settleNext(),undefined);
 assert.equal((await f.db.query('SELECT count(*)::int n FROM creator_revenue_batches')).rows[0].n,10);
 await t.test('two schedulers at once settle each day once',async()=>{
  await f.db.query('DELETE FROM creator_revenue_batches WHERE day=$1::date',[await f.ago(1)]);
  const done=(await Promise.all([f.revenue.settleNext(),f.revenue.settleNext()])).filter(Boolean);
  assert.deepEqual(done.map(r=>r.id),[await f.ago(1)],'the second waits for the first, finds the day done and has nothing to do');
  assert.equal((await f.db.query('SELECT count(*)::int n FROM creator_battery_entries WHERE day=$1::date',[await f.ago(1)])).rows[0].n,0);
  assert.equal(await f.packs('a1'),'30');
 });
});
test('a reversal lowers one work\'s day, posts the negative difference, and a stale or impossible one changes nothing',async t=>{
 const f=await setup(t,'creator_reverse');
 const day=await f.ago(2);
 await f.rule(await f.ago(8));
 const c1=await f.copy('r1','w1','pub1'),c3=await f.copy('r2','w3','pub3');
 await f.charge('r1',await f.task('r1',c1),1000*P,day);
 await f.charge('r2',await f.task('r2',c3),1000*P,day);
 await f.settleDay(day);
 assert.equal(await f.packs('a1'),'30');
 const change=(over={})=>({author:'a1',publication:'pub1',target:String(1000*P),previous:'0',reason:'核对后撤销',...over});
 for(const bad of [{target:String(1000*P+1)},{previous:'5'},{target:'0'},{publication:'nope'}])
  await assert.rejects(f.settleDay(day,'op',change(bad)),{code:'invalid_reversal'},JSON.stringify(bad));
 assert.deepEqual([await f.packs('a1'),(await f.entries('a1',day)).length],['30',1],'a refused reversal rolls the whole step back');
 const done=await f.settleDay(day,'root',change());
 assert.equal(done.postings,1);
 assert.deepEqual((await f.entries('a1',day)).slice(1),[{kind:'reverse',delta:'-15',publication_id:'pub1',reason:'核对后撤销',rd:String(1000*P)}]);
 assert.equal(await f.packs('a1'),'15');
 assert.equal((await f.db.query("SELECT reversed::text r FROM creator_revenue_daily WHERE publication_id='pub1'")).rows[0].r,String(1000*P));
 await assert.rejects(f.settleDay(day,'root',change()),{code:'invalid_reversal'},'the same reversal again is stale');
 await t.test('settling the day again keeps the reversal, a late charge does not undo it',async()=>{
  assert.equal((await f.settleDay(day)).postings,0);
  assert.equal(await f.packs('a1'),'15');
  await f.charge('r1',await f.task('r1',c1),1000*P,day,'20:00');
  await f.settleDay(day);
  assert.equal((await f.db.query("SELECT micros::text m,reversed::text r FROM creator_revenue_daily WHERE publication_id='pub1'")).rows[0].r,String(1000*P));
  assert.equal(await f.packs('a1'),'30','a1 has pub1 at 2,000 less 1,000 reversed, and pub3 at 1,000: 2,000 points, 30 packs');
 });
 await t.test('a reversal can be lowered again: the increase is a supplement that names the work',async()=>{
  await f.settleDay(day,'root',change({previous:String(1000*P),target:String(400*P),reason:'部分恢复'}));
  assert.equal(await f.packs('a1'),'39','2,600 points make 39 packs, 30 had been paid');
  assert.deepEqual((await f.entries('a1',day)).at(-1),{kind:'supplement',delta:'9',publication_id:'pub1',reason:'部分恢复',rd:String(-600*P)});
  assert.equal(await f.packs('a2'),undefined,'nobody else is touched');
 });
});
test('a real charged turn from the ledger is what the day reads',async t=>{
 const f=await setup(t,'creator_ledger');
 await f.rule(f.today,{time:'00:00'});
 const c1=await f.copy('r1','w1','pub1');
 const request=await f.task('r1',c1);
 await f.ledger.adjust('dev-r1','fund',50*P,'test',{},'tenant');
 const action='turn:r1:'+request;
 const reserved=await f.ledger.call('turn_reserve',['tenant','dev-r1','r1',action,'intent','turn','m',0,0,20*P,0,0,null,null,1200,request]);
 assert.equal(reserved.ok,true,JSON.stringify(reserved));
 assert.equal((await f.ledger.call('turn_settle',[action])).ok,true);
 // Settled today, so today is not a day that can be closed; read its facts directly.
 await f.unit.transaction(async scope=>{
  assert.equal(await scope.postFacts(f.today,2),0);
 });
 const [row]=(await f.db.query('SELECT author_id,publication_id,micros::text m FROM creator_revenue_daily WHERE day=$1::date',[f.today])).rows;
 assert.deepEqual(row,{author_id:'a1',publication_id:'pub1',m:String(20*P)},'the settled order\'s permanent general debit');
 await t.test('a released order costs nobody anything and shares nothing',async()=>{
  const r2=await f.task('r1',c1),a2='turn:r1:'+r2;
  await f.ledger.call('turn_reserve',['tenant','dev-r1','r1',a2,'intent2','turn','m',0,0,10*P,0,0,null,null,1200,r2]);
  await f.ledger.call('turn_release',[a2,'failed']);
  await f.unit.transaction(scope=>scope.postFacts(f.today,2));
  assert.equal((await f.db.query('SELECT micros::text m FROM creator_revenue_daily WHERE day=$1::date',[f.today])).rows[0].m,String(20*P));
 });
});
test('product v28 and billing v10 upgrade a populated schema without touching existing rows; the older case domains keep being captured',async t=>{
 const f=await setup(t,'creator_up');
 const product=componentMigrations('product',f.db.schema),billing=componentMigrations('billing',f.billing.schema);
 const other=new Database(f.db.pool.options,'creator_old');
 t.after(()=>other.close());
 await other.migrate();
 await other.transaction(c=>applyMigrations(c,other.schema,product.slice(0,27)));
 await other.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('a','t','u','{}'),('b','t','v','{}')");
 await other.query("INSERT INTO shared_works(id,account_id,kind,name,content,visibility) VALUES('p','a','character','n','{}','public')");
 await other.query("INSERT INTO personal_works(id,account_id,kind,name,content,source_publication_id) VALUES('w','b','character','n','{}','p')");
 await other.query("INSERT INTO conversations(id,account_id,work_id,title,kind,work_snapshot) VALUES('c','b','w','t','character','{}')");
 await other.query("INSERT INTO generation_jobs(id,account_id,conversation_id,request_id,kind,fingerprint,input,status) VALUES('j','b','c','r','turn','f','{}','completed')");
 await assert.rejects(other.query('SELECT 1 FROM creator_revenue_rules'),/creator_revenue_rules/);
 const jobs=(await other.query('SELECT id,status,kind FROM generation_jobs')).rows;
 await other.transaction(c=>applyMigrations(c,other.schema,product));
 assert.deepEqual((await other.query('SELECT id,status,kind FROM generation_jobs')).rows,jobs);
 assert.equal((await other.query('SELECT count(*)::int n FROM creator_turn_sources')).rows[0].n,0,'tasks created before the upgrade are not backfilled: their author was never frozen');
 assert.equal((await other.query('SELECT count(*)::int n FROM creator_revenue_rules')).rows[0].n,1);
 await other.query("INSERT INTO generation_jobs(id,account_id,conversation_id,request_id,kind,fingerprint,input,status) VALUES('j2','b','c','r2','turn','f','{}','pending')");
 assert.equal((await other.query('SELECT count(*)::int n FROM creator_turn_sources')).rows[0].n,1,'new tasks are');
 await other.query('UPDATE case_archive_settings SET enabled=true');
 await other.query("INSERT INTO product_creators(id,account_id,statement,status) VALUES('c1','a','我','pending')");
 assert.equal((await other.query("SELECT count(*)::int n FROM case_archive_submissions WHERE domain='creator' AND tenant_id='t'")).rows[0].n,1);
 await other.transaction(c=>applyMigrations(c,other.schema,product));
 assert.equal((await other.query('SELECT count(*)::int n FROM creator_revenue_rules')).rows[0].n,1,'running them again changes nothing');
 assert.equal(billing.at(-1).version,10);
});

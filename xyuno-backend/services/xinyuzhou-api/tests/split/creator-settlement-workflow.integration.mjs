import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';
// Batch 5 (H7): a request to settle a day again, or to reverse part of a work's day, becomes a work order; approving it carries it out,
// rejecting it changes nothing.
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const P=1_000_000;
test('a correction of a creator\'s day reaches the creator-settlement work order and is carried out only when the order is approved',async t=>{
 const f=await endpointFixture(t,'creator-settlement',{caseArchive:true,separateAdminDatabase:true});
 const admin=(method,path,body,options={})=>f.call(method,'/admin/v1/product/'+path,body,{actor:'root',...options});
 const flow=await admin('POST','workflows',{tenant_id:'tenant-a',domain:'creator_settlement',source:'creator_settlement',
  config:{name:'创作者结算',reviewers:['operator-root'],actions:['apply_settlement'],reasons:[],checks:[]}});
 assert.equal(flow.domain,'creator_settlement');
 await admin('POST','workflows/'+flow.id+'/publish',{revision:flow.revision});
 const reader=(await f.account('alice')).account_id,author=(await f.account('bob')).account_id;
 const schema=f.server.business.billing.schema;
 const owner=(await f.db.query('SELECT tenant_id,upstream_user_id FROM accounts WHERE id=$1',[reader])).rows[0];
 const day=(await f.db.query("SELECT ((now() AT TIME ZONE 'Asia/Shanghai')::date-2)::text d")).rows[0].d;
 // The seed rule is off and starts today: move it back, and add one that is on and settles at once.
 await f.db.query('ALTER TABLE creator_revenue_rules DISABLE TRIGGER creator_revenue_rules_append_only');
 await f.db.query("UPDATE creator_revenue_rules SET effective_day=effective_day-10,created_at=now()-interval '10 days'");
 await f.db.query('ALTER TABLE creator_revenue_rules ENABLE TRIGGER creator_revenue_rules_append_only');
 await f.db.query("INSERT INTO creator_revenue_rules(effective_day,enabled,rate,cost,factor,exchange,minimum,settle_time,actor_id) VALUES((now() AT TIME ZONE 'Asia/Shanghai')::date-8,true,15,0.02374,0.1,10,1,'00:00','test')");
 await f.db.query("INSERT INTO shared_works(id,account_id,kind,name,content,visibility) VALUES('pubw',$1,'character','作品','{}','public')",[author]);
 await f.db.query("INSERT INTO personal_works(id,account_id,kind,name,content,source_publication_id) VALUES('wa',$1,'character','副本','{}','pubw')",[reader]);
 await f.db.query("INSERT INTO conversations(id,account_id,work_id,title,kind,work_snapshot) VALUES('ca',$1,'wa','会话','character','{}')",[reader]);
 let n=0;
 const charge=async micros=>{
  const request='creator-req-'+(++n),action='turn:'+reader+':'+request;
  await f.db.query("INSERT INTO generation_jobs(id,account_id,conversation_id,request_id,kind,fingerprint,input,status) VALUES($1,$2,'ca',$3,'turn','f','{}','completed')",['job-'+request,reader,request]);
  await f.db.query(`INSERT INTO ${schema}.wallets(tenant_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING`,[owner.tenant_id,owner.upstream_user_id]);
  await f.db.query(`INSERT INTO ${schema}.chat_turns(action_id,account_id,tenant_id,user_id,intent,operation,model,price,general_share,state,request_id,deadline,decided_at)
   VALUES($1,$2,$3,$4,'i','turn','m',$5,$5,'charged',$6,now()+interval '1 hour',now())`,[action,reader,owner.tenant_id,owner.upstream_user_id,micros,request]);
  await f.db.query(`INSERT INTO ${schema}.entries(tenant_id,user_id,operation_id,kind,amount,reason,metadata,created_at)
   VALUES($1,$2,'chat:end:'||$3::text,'settle',$4,'chat_turn',jsonb_build_object('action_id',$3::text),(($5::date+time '10:00')::timestamp AT TIME ZONE 'Asia/Shanghai'))`,[owner.tenant_id,owner.upstream_user_id,action,-micros,day]);
 };
 await charge(1000*P);await charge(1000*P);
 const packs=async()=>(await f.db.query('SELECT packs::text p FROM creator_battery_wallets WHERE author_id=$1',[author])).rows[0]?.p??null;
 const entries=async()=>Number((await f.db.query('SELECT count(*) n FROM creator_battery_entries')).rows[0].n);
 const find=async id=>{
  for(let i=0;i<40;i++){
   const row=(await admin('GET','work-orders?domain=creator_settlement')).items.find(item=>item.case_id===id);
   if(row)return row;
   await delay(250);
  }
 };
 const ask=body=>admin('POST','creator-revenue',{tenant_id:'tenant-a',day,...body},{key:randomUUID()});
 const decide=(order,body,key=randomUUID())=>admin('POST','work-orders/'+order.id+'/decide',{revision:order.revision,...body},{key});
 const first=await ask({action:'retry',reason:'补入当日流水'});
 assert.equal(first.status,'pending');
 const row=await find(first.id);
 assert.ok(row,'the request reached the work-order queue');
 const detail=await admin('GET','work-orders/'+row.id);
 await t.test('the order shows the request, and nothing was settled',async()=>{
  assert.deepEqual([detail.domain,detail.source,detail.state,detail.assignee],['creator_settlement','creator_settlement','assigned','operator-root']);
  assert.equal(detail.display_title,'补结 '+day);
  assert.deepEqual([detail.evidence.kind,detail.evidence.day,detail.evidence.evidence.reason],['retry',day,'补入当日流水']);
  assert.deepEqual(detail.config.actions,['apply_settlement']);
  assert.deepEqual([await packs(),await entries()],[null,0]);
 });
 await t.test('a decision that names another action, or rejects without a reason, is refused',async()=>{
  await admin('POST','work-orders/'+detail.id+'/decide',{revision:detail.revision,conclusion:'approved',action:'reject'},{status:400});
  await admin('POST','work-orders/'+detail.id+'/decide',{revision:detail.revision,conclusion:'rejected'},{status:400});
  await admin('POST','work-orders/'+detail.id+'/decide',{revision:detail.revision,conclusion:'verified_paid',reason:'x'},{status:400});
  await admin('POST','work-orders/'+detail.id+'/decide',{revision:detail.revision+5,conclusion:'approved'},{status:409,code:'revision_conflict'});
  assert.deepEqual([await packs(),await entries()],[null,0]);
 });
 const key=randomUUID(),body={revision:detail.revision,conclusion:'approved',reason:'同意补结'};
 await t.test('approving settles the day once, and the author is paid',async()=>{
  const decided=await admin('POST','work-orders/'+detail.id+'/decide',body,{key});
  assert.equal(decided.state,'completed',decided.error);
  assert.deepEqual([decided.conclusion,decided.action],['approved','apply_settlement']);
  assert.deepEqual([await packs(),await entries()],['30',1]);
  assert.deepEqual((await f.db.query('SELECT status,reviewed_by,result FROM creator_adjustments WHERE id=$1',[first.id])).rows[0],{status:'approved',reviewed_by:'operator-root',result:{postings:1,unassigned:0}});
  assert.equal((await f.db.query('SELECT actor_id FROM creator_battery_entries')).rows[0].actor_id,'operator-root');
 });
 await t.test('the same decision again replays; a different one is refused; nothing is posted twice',async()=>{
  assert.equal((await admin('POST','work-orders/'+detail.id+'/decide',body,{key})).state,'completed');
  await admin('POST','work-orders/'+detail.id+'/decide',{...body,conclusion:'rejected',reason:'反悔'},{status:409});
  assert.deepEqual([await packs(),await entries()],['30',1]);
 });
 await t.test('the decision route cannot be called without the order',async()=>{
  await admin('POST','creator-adjustments/'+first.id+'/decision',{conclusion:'approved',reason:'',work_order_revision:1},{key:randomUUID(),status:409});
 });
 await t.test('a reversal waits for its order, then lowers the work\'s day and posts the negative difference',async()=>{
  const made=await ask({action:'reverse',author,publication:'pubw',previous:'0',target:String(1000*P),reason:'撤销一半'});
  const order=await find(made.id),view=await admin('GET','work-orders/'+order.id);
  assert.equal(view.display_title,'冲正 作品');
  assert.deepEqual([view.evidence.evidence.previous,view.evidence.evidence.target,view.evidence.evidence.title],['0',String(1000*P),'作品']);
  assert.ok(!JSON.stringify(view.evidence).includes(reader),'the order does not name the readers');
  assert.equal(await packs(),'30');
  const decided=await decide(view,{conclusion:'approved',reason:'同意冲正'});
  assert.equal(decided.state,'completed',decided.error);
  assert.equal(await packs(),'15');
  assert.deepEqual((await f.db.query("SELECT kind,delta::text FROM creator_battery_entries ORDER BY id DESC LIMIT 1")).rows[0],{kind:'reverse',delta:'-15'});
 });
 await t.test('a rejected request changes nothing and says so',async()=>{
  const made=await ask({action:'reverse',author,publication:'pubw',previous:String(1000*P),target:'0',reason:'恢复'});
  const order=await find(made.id),view=await admin('GET','work-orders/'+order.id);
  const decided=await decide(view,{conclusion:'rejected',reason:'不恢复'});
  assert.equal(decided.state,'completed',decided.error);
  assert.deepEqual([decided.conclusion,decided.action],['rejected','reject']);
  assert.equal((await f.db.query('SELECT status FROM creator_adjustments WHERE id=$1',[made.id])).rows[0].status,'rejected');
  assert.equal(await packs(),'15');
 });
});

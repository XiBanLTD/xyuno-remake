import {adminFixture} from './admin-operations-fixture.mjs';
import {billingCalls} from './wallet-db.mjs';
import {CreatorRevenue} from '../../src/business/creators/revenue.js';
import {PgCreatorRevenueUnit} from '../../src/data/repositories/creator-revenue.js';
export const P=1_000_000;
export async function creatorFixture(t,schema){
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
 const charge=async(reader,request,micros,day,time='10:00',{state='charged',reason='chat_turn',column='amount',operation='turn'}={})=>{
  const user='dev-'+reader,action='turn:'+reader+':'+request;
  await f.db.query(`INSERT INTO ${f.billing.schema}.wallets(tenant_id,user_id) VALUES('tenant',$1) ON CONFLICT DO NOTHING`,[user]);
  await f.db.query(`INSERT INTO ${f.billing.schema}.chat_turns(action_id,account_id,tenant_id,user_id,intent,operation,model,price,general_share,state,request_id,deadline,decided_at)
   VALUES($1,$2,'tenant',$3,'i',$7,'m',$4,$4,$5,$6,now()+interval '1 hour',now())`,[action,reader,user,micros,state,request,operation]);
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

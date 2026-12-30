import test from 'node:test';
import assert from 'node:assert/strict';
import {creatorFixture as setup,P} from '../helpers/creator-fixture.mjs';
// Batch 5 (F2): a creator reads their own center and the analysis of one of their works. Counts and amounts only: no reader, no
// conversation, no message, no work text.
const SECRET='READER-SECRET-TEXT';
async function stack(t,schema){
 const f=await setup(t,schema);
 await f.db.query("INSERT INTO product_creators(id,account_id,statement,status) VALUES('c-a1','a1','我','approved'),('c-a2','a2','我','pending')");
 await f.db.query("UPDATE shared_works SET content=jsonb_build_object('introduction',$1::text) WHERE id='pub1'",[SECRET]);
 await f.rule(await f.ago(8));
 const account=id=>({id,tenant_id:'tenant',upstream_user_id:'dev-'+id,display:{name:id},grants:['chat:text','history:read'],credential:'x'});
 let n=0;
 const play=(id,path)=>f.product.handle({account:account(id),method:'GET',path:'/api/v1'+path.split('?')[0],url:new URL('http://local/api/v1'+path),body:{},requestId:undefined});
 const at=(day,time='12:00')=>`(('${day}'::date+time '${time}')::timestamp AT TIME ZONE 'Asia/Shanghai')`;
 // A finished turn of a reader on a work, begun on a Beijing day.
 const turn=async(reader,conversation,day,{kind='turn',finished=true}={})=>{
  const request=await f.task(reader,conversation,{kind});
  await f.db.query(`UPDATE creator_turn_sources SET created_at=${at(day)},completed_at=CASE WHEN $3::boolean THEN ${at(day)} END WHERE account_id=$1 AND request_id=$2`,[reader,request,finished]);
  return request;
 };
 const view=async(account,day,{result='success',pub='pub1'}={})=>f.db.query(`INSERT INTO product_usage_events(id,account_id,tenant_id,feature,source,result,duration_ms,publication_id,created_at) VALUES($1,$2,'tenant','work_view','discovery',$3,0,$4,${at(day)})`,['u'+(++n),account,result,pub]);
 return {...f,play,turn,view,at};
}
const leaks=(value,readers=['r1','r2','dev-r1','dev-r2'])=>{
 const text=JSON.stringify(value);
 return [SECRET,'c-w1','c-w2','req-',...readers.map(id=>'"'+id+'"')].filter(needle=>text.includes(needle));
};
test('the center is the creator\'s own: packs, the day\'s estimate, the ranking, counts and the entries, never a reader',async t=>{
 const f=await stack(t,'center_own');
 const [d3,d2,d1]=[await f.ago(3),await f.ago(2),await f.ago(1)];
 const c1=await f.copy('r1','w1','pub1'),c2=await f.copy('r2','w2','pub3');
 await f.charge('r1',await f.task('r1',c1),1000*P,d3);
 await f.settleDay(d3);
 await f.charge('r1',await f.task('r1',c1),1000*P,d2);
 await f.settleDay(d2);
 await f.charge('r2',await f.task('r2',c2),500*P,d2,'09:00');
 await f.settleDay(d2);
 await f.charge('r1',await f.task('r1',c1),400*P,d1);
 await f.charge('r1',await f.task('r1',c1),200*P,f.today);
 for(let i=0;i<3;i++) await f.turn('r1',c1,f.today);
 await f.turn('r2',c2,d1);
 await f.turn('r1',c1,d1,{finished:false});
 await f.db.query("INSERT INTO product_relations(id,account_id,target_id,kind,status,created_at) VALUES('f1','r1','a1','follow','active',now()),('f2','r2','a1','follow','active',now()-interval '40 days'),('f3','a2','a1','block','active',now())");
 await f.db.query("INSERT INTO product_collections(id,account_id,publication_id) VALUES('k1','r1','pub1'),('k2','r2','pub1'),('k3','a1','pub1')");
 await f.db.query("INSERT INTO personal_works(id,account_id,kind,name,content,source_publication_id) VALUES('wk','r1','character','收藏的副本','{}','pub3')");
 await f.db.query("INSERT INTO product_collections(id,account_id,work_id) VALUES('k4','r1','wk')");
 await t.test('only an approved creator reads a center',async()=>{
  await assert.rejects(f.play('a2','/creator/center'),{code:'permission_denied'});
  await assert.rejects(f.play('r1','/creator/center'),{code:'permission_denied'});
  await assert.rejects(f.play('a1','/creator/center?range=week'),{code:'invalid_range'});
 });
 await t.test('today: the estimate from the ledger as it stands; yesterday is not settled yet',async()=>{
  const center=await f.play('a1','/creator/center');
  assert.deepEqual([center.today,center.start,center.page,center.more,center.enabled,center.settle_time,center.rate,center.factor],[f.today,f.today,1,false,true,'00:00','15.000000','0.100000']);
  assert.deepEqual([center.packs,center.estimate,center.yesterday,center.settled,center.earned],['37','3',null,false,null],'15 for the first day and 22 for the second, which took a late charge');
  assert.deepEqual(center.works,[{publication_id:'pub1',title:'作品一',packs:'3.00'}]);
  assert.deepEqual([center.turns,center.rooms,center.fans,center.collections],['3',1,1,3],'a collection of a copy counts for the work it came from, once per person');
  assert.deepEqual(center.entries.map(e=>[e.day,e.kind,e.delta]),[[d2,'supplement','7'],[d2,'settle','15'],[d3,'settle','15']]);
  assert.deepEqual(Object.keys(center.entries[0]).sort(),['created_at','day','delta','id','kind'],'an entry says what and when, not why');
 });
 await t.test('30 days and the year: settled days plus today, ranked by what each work earned',async()=>{
  const yearStart=(await f.db.query("SELECT date_trunc('year',now() AT TIME ZONE 'Asia/Shanghai')::date::text d")).rows[0].d;
  // The year is only the same set as 30 days when the settled days fall inside it, and the 40-day-old follow only inside 30 days when the year is young.
  const youngYear=d3<yearStart||(await f.db.query('SELECT ($1::date-$2::date) n',[f.today,yearStart])).rows[0].n<40;
  for(const range of youngYear?['30d']:['30d','year']){
   const center=await f.play('a1','/creator/center?range='+range);
   assert.deepEqual(center.works,[{publication_id:'pub1',title:'作品一',packs:'33.00'},{publication_id:'pub3',title:'作品三',packs:'7.50'}],range);
   assert.deepEqual([center.earned,center.turns,center.rooms,center.collections],['37','4',2,3],range);
   assert.equal(center.fans,range==='year'?2:1,'a follow of 40 days ago is in the year, not in 30 days');
  }
 });
 await t.test('the entries are paged by ten',async()=>{
  assert.equal((await f.play('a1','/creator/center?page=2')).entries.length,0);
  for(let i=0;i<9;i++) await f.db.query("INSERT INTO creator_battery_entries(author_id,day,version,delta,kind,actor_id,reason) VALUES('a1',$1::date,2,1,'supplement','t','')",[d3]);
  const first=await f.play('a1','/creator/center'),second=await f.play('a1','/creator/center?page=2');
  assert.deepEqual([first.entries.length,first.more,second.entries.length,second.more],[10,true,2,false]);
 });
 await t.test('once yesterday is settled it shows what it paid',async()=>{
  await f.settleDay(d1);
  const center=await f.play('a1','/creator/center');
  assert.deepEqual([center.yesterday,center.settled],['6',true]);
 });
 await t.test('nothing in it names a reader, a conversation or text',async()=>{
  for(const path of ['/creator/center','/creator/center?range=30d','/creator/center?range=year','/creator/center?page=2'])
   assert.deepEqual(leaks(await f.play('a1',path)),[],path);
 });
 await t.test('with sharing off, the center says so and estimates nothing',async()=>{
  await f.rule(await f.ago(0),{enabled:false});
  const off=await f.play('a1','/creator/center');
  assert.deepEqual([off.enabled,off.estimate,off.works],[false,'0',null]);
 });
});
test('a work\'s analysis: visits, messages and conversations by Beijing day, counted from what happened, for its author only',async t=>{
 const f=await stack(t,'center_work');
 const [d2,d1]=[await f.ago(2),await f.ago(1)];
 const c1=await f.copy('r1','w1','pub1'),c4=await f.copy('r2','w4','pub1'),c2=await f.copy('r2','w2','pub3');
 for(let i=0;i<3;i++) await f.turn('r1',c1,f.today);
 await f.turn('r2',c4,d2);await f.turn('r2',c4,f.today);
 await f.turn('r1',c1,f.today,{kind:'candidate'});
 await f.turn('r1',c1,d1,{finished:false});
 await f.turn('r2',c2,d1);
 await f.view('r1',d1);await f.view('r2',d1);await f.view('r1',f.today);await f.view('r1',f.today,{result:'failure'});await f.view('r2',f.today,{pub:'pub3'});
 await f.db.query("UPDATE shared_works SET read_count=7 WHERE id='pub1'");
 const analysis=(who,id,query='')=>f.play(who,'/creator/works/'+id+'/analysis'+query);
 await t.test('the last 7 days by default',async()=>{
  const a=await analysis('a1','pub1');
  assert.deepEqual([a.name,a.read_count,a.today,a.end,a.visitors,a.senders,a.traced,a.starters],['作品一','7',f.today,f.today,2,2,5,2]);
  assert.equal(a.start,await f.ago(6));
  assert.equal(a.daily.length,7);
  assert.deepEqual(a.daily.filter(day=>day.visits||day.turns||day.rooms),[{d:d2,visits:0,turns:1,rooms:1},{d:d1,visits:2,turns:0,rooms:0},{d:f.today,visits:1,turns:4,rooms:1}],
   'a failed view, a candidate and a turn that did not finish are not counted; a conversation counts on the day its first turn finished');
  assert.deepEqual(Object.keys(a).sort(),['daily','end','name','read_count','senders','start','starters','today','traced','visitors']);
 });
 await t.test('a custom range counts only what falls in it, and people once',async()=>{
  const a=await analysis('a1','pub1','?from='+d2+'&to='+d1);
  assert.deepEqual([a.start,a.end,a.visitors,a.senders,a.traced,a.starters],[d2,d1,2,1,1,1]);
  assert.deepEqual(a.daily,[{d:d2,visits:0,turns:1,rooms:1},{d:d1,visits:2,turns:0,rooms:0}]);
  assert.equal((await analysis('a1','pub1','?days=30')).daily.length,30);
 });
 await t.test('the number of visitors is withheld when a visit has no account',async()=>{
  await f.db.query("INSERT INTO product_usage_events(id,account_id,tenant_id,feature,source,result,duration_ms,publication_id) VALUES('anon',NULL,'tenant','work_view','discovery','success',0,'pub1')");
  const a=await analysis('a1','pub1');
  assert.equal(a.visitors,null);
  assert.equal(a.daily.at(-1).visits,2);
 });
 await t.test('the range is checked',async()=>{
  const tooFar=await f.ago(400),tomorrow=(await f.db.query('SELECT ($1::date+1)::text d',[f.today])).rows[0].d;
  for(const query of ['?days=14','?days=7&from='+d2+'&to='+d1,'?from='+d2,'?to='+d1,'?from='+d1+'&to='+d2,'?from='+d2+'&to='+tomorrow,'?from='+tooFar+'&to='+f.today,'?from=2026-02-30&to='+d1,'?from=x&to='+d1,'?days='])
   await assert.rejects(analysis('a1','pub1',query),{code:'invalid_range'},query);
  assert.equal((await analysis('a1','pub1','?from='+await f.ago(365)+'&to='+f.today)).daily.length,366,'366 days is the most');
 });
 await t.test('only the author\'s approved, visible work: anything else is not there',async()=>{
  await assert.rejects(analysis('a2','pub1'),{code:'not_found'},'another creator\'s work');
  await assert.rejects(analysis('r1','pub1'),{code:'not_found'},'a reader');
  await assert.rejects(analysis('a1','pub2'),{code:'not_found'});
  await assert.rejects(analysis('a1','nope'),{code:'not_found'});
  await f.db.query("UPDATE shared_works SET visibility='private' WHERE id='pub3'");
  await assert.rejects(analysis('a1','pub3'),{code:'not_found'},'private');
  await f.db.query("UPDATE shared_works SET visibility='unlisted' WHERE id='pub3'");
  assert.equal((await analysis('a1','pub3')).name,'作品三');
  await f.db.query("UPDATE shared_works SET moderation_status='pending' WHERE id='pub3'");
  await assert.rejects(analysis('a1','pub3'),{code:'not_found'},'not approved');
 });
 await t.test('nothing in it names a reader, a conversation or text',async()=>{
  assert.deepEqual(leaks(await analysis('a1','pub1')),[]);
  assert.deepEqual(leaks(await analysis('a1','pub1','?days=30')),[]);
 });
});
test('the studio\'s review directory says whether the player is an approved creator, and keeps what it always returned',async t=>{
 const f=await stack(t,'center_flag');
 const directory=who=>f.play(who,'/creator/reviews?view=directory');
 assert.deepEqual(await directory('a1'),{items:[],next_cursor:null,creator_approved:true});
 assert.equal((await directory('a2')).creator_approved,false,'an application that waits is not approval');
 assert.equal((await directory('r1')).creator_approved,false,'nor is not having applied');
 await f.db.query("UPDATE product_creators SET status='rejected' WHERE account_id='a1'");
 assert.equal((await directory('a1')).creator_approved,false);
 assert.deepEqual(Object.keys(await f.play('a1','/creator/reviews')).sort(),['items','next_cursor'],'the plain list is unchanged');
});

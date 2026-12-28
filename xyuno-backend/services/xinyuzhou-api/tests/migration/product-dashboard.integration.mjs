import test from 'node:test';
import assert from 'node:assert/strict';
import {Database} from '../../src/data/database.js';
import {LegacyProductCore} from '../../src/runtime/product-core.js';
import {ProductEvents} from '../../src/data/repositories/product-events.js';
import {dashboardRead,dashboardWrite,recordUsage,featureForPath,DASHBOARD_FEATURES} from '../../src/runtime/product-dashboard.js';
import {temporaryPostgres} from '../helpers/postgres.mjs';
import {localPilotDatabase} from '../helpers/local-pilot-database.mjs';

test('dashboard Drizzle views and event listener preserve scoped reads, arrays and transaction ordering',async t=>{
 const pg=process.env.XYUNO_PILOT_LOCAL_PG==='1'?await localPilotDatabase():temporaryPostgres();
 const db=new Database(pg.config,'dashboard_regression'),events=new ProductEvents(db);
 t.after(async()=>{await events.close();await db.close();await pg.close();});await db.migrate();const core=new LegacyProductCore(db,events.channel);await core.migrate();
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('a','ta','a'),('b','tb','b')");
 await db.query("INSERT INTO shared_works(id,account_id,kind,name,content,visibility,moderation_status) VALUES('pa','a','character','A','{}','public','approved'),('pb','b','story','B','{}','public','approved')");
 const actor={id:'operator',role:'admin'},read=(view,extra='')=>db.transaction(c=>dashboardRead(c,{actor,tenant:'ta',query:new URLSearchParams('view='+view+extra)}));
 await t.test('usage clamps and safe metadata, all aggregate views execute',async()=>{
  assert.equal(DASHBOARD_FEATURES.length,13);assert.equal(featureForPath('/catalog/works/pa/view'),'work_view');
  await recordUsage(db,{feature:'work_view',account:{id:'a',tenant_id:'ta'},source:'discovery',result:'success',duration_ms:999999,publication_id:'pa'});
  await recordUsage(db,{feature:'invalid',account:{id:'a'}});
  const usage=(await db.query('SELECT * FROM product_usage_events')).rows;assert.equal(usage.length,1);assert.equal(usage[0].duration_ms,300000);
  for(const view of ['overview','realtime','features','users','works','push']){const response=await read(view);assert.equal(response.range,'24h');}
  const current=await read('overview');
  assert.equal(Date.parse(current.period.to)-Date.parse(current.period.from),86400000);
  assert.deepEqual(current.kpi_samples,{d1_retention:0,api_success_rate:1});
  // Custom dates are Shanghai natural days and include the end date.
  const empty=await read('overview','&range=custom&from=2020-01-01&to=2020-01-02');
  assert.deepEqual(empty.period,{from:'2019-12-31T16:00:00.000Z',to:'2020-01-02T16:00:00.000Z'});
  assert.deepEqual(empty.kpi_samples,{d1_retention:0,api_success_rate:0});
  const works=await read('works');assert.deepEqual(works.works.map(x=>x.id),['pa']);
  assert(works.works[0].published_at instanceof Date || works.works[0].published_at===null);
  await assert.rejects(read('overview','&tenant_id=tb'),{status:403,code:'permission_denied'});
  const longest=await read('overview','&range=custom&from=2020-01-01&to=2020-04-01');
  assert.equal(Date.parse(longest.period.to)-Date.parse(longest.period.from),92*86400000);
  await assert.rejects(read('overview','&range=custom&from=2020-01-01&to=2020-04-02'),{code:'range_too_large'});
  await assert.rejects(read('overview','&range=custom&from=2020-01-01&to=2026-01-01'),{code:'range_too_large'});
  assert.equal((await read('overview','&range=custom&from=2020-01-01&to=2020-01-01')).period.from,'2019-12-31T16:00:00.000Z');
  for(const end of ['2019-12-31','2020-02-30','invalid'])
   await assert.rejects(read('overview','&range=custom&from=2020-01-01&to='+end),{code:'invalid_range'});
 });
 await t.test('business dashboard excludes seeded events, accounts and global snapshots before aggregation',async()=>{
  const globalRead=(view,extra='')=>db.transaction(c=>dashboardRead(c,{actor:{id:'root',role:'superadmin'},tenant:null,query:new URLSearchParams('view='+view+extra)}));
  await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('fixture','local-board-demo','fixture')");
  await db.query("INSERT INTO account_activity_days(account_id,day,active_ms) VALUES('fixture',current_date,90000)");
  await db.query("INSERT INTO dashboard_online_snapshots(id,logged_in_count,guest_count,active_sessions,running_tasks,voice_playing) VALUES('local-board-100',99,20,9,8,7),('snapshot-real',4,0,1,0,2)");
  const event=(tenant_id,error_code)=>recordUsage(db,{feature:'session_save',account:{tenant_id},result:error_code?'failure':'success',error_code});
  for(const code of ['demo_timeout','save_limit_reached','']) await event('local-board-demo',code);
  await event('ta','save_limit_reached');
  await event('ta','upstream_timeout');
  // Store fixtures inside the selected interval, away from its millisecond-resolution upper bound.
  await db.query("UPDATE product_usage_events SET created_at=now()-interval '1 second'");
  await db.query("UPDATE dashboard_online_snapshots SET captured_at=now()-interval '1 second'");
  const board=await globalRead('overview'), reasons=[{error_code:'save_limit_reached',label:'会话存档数量已达上限',count:1}];
  assert.equal(board.kpis.feature_calls,3);
  assert.equal(board.kpis.online_peak,4);
  assert.equal(board.kpis.new_users,2);
  assert.equal(board.online_series.length,1);
  assert.deepEqual(board.alerts,reasons);
  assert.deepEqual((await globalRead('realtime')).errors,reasons);
  const features=await globalRead('features');
  assert.deepEqual(features.features.find(row=>row.feature==='session_save').failure_reasons,[{...reasons[0],feature:'session_save'}]);
  assert.equal(features.heatmap.reduce((n,row)=>n+row.calls,0),3);
  assert.equal((await globalRead('users')).dau.at(-1).dau,0);
  assert.deepEqual((await globalRead('features','&tenant_id=local-board-demo')).features,[]);
 });
 await t.test('weight transaction preserves cooldown, ordered array targets, audit and rollback',async()=>{
  const write=body=>db.transaction(c=>dashboardWrite(c,{actor,tenant:'ta',body}));
  await assert.rejects(write({publication_ids:['pa','pb'],reason:'scope',multiplier_bps:15000}),{status:403});
  const operator={id:'operator',role:'dealer'};
  const boost=body=>db.transaction(c=>dashboardWrite(c,{actor:operator,tenant:'ta',body}));
  await assert.rejects(boost({publication_ids:['pa','pb'],reason:'scope',multiplier_bps:15000}),{code:'not_found'});
  assert.equal((await db.query('SELECT * FROM publication_push_weights')).rows.length,0);
  const result=await boost({publication_ids:['pa','pa'],reason:'campaign',multiplier_bps:15000,expires_in:'7d'});assert.equal(result.items.length,1);assert(result.items[0].expires_at instanceof Date);
  await assert.rejects(boost({publication_id:'pa',reason:'again',multiplier_bps:20000}),{code:'weight_cooldown'});
  assert.equal((await read('push')).works[0].multiplier,1.5);
  await boost({publication_id:'pa',action:'revoke',reason:'end'});
  assert.equal((await db.query('SELECT * FROM dashboard_weight_audits')).rows.length,2);
 });
 await t.test('rankings use the filtered work sample before top ten and count a work only once per genre',async()=>{
  await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('au1','rank','1','{\"name\":\"同名\"}'),('au2','rank','2','{\"name\":\"同名\"}')");
  await db.query(`INSERT INTO shared_works(id,account_id,kind,name,content,visibility,moderation_status,published_at)
    SELECT 'ranking-'||n, CASE WHEN n<=11 THEN 'au1' ELSE 'au2' END, 'story','故事'||n,
      CASE WHEN n<=11 THEN '{"categories":["奇幻","奇幻","冒险"," "],"tags":["selected"]}' ELSE '{"categories":["奇幻"]}' END::jsonb,
      'public','approved',now() FROM generate_series(1,12) n`);
  const scoped=extra=>db.transaction(c=>dashboardRead(c,{actor,tenant:'rank',query:new URLSearchParams('view=overview'+extra)}));
  const all=await scoped('');
  const push=sort=>db.transaction(c=>dashboardRead(c,{actor,tenant:'rank',query:new URLSearchParams('view=push&push_limit=2&'+sort)}));
  const first=await push('sort=name:desc');
  const second=await push('sort=name:desc&push_page=2');
  assert.deepEqual(first.works.map(w=>w.name),['故事12','故事11']);
  assert.deepEqual(second.works.map(w=>w.name),['故事10','故事9']);
  assert.deepEqual((await push('sort=name:asc')).works.map(w=>w.name),['故事1','故事2']);
  await assert.rejects(push('sort=unknown:desc'),/排序/);
  assert.equal(all.works_top.length,10);
  const heat=all.works_top[0].heat;
  assert.ok(heat>0);
  assert.deepEqual(all.authors_top,[
   {id:'au1',name:'同名',heat:11*heat,work_count:11},{id:'au2',name:'同名',heat,work_count:1}]);
  assert.deepEqual(all.genres_top,[
   {id:'奇幻',name:'奇幻',heat:12*heat,work_count:12},{id:'冒险',name:'冒险',heat:11*heat,work_count:11}]);
  const filtered=await scoped('&tag=selected');
  assert.deepEqual(filtered.authors_top.map(x=>x.id),['au1']);
  assert.deepEqual(filtered.genres_top.map(x=>[x.name,x.work_count]),[['冒险',11],['奇幻',11]]);
  assert.deepEqual((await scoped('&kind=character')).authors_top,[]);
 });
 await t.test('push audits keep the latest 100 and audits_has_more reports older ones (PG14)',async()=>{
  const audits=(from,to)=>db.query(`INSERT INTO dashboard_weight_audits(id,actor_id,tenant_id,publication_id,action,old_multiplier_bps,new_multiplier_bps,reason,created_at)
   SELECT 'bulk-'||n,'operator','audit-limit','pa','boost',10000,15000,'bulk',now()-make_interval(secs=>1000-n) FROM generate_series($1::int,$2::int) n`,[from,to]);
  const push=()=>db.transaction(c=>dashboardRead(c,{actor,tenant:'audit-limit',query:new URLSearchParams('view=push')}));
  assert.deepEqual((await push()).audits,[]);assert.equal((await push()).audits_has_more,false);
  await audits(1,100);
  const exact=await push();assert.equal(exact.audits.length,100);assert.equal(exact.audits_has_more,false);
  await audits(101,101);
  const more=await push();assert.equal(more.audits.length,100);assert.equal(more.audits_has_more,true);
  assert.equal(more.audits[0].created_at.getTime()>=more.audits.at(-1).created_at.getTime(),true);
  assert.equal(more.audits.some(row=>row.reason==='bulk'),true);
  assert.equal((await db.query("SELECT count(*)::int n FROM dashboard_weight_audits WHERE tenant_id='audit-limit'")).rows[0].n,101);
 });
 await t.test('LISTEN wakes account after committed notify, and unwatch/close stop delivery',async()=>{
  let wakes=0;const stop=events.watch('a',()=>wakes++);await events.connecting;const initial=wakes;
  await assert.rejects(db.transaction(async c=>{await core.event(c,'a','test','rolledback');throw new Error('rollback');}),/rollback/);
  await new Promise(resolve=>setTimeout(resolve,30));assert.equal(wakes,initial);
  await db.transaction(c=>core.event(c,'a','test','committed'));
  for(let i=0;i<30 && wakes===initial;i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(wakes,initial+1);stop();await db.transaction(c=>core.event(c,'a','test','unwatched'));await new Promise(resolve=>setTimeout(resolve,30));assert.equal(wakes,initial+1);
  await events.close();assert.equal(events.listeners.size,0);events.watch('a',()=>wakes++);assert.equal(events.listeners.size,0);
 });
});

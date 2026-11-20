import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';

test('review snapshot, replacement, concurrent decisions, rollback and independent reader',async t=>{
 assert.ok(process.env.XYUNO_ENDPOINT_DATA_SEED);
 assert.equal(process.env.XYUNO_SPLIT_ENDPOINTS,'1');
 const f=await endpointFixture(t,'review-release',{separateAdminDatabase:true,upstreamHandler:(req,res)=>{
  if(req.url!=='/api/bootstrap'||req.headers.authorization!=='Bearer mk-other-fixture')return false;
  res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({principal:{id:'tenant-b',role:'admin'}}));return true;
 }});
 const databaseName=async db=>(await db.query('SELECT current_database() db')).rows[0].db;
 assert.notEqual(await databaseName(f.db),await databaseName(f.adminServer.business.db));
 let work=await f.call('POST','/api/v1/works',{kind:'character',name:'审核版本1',content:{identity:'测试角色',opening:'你好'}});
 const first=await f.call('POST','/api/v1/publications',{work_id:work.id,visibility:'public'});
 const pub='/api/v1/publications/'+first.id;
 const read=(expected=200)=>f.call('GET','/api/v1/catalog/works/'+first.id+'/view',undefined,{actor:'bob',status:expected,route:'/api/v1/catalog/works/:id/view'});
 const edit=async name=>{work=await f.call('PATCH','/api/v1/works/'+work.id,{revision:work.revision,name},{route:'/api/v1/works/:id'});};
 const refresh=async()=>{const current=await f.call('GET',pub,undefined,{route:'/api/v1/publications/:id'});
  return f.call('PATCH',pub,{revision:current.revision,visibility:'public',refresh_content:true},{route:'/api/v1/publications/:id'});};
 const review=id=>f.call('GET','/admin/v1/product/reviews/'+id,undefined,{actor:'dealer',route:'/admin/v1/product/reviews/:id'});
 const decide=(id,status,opts={})=>f.call('POST','/admin/v1/product/reviews/'+id+'/decision',{status,age_rating:'general',reason:'验收'},{actor:'dealer',route:'/admin/v1/product/reviews/:id/decision',...opts});
 const counts=async id=>(await f.db.query("SELECT (SELECT count(*)::int FROM product_events WHERE resource_id=$1 AND kind='work_reviewed') events,(SELECT count(*)::int FROM product_operations WHERE resource_id=$1) audits",[id])).rows[0];
 const internalPath='/internal/v1/publication-reviews/'+first.review_id+'/decision';
 assert.equal((await fetch(f.base+internalPath)).status,404);
 assert.equal((await fetch(f.reviewPeer.origin+internalPath,{method:'POST'})).status,401);
 await decide(first.review_id,'approved',{actor:'mk-other-fixture',status:404,code:'not_found'});
 await decide(first.review_id,'approved',{actor:null,status:401,code:'unauthorized'});
 const queue=await f.call('GET','/admin/v1/product/reviews?q='+encodeURIComponent('审核版本1'),undefined,{actor:'dealer',route:'/admin/v1/product/reviews'});
 assert.ok(queue.items.some(item=>item.id===first.review_id));
 await read(404);
 await edit('审核版本2');
 assert.equal((await review(first.review_id)).snapshot.name,'审核版本1');
 await decide(first.review_id,'approved');
 const live=(await read()).publication;
 assert.equal(live.name,'审核版本1');
 const second=await refresh();await edit('审核版本3');const third=await refresh();
 assert.equal(second.id,first.id);assert.equal(third.id,first.id);
 assert.equal((await review(second.review_id)).status,'cancelled');
 await decide(second.review_id,'approved',{status:409,code:'already_decided'});
 assert.equal((await read()).publication.name,live.name);
 await decide(third.review_id,'rejected');
 assert.equal((await review(third.review_id)).status,'rejected');
 assert.equal((await read()).publication.name,live.name);
 const pending=await refresh(),rid=pending.review_id;
 const key=randomUUID();
 // Fail the final replay insert on this disposable admin transaction connection.
 const db=f.reviewClient.business.db,connect=db.connect.bind(db);let faults=0;
 db.connect=async()=>{const c=await connect();return new Proxy(c,{get(target,p){
  if(p!=='query')return Reflect.get(target,p);
  return (cmd,...args)=>{const sql=typeof cmd==='string'?cmd:cmd.text;
   if(!faults && /insert into "product_admin_requests"/i.test(sql)){faults++;return c.query('SELECT 1/0');}
   return c.query(cmd,...args);};
 }});};
 try{await decide(rid,'approved',{key,status:500});}finally{db.connect=connect;}
 assert.equal(faults,1);assert.equal((await review(rid)).status,'pending');
 const after=(await read()).publication;assert.equal(after.name,live.name);assert.equal(after.revision,live.revision);
 assert.deepEqual(await counts(rid),{events:0,audits:0});
 assert.equal((await f.db.query('SELECT count(*)::int n FROM product_admin_requests WHERE request_id=$1',[key])).rows[0].n,0);
 // Hold the publication lock until both authenticated requests are waiting in PostgreSQL.
 const lock=await f.db.connect();let responses;
 const post=async actor=>{
  const r=await fetch(f.adminBase+'/admin/v1/product/reviews/'+rid+'/decision',{method:'POST',headers:{Authorization:'Bearer '+f.token(actor),'Content-Type':'application/json','Idempotency-Key':actor==='dealer'?key:randomUUID()},body:JSON.stringify({status:'approved',age_rating:'general',reason:'验收'}),signal:AbortSignal.timeout(20000)});
  return {status:r.status,body:await r.json()};};
 try{
  await lock.query('BEGIN');await lock.query('SELECT id FROM shared_works WHERE id=$1 FOR UPDATE',[first.id]);
  responses=Promise.all(['root','dealer'].map(post));
  let waiting=0;
  for(let i=0;i<200 && waiting<2;i++){
   waiting=(await f.db.query("SELECT count(*)::int n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query ILIKE '%shared_works%' AND query ILIKE '%for update%'")).rows[0].n;
   if(waiting<2)await new Promise(r=>setTimeout(r,20));
  }
  assert.equal(waiting,2,'both operators reached the publication lock');
 }finally{await lock.query('ROLLBACK');lock.release();}
 const results=await responses;assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
 assert.equal(results.find(r=>r.status===409).body.code,'already_decided');
 assert.deepEqual(await counts(rid),{events:1,audits:1});
 assert.equal((await review(rid)).status,'approved');
 assert.equal(Number((await read()).publication.revision),Number(live.revision)+1);
 const followup=await refresh(), retryKey=randomUUID();
 // Suppress exactly the first successful response after the real transaction commits.
 let lost=0;
 function dropReply(req,res){
  if(req.headers['idempotency-key']===retryKey && !lost){
   const end=res.end;
   res.end=function(...args){if(res.statusCode!==200)return end.apply(this,args);lost++;return this;};
  }
 }
 f.reviewClient.internal.prependListener('request',dropReply);
 try{await decide(followup.review_id,'approved',{key:retryKey,status:504,code:'review_result_unknown'});}
 finally{f.reviewClient.internal.off('request',dropReply);}
 assert.equal(lost,1);
 const committed=(await read()).publication.revision;
 const replay=await decide(followup.review_id,'approved',{key:retryKey});
 assert.equal(replay.status,'approved');
 assert.equal((await read()).publication.revision,committed);
 assert.deepEqual(await counts(followup.review_id),{events:1,audits:1});
 assert.equal((await f.adminServer.business.db.query("SELECT to_regclass('webapp2.product_reviews') AS relation")).rows[0].relation,null);
 await f.adminServer.shutdown();
 assert.equal((await read()).publication.name,'审核版本3');
});

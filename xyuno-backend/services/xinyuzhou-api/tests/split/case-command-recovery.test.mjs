import test from 'node:test';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';

test('a decision lost before reaching Client stays unknown until its owner reconciles, including a trailing-slash route',async t=>{
 const f=await endpointFixture(t,'command-recovery',{caseArchive:true,createTestDatabase:localCaseDatabase,separateAdminDatabase:true,
  upstreamHandler(req,res){
   if(req.url!=='/api/admin-users/tenant-a'||req.headers.authorization!=='Bearer mk-root-fixture')return false;
   res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({id:'tenant-a',role:'admin',disabled:false}));return true;
  }});
 const client=f.reviewPeer.origin;let intercept=false;
 const proxy=createServer(async(req,res)=>{
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  if(intercept && req.headers['x-case-attempt']){intercept=false;return;} // request never reached Client
  const {host,connection,...headers}=req.headers;
  const r=await fetch(client+req.url,{method:req.method,headers,body:chunks.length?Buffer.concat(chunks):undefined});
  res.writeHead(r.status,{'Content-Type':'application/json'});res.end(Buffer.from(await r.arrayBuffer()));
 });
 proxy.listen(0,'127.0.0.1');await once(proxy,'listening');t.after(()=>{proxy.closeAllConnections();proxy.close();});
 f.reviewPeer.origin='http://127.0.0.1:'+proxy.address().port;f.reviewPeer.timeoutMs=350;
 const product=(method,path,body,options={})=>f.call(method,'/admin/v1/product/'+path,body,{actor:'root',...options});
 const flow=await product('POST','workflows',{tenant_id:'tenant-a',domain:'review',source:'publication',
   config:{name:'作品发布',reviewers:['tenant-a'],actions:['publish'],reasons:[],checks:[]}},{key:randomUUID()});
 await product('POST','workflows/'+flow.id+'/publish',{revision:flow.revision});
 const db=f.adminServer.business.db;
 const submit=async(name)=>{const work=await f.call('POST','/api/v1/works',{kind:'character',name,content:{identity:'角色',opening:'开场'}});return f.call('POST','/api/v1/publications',{work_id:work.id,visibility:'public'});};
 const order=async id=>(await db.query("SELECT id,revision,state FROM business_archive.work_orders WHERE domain='review' AND case_id=$1",[id])).rows[0];
 const waitStates=async(id)=> (await db.query('SELECT state FROM business_archive.case_decisions WHERE case_id=$1 ORDER BY id',[id])).rows.map(r=>r.state);
 const lose=async id=>{const o=await order(id);intercept=true;
  const result=await product('POST','work-orders/'+o.id+'/decide',{revision:o.revision,conclusion:'approved',age_rating:'general'},{actor:'dealer'});
  assert.equal(intercept,false,'the command was sent and dropped');return result;};
 const result=async(path,token=f.archivePeer.token)=>{const r=await fetch(f.archiveOrigin+'/internal/v1/case-results/'+path,{headers:{Authorization:'Bearer '+token}});
  return {status:r.status,body:await r.json()};};
 const a=(await submit('丢失回执')).review_id;
 const pending=(await result('review/'+a)).body.data;
 assert.equal(pending.work_order.state,'assigned');assert.equal(pending.work_order.conclusion,null);assert.equal(pending.result_confirmed,false);
 assert.equal((await lose(a)).state,'unknown');assert.deepEqual(await waitStates(a),['unknown']);
 // Client may read the outcome back, but an unconfirmed decision is never reported as final.
 const unknown=(await result('review/'+a)).body.data;
 assert.deepEqual([unknown.work_order.state,unknown.work_order.conclusion,unknown.result_confirmed,unknown.case_status],['unknown','approved',false,'pending']);
 assert.ok(!JSON.stringify(unknown).includes('tenant-a'),'reviewer identities stay in Business');
 // While the result is unconfirmed, the archive's direct decision route cannot start another decision.
 await f.call('POST','/admin/v1/product/reviews/'+a+'/decision',{status:'approved',age_rating:'general'},
  {actor:'dealer',key:randomUUID(),route:'/admin/v1/product/reviews/:id/decision',status:409,code:'case_decision_pending'});
 let o=await order(a);
 assert.equal((await product('POST','work-orders/'+o.id+'/reconcile',{revision:o.revision},{actor:'dealer'})).state,'completed');
 assert.deepEqual(await waitStates(a),['applied']);
 const done=(await result('review/'+a)).body.data;
 assert.deepEqual([done.work_order.state,done.work_order.conclusion,done.result_confirmed,done.case_status],['completed','approved',true,'approved']);
 assert.ok(Date.parse(done.work_order.decided_at));
 assert.equal((await result('review/'+a+'?attempt_id='+encodeURIComponent(done.attempt_id))).body.data.attempt_id,done.attempt_id);
 assert.deepEqual([(await result('review/missing')).status,(await result('review/missing')).body.code],[404,'case_not_found']);
 assert.deepEqual([(await result('bogus/'+a)).status,(await result('bogus/'+a)).body.code],[400,'invalid_domain']);
 assert.equal((await result('review/'+a,'x'.repeat(40))).status,401);
 const b=(await submit('路径兼容')).review_id;
 assert.equal((await lose(b)).state,'unknown');assert.deepEqual(await waitStates(b),['unknown']);
 o=await order(b);
 assert.equal((await product('POST','work-orders/'+o.id+'/reconcile/',{revision:o.revision},{actor:'dealer'})).state,'completed');
 assert.deepEqual(await waitStates(b),['applied']);
});

test('user deactivation removes archived reported post text from both stores and an older duplicate cannot restore it',async t=>{
 const f=await endpointFixture(t,'case-erasure',{caseArchive:true,createTestDatabase:localCaseDatabase,separateAdminDatabase:true});
 const bob=await f.account('bob');
 const relation=await f.call('POST','/api/v1/social/relations',{target_id:bob.account_id,kind:'friend_request'});
 await f.call('POST','/api/v1/social/friends/'+relation.id+'/accept',{}, {actor:'bob'});
 const post=await f.call('POST','/api/v1/social/posts',{text:'归档删除验收正文'});
 const report=await f.call('POST','/api/v1/reports',{target_type:'post',target_id:post.id,reason:'举报测试'},{actor:'bob'});
 const b=f.adminServer.business.db;
 const evidence=async(db,table)=>(await db.query('SELECT evidence FROM '+table+' WHERE domain=$1 AND case_id=$2',['report',report.id])).rows[0].evidence;
 const original=(await f.db.query(`SELECT 'case:'||o.version::text event_id,o.version::text,o.operation,o.domain,o.case_id,o.attempt_id,o.status,o.outcome,o.recorded_at,
   s.tenant_id,s.account_id,s.evidence,s.submitted_at FROM case_archive_outbox o JOIN case_archive_submissions s USING(domain,case_id,attempt_id)
   WHERE o.domain='report' AND o.case_id=$1 ORDER BY version LIMIT 1`,[report.id])).rows[0];
 assert.equal(original.evidence.target_evidence.text,'归档删除验收正文');
 await f.call('POST','/api/v1/account/deactivation',{confirmation:'DELETE'});
 for(const [db,table] of [[f.db,'case_archive_submissions'],[b,'business_archive.case_files']]){
  const value=await evidence(db,table);assert.equal(value.target_evidence.redacted,true);assert.ok(!('text' in value.target_evidence));assert.equal(value.reason,'举报测试');
 }
 const replay=await fetch(f.archiveOrigin+'/internal/v1/case-events',{method:'POST',headers:{Authorization:'Bearer '+f.archivePeer.token,'Content-Type':'application/json'},body:JSON.stringify(original)});
 assert.equal(replay.status,200);assert.equal((await evidence(b,'business_archive.case_files')).target_evidence.redacted,true);
});

test('moderation can sign the archived image after author deletion while the owner can no longer fetch it',async t=>{
 const {default:sharp}=await import('sharp');
 const f=await endpointFixture(t,'archive-material',{caseArchive:true,createTestDatabase:localCaseDatabase,separateAdminDatabase:true});
 const data=(await sharp({create:{height:4,width:4,channels:4,background:'#404080'}}).png().toBuffer()).toString('base64');
 const image=await f.call('POST','/api/v1/assets',{data});
 const work=await f.call('POST','/api/v1/works',{kind:'character',name:'存档图片',content:{identity:'角色',opening:'开场'}});
 // The pre-existing private publication legitimately retains its own material grants.
 // Add the image only to the review snapshot so deleting the draft clears its last normal grant.
 const pub=await f.call('POST','/api/v1/publications',{work_id:work.id,visibility:'private'});
 const edited=await f.call('PATCH','/api/v1/works/'+work.id,{revision:work.revision,content:{identity:'角色',opening:'开场',imageId:image.id}});
 const submitted=await f.call('PATCH','/api/v1/publications/'+pub.id,{revision:pub.revision,visibility:'public',refresh_content:true});
 const path='/admin/v1/product/reviews/'+submitted.review_id;
 // The fixture's tenant operator has no assignment on this work order.
 await f.call('GET',path,undefined,{actor:'dealer',status:404,code:'not_found'});
 const metadata=(await f.call('GET',path,undefined,{actor:'root'})).review_assets[image.id];
 assert.match(metadata.url,/^https:\/\/assets.invalid\//);
 await f.call('DELETE','/api/v1/works/'+work.id,{revision:edited.revision});
 await f.call('DELETE','/api/v1/assets/'+image.id,{});
 await f.call('GET','/api/v1/assets/'+image.id,undefined,{status:404,code:'asset_not_found'});
 const after=await f.call('GET',path,undefined,{actor:'root'});
 assert.equal(after.size_summary.source,'archived_snapshot');assert.equal(after.size_summary.referenced_asset_bytes,String(image.bytes));
 assert.equal(after.size_summary.source_revision,edited.revision);assert.equal(after.size_summary.completeness,'complete');
 assert.equal(after.status,'cancelled');assert.equal(after.review_assets[image.id].url,metadata.url);
 assert.ok(after.review_assets[image.id].expires_at>=Math.floor(Date.now()/1000));
 const archive=await f.call('GET',path+'/archive',undefined,{actor:'root'});
 assert.ok(archive.items[0].evidence.assets.some(a=>a.id===image.id));
 assert.ok(!JSON.stringify(archive.items[0].evidence.assets).includes('object_key'));
});

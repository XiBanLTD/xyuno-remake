import test from 'node:test';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';

test('lost decision before Client execution releases only a proven conflicting intent and accepts legacy slash aliases',async t=>{
 const f=await endpointFixture(t,'command-recovery',{caseArchive:true,createTestDatabase:localCaseDatabase,separateAdminDatabase:true});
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
 const submit=async(name)=>{const work=await f.call('POST','/api/v1/works',{kind:'character',name,content:{identity:'角色',opening:'开场'}});return f.call('POST','/api/v1/publications',{work_id:work.id,visibility:'public'});};
 const decision=(id,key,extra={},slash='')=>f.call('POST','/admin/v1/product/reviews/'+id+'/decision'+slash,{status:'approved',age_rating:'general'},
  {actor:'dealer',key,route:'/admin/v1/product/reviews/:id/decision',...extra});
 const waitStates=async(id)=> (await f.adminServer.business.db.query('SELECT state FROM business_archive.case_decisions WHERE case_id=$1 ORDER BY id',[id])).rows.map(r=>r.state);
 const a=(await submit('冲突回执')).review_id,key=randomUUID();
 intercept=true;await decision(a,key,{status:504,code:'review_result_unknown'});assert.deepEqual(await waitStates(a),['unknown']);
 await f.call('POST','/admin/v1/product/catalog',{name:'同键其他命令',kind:'credits',price:0,config:{credits:1}},{actor:'dealer',key});
 await decision(a,key,{status:409,code:'idempotency_conflict'});assert.deepEqual(await waitStates(a),['refused']);
 await decision(a,randomUUID());assert.deepEqual(await waitStates(a),['refused','applied']);
 const b=(await submit('路径兼容')).review_id,alias=randomUUID();
 intercept=true;await decision(b,alias,{status:504,code:'review_result_unknown'});assert.deepEqual(await waitStates(b),['unknown']);
 await decision(b,alias,{},'/');assert.deepEqual(await waitStates(b),['applied']);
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

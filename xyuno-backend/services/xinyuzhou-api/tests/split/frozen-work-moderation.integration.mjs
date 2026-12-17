import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import sharp from 'sharp';
import {randomUUID} from 'node:crypto';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';

test('work submission scans the frozen text and tenant-authorized images before manual review',async t=>{
 const calls=[];
 const audioCalls=[];
 const tenantToken=randomUUID(), otherToken=randomUUID();
 let mode='enforce';
 const policy=async tenant=>tenant==='tenant-a' && mode
  ? {version:'sample:'+mode,mode,timeout_ms:8000,requests_per_minute:100}
  : undefined;
 const detector={async check(input){
  calls.push(input);
  return {suggestion:'pass',risk_level:'R0',labels:[],request_id:'fixture-'+input.dataId};
 },async submitAudio(input){
  audioCalls.push(['submit',input.audioUrl]);
  return {taskId:'provider-task',result:{suggestion:'unconfirmed',risk_level:null,labels:[],request_id:'submission'}};
 },async audioResult(input){
  audioCalls.push(['poll',input.taskId]);
  return {suggestion:'pass',risk_level:'R0',labels:[],request_id:'result'};
 }};
 const f=await endpointFixture(t,'frozen-moderation',{caseArchive:true,separateAdminDatabase:true,
  createTestDatabase:localCaseDatabase,frozenModeration:{policy,detector},
  generationSubmissionTokens:{'tenant-a':tenantToken,'tenant-b':otherToken}});
 const business=f.adminServer.business.db;
 const admin=(method,path,body,options={})=>f.call(method,'/admin/v1/product/'+path,body,{actor:'root',...options});
 const flow=await admin('POST','workflows',{tenant_id:'tenant-a',domain:'review',source:'publication',
  config:{name:'发布',reviewers:['operator-root'],actions:['publish'],reasons:[],checks:[]}});
 await admin('POST','workflows/'+flow.id+'/publish',{revision:flow.revision});
 const data=(await sharp({create:{height:4,width:4,channels:4,background:'#404080'}}).png().toBuffer()).toString('base64');
 const image=await f.call('POST','/api/v1/assets',{data});
 const archivedScan=async id=>{
  for(let i=0;i<160;i++){
   const row=(await business.query('SELECT state,results FROM business_archive.frozen_moderation_jobs WHERE case_id=$1',[id])).rows[0];
   if(row?.state==='completed') return row;
   await delay(125);
  }
  assert.fail('frozen moderation did not finish');
 };
 const send=async(name,content,kind='character')=>{
  const work=await f.call('POST','/api/v1/works',{kind,name,content});
  const pub=await f.call('POST','/api/v1/publications',{work_id:work.id,visibility:'public'});
  const order=(await admin('GET','work-orders')).items.find(row=>row.case_id===pub.review_id);
  assert.ok(order);
  return {work,pub,order};
 };
 const first=await send('冻结角色',{identity:'冻结文字',opening:'开场',imageId:image.id});
 await f.call('PATCH','/api/v1/works/'+first.work.id,{revision:first.work.revision,name:'未送审编辑'});
 const scanned=await archivedScan(first.pub.review_id);
 assert.ok(scanned.results.every(row=>row.assessment.level==='R0'));
 assert.deepEqual(calls.map(call=>call.content.text).filter(Boolean),['冻结角色','冻结文字','开场']);
 assert.equal(calls.filter(call=>call.content.imageUrl).length,1);
 assert.match(calls.find(call=>call.content.imageUrl).content.imageUrl,/^https:\/\/assets\.invalid\//);
 const audit=(await business.query("SELECT content,raw,link_evidence FROM business_archive.security_audit_records WHERE raw->>'source'='frozen_work_moderation'")).rows;
 assert.equal(audit.length,4);
 assert.ok(audit.every(row=>row.content===null && row.link_evidence.attempt_id===first.pub.review_id));
 const approve=(order,options)=>admin('POST','work-orders/'+order.id+'/decide',{revision:order.revision,conclusion:'approved',age_rating:'general'},options);
 assert.equal((await approve(first.order)).state,'completed');
 assert.equal((await f.call('GET','/api/v1/catalog/works/'+first.pub.id+'/view',undefined,{actor:'bob'})).publication.name,'冻结角色');
 const sample={case_id:first.pub.review_id,attempt_id:first.pub.review_id,conclusion:'confirmed'};
 await admin('POST','security-audit/review-quality/spotchecks',sample);
 await admin('POST','security-audit/review-quality/spotchecks',sample);
 const firstQuality=await admin('GET','security-audit/review-quality');
 assert.deepEqual(firstQuality.sample_scope,
  {sampled:1,found:1,population:'公开作品人工抽检中有记录的样本',missing_findings_rate:1});
 const standard=firstQuality.queues.find(queue=>queue.queue==='standard');
 assert.equal(standard.confirmed,0);
 assert.equal(standard.approved,1);
 assert.equal(standard.agreed,1);
 const lateReview=await admin('GET','work-orders/'+first.order.id);
 const lateFile=(await business.query(`SELECT tenant_id,account_id,source_version::text,submitted_at::text
  FROM business_archive.case_files WHERE domain='review' AND case_id=$1`,[first.pub.review_id])).rows[0];
 const lateResponse=await fetch(f.archiveOrigin+'/internal/v1/case-events',{method:'POST',
  headers:{Authorization:'Bearer '+f.archivePeer.token,'Content-Type':'application/json'},
  body:JSON.stringify({event_id:'late-r4:'+randomUUID(),domain:'review',case_id:first.pub.review_id,attempt_id:first.pub.review_id,
   tenant_id:lateFile.tenant_id,account_id:lateFile.account_id,version:lateFile.source_version,status:'approved',
   submitted_at:lateFile.submitted_at,recorded_at:new Date().toISOString(),evidence:{},outcome:{},
   ai_evidence:{moderation:{schema_version:1,frozen_digest:lateReview.frozen_digest,policy_version:'sample:late',
    assessments:[{level:'R4',categories:['violence']}]}}}),
 });
 assert.equal(lateResponse.status,200);
 await admin('POST','security-audit/review-quality/spotchecks',sample,{status:404,code:'sample_not_eligible'});
 const second=await send('冻结故事',{introduction:'x'.repeat(2001),chapters:[{title:'章节',text:'正文'}]},'story');
 const partial=await archivedScan(second.pub.review_id);
 assert.ok(partial.results.some(row=>row.reason==='text_limit'));
 await approve(second.order,{status:409,code:'case_detection_pending'});
 assert.ok(calls.every(call=>!call.content.text || [...call.content.text].length<=2000));
 mode='observe';
 const shadow=await send('观察故事',{introduction:'y'.repeat(2001)},'story');
 await archivedScan(shadow.pub.review_id);
 assert.equal((await approve(shadow.order)).state,'completed');
 mode=undefined;
 const manual=await send('人工角色',{identity:'未启用检测'});
 assert.equal((await approve(manual.order)).state,'completed');
 assert.equal((await business.query('SELECT count(*)::int AS n FROM business_archive.frozen_moderation_jobs')).rows[0].n,3);

 mode='enforce';
 const delivery=await admin('POST','workflows',{tenant_id:'tenant-a',domain:'review',source:'generation',
  config:{name:'交付',reviewers:['operator-root'],actions:['release'],reasons:[],checks:[]}});
 await admin('POST','workflows/'+delivery.id+'/publish',{revision:delivery.revision});
 const generation=async(path,token,body,expected=200)=>{
  const response=await fetch(f.reviewPeer.origin+'/internal/v1/'+path,{method:'POST',
   headers:{authorization:'Bearer '+token,'content-type':'application/json','idempotency-key':randomUUID()},
   body:JSON.stringify(body)});
  const payload=await response.json();
  assert.equal(response.status,expected,JSON.stringify(payload));
  return payload.data;
 };
 const owner=(await f.account('alice')).account_id, other=(await f.account('carol')).account_id;
 await generation('generation-assets',tenantToken,{account_id:owner,data:'eA==',media_type:'audio/wav'},400);
 const wav=Buffer.alloc(44+1600);
 wav.write('RIFF',0);wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);
 wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
 wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);wav.writeUInt16LE(2,32);
 wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40);
 const staged=await generation('generation-assets',tenantToken,{account_id:owner,data:wav.toString('base64'),media_type:'audio/wav'});
 const handoff={tenant_id:'tenant-a',account_id:owner,source_id:'wav-sample',source_version:1,generated_audio:[staged.id]};
 await generation('generation-reviews',tenantToken,{...handoff,source_id:'duplicated-kind',generated_images:[staged.id]},400);
 await generation('generation-reviews',tenantToken,{...handoff,source_id:'bad-kind',generated_audio:[],generated_images:[staged.id]},400);
 await generation('generation-reviews',otherToken,{...handoff,account_id:other,tenant_id:'tenant-b'},400);
 const handover=await generation('generation-reviews',tenantToken,handoff);
 assert.deepEqual(await generation('generation-reviews',tenantToken,handoff),handover);
 const queued=(await admin('GET','work-orders')).items.find(row=>row.case_id===handover.id);
 assert.equal(queued.state,'assigned');
 await admin('POST','work-orders/'+queued.id+'/decide',{revision:queued.revision,conclusion:'approved'},
  {status:409,code:'case_detection_pending'});
 const review=await admin('GET','work-orders/'+queued.id);
 assert.equal(review.evidence.generated_audio[0],staged.id);
 assert.equal(review.review_assets[staged.id].mime,'audio/wav');
 assert.equal((await f.call('GET','/api/v1/me/generated-results')).items.length,0);
 assert.equal((await archivedScan(handover.id)).results[0].assessment.level,'R0');
 assert.equal(audioCalls.length,2);
 assert.match(audioCalls[0][1],/^https:\/\/assets\.invalid\/.*\.wav$/);
 assert.deepEqual(audioCalls[1],['poll','provider-task']);
 const done=await admin('POST','work-orders/'+queued.id+'/decide',{revision:queued.revision,conclusion:'approved'});
 assert.equal(done.state,'completed',done.error);
 assert.equal((await f.call('GET','/api/v1/me/generated-results')).items[0].audio[0].id,staged.id);
 assert.equal((await f.call('GET','/api/v1/me/generated-results',undefined,{actor:'bob'})).items.length,0);
 let receipt;
 for(let i=0;i<40&&!receipt;i++){
  receipt=(await business.query(`SELECT 1 FROM business_archive.moderation_outcome_evidence
    WHERE tenant_id='tenant-a' AND case_id=$1 AND attempt_id=$1 AND kind='exposure'`,[handover.id])).rows[0];
  if(!receipt) await delay(100);
 }
 assert.ok(receipt,'successful owner inbox response records actual delivery of the frozen round');
});

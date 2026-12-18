import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';

test('two SQL databases: publication archive, original version, cancellation, tenant scope and command recovery',async t=>{
 assert.equal(process.env.XYUNO_SPLIT_ENDPOINTS,'1','test needs the split server entrypoints');
 const f=await endpointFixture(t,'case-archive',{caseArchive:true,archiveTimeoutMs:500,separateAdminDatabase:true,secondAdminPeer:true,
   createTestDatabase:localCaseDatabase,upstreamHandler(req,res){
    let data;
    if(req.url==='/api/bootstrap'&&req.headers.authorization==='Bearer test-other-tenant')data={principal:{id:'other',tenant_id:'tenant-b',role:'admin'}};
    if(req.url==='/api/admin-users/tenant-a'&&req.headers.authorization==='Bearer mk-root-fixture')data={id:'tenant-a',role:'admin',disabled:false};
    if(!data)return false;
    res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(data));return true;
   }});
 f.reviewPeer.timeoutMs=500;
 const business=f.adminServer.business.db;
 const file=async id=>(await business.query('SELECT * FROM business_archive.case_files WHERE domain=$1 AND case_id=$2',['review',id])).rows[0];
 const admin=(method,path,body,options={})=>f.call(method,'/admin/v1/product/reviews/'+path,body,{actor:'dealer',...options});
 // Archived reviews are decided through their work order by the assigned reviewer (the dealer, id tenant-a).
 const product=(method,path,body,options={})=>f.call(method,'/admin/v1/product/'+path,body,{actor:'root',...options});
 const flow=await product('POST','workflows',{tenant_id:'tenant-a',domain:'review',source:'publication',
   config:{name:'作品发布',reviewers:['tenant-a'],actions:['publish'],reasons:[],checks:[]}},{key:randomUUID()});
 await product('POST','workflows/'+flow.id+'/publish',{revision:flow.revision});
 const order=async id=>(await business.query("SELECT id,revision,state FROM business_archive.work_orders WHERE domain='review' AND case_id=$1",[id])).rows[0];
 const decide=async(id,status,options={})=>{const o=await order(id);
  return product('POST','work-orders/'+o.id+'/decide',{revision:o.revision,conclusion:status,reason:'验收',age_rating:'general'},{actor:'dealer',...options});};
 const reconcile=async id=>{const o=await order(id);return product('POST','work-orders/'+o.id+'/reconcile',{revision:o.revision},{actor:'dealer'});};
 const work=await f.call('POST','/api/v1/works',{kind:'character',name:'送审作品一',content:{identity:'测试角色',opening:'你好'}});
 const pub=await f.call('POST','/api/v1/publications',{work_id:work.id,visibility:'public'});
 const submitKey=randomUUID(), extra=await f.call('POST','/api/v1/works',{kind:'character',name:'回执恢复',content:{identity:'角色',opening:'你好'}});
 const body={work_id:extra.id,visibility:'public'};let droppedSubmission=0;
 function loseArchiveAck(req,res){if(droppedSubmission||req.url!=='/internal/v1/case-events')return;const end=res.end;
  res.end=function(...args){if(res.statusCode!==200)return end.apply(this,args);droppedSubmission++;res.destroy();};}
 f.adminServer.internal.prependListener('request',loseArchiveAck);
 try{await f.call('POST','/api/v1/publications',body,{key:submitKey,status:504,code:'case_archive_result_unknown'});}
 finally{f.adminServer.internal.off('request',loseArchiveAck);}
 const restored=await f.call('POST','/api/v1/publications',body,{key:submitKey});
 assert.equal(droppedSubmission,1);assert.equal((await file(restored.review_id)).evidence.snapshot.name,'回执恢复');
 assert.equal((await f.db.query('SELECT count(*)::int n FROM product_reviews WHERE work_id=$1',[extra.id])).rows[0].n,1);
 const original=await file(pub.review_id);assert.equal(original.evidence.snapshot.name,'送审作品一');
 await f.call('PATCH','/api/v1/works/'+work.id,{revision:work.revision,name:'送审作品二'});
 const publicView=()=>f.call('GET','/api/v1/catalog/works/'+pub.id+'/view',undefined,{actor:'bob'});
 await admin('GET',pub.review_id+'/archive',undefined,{actor:'test-other-tenant',status:404});
 assert.equal((await decide(pub.review_id,'approved')).state,'completed');assert.equal((await publicView()).publication.name,'送审作品一');
 const refresh=async()=>{const path='/api/v1/publications/'+pub.id;const current=await f.call('GET',path);return f.call('PATCH',path,{revision:current.revision,visibility:'public',refresh_content:true});};
 const second=await refresh(),third=await refresh();
 assert.notEqual(second.review_id,third.review_id);assert.equal((await file(second.review_id)).status,'cancelled');
 // A cancelled round no longer has an assignable order.
 assert.equal((await order(second.review_id)).state,'superseded');
 await decide(second.review_id,'approved',{status:403,code:'permission_denied'});
 const key='work-order:'+(await order(third.review_id)).id;
 let lost=0;
 function loseConfirmed(req,res){if(lost||req.headers['idempotency-key']!==key||req.method!=='POST'||!req.url.endsWith('/decision'))return;
  const end=res.end;res.end=function(...args){if(res.statusCode!==200)return end.apply(this,args);lost++;return this;};}
 f.reviewClient.internal.prependListener('request',loseConfirmed);
 try {assert.equal((await decide(third.review_id,'rejected')).state,'unknown');} finally {f.reviewClient.internal.off('request',loseConfirmed);}
 assert.equal(lost,1);assert.equal((await reconcile(third.review_id)).state,'completed');assert.equal((await file(third.review_id)).status,'rejected');
 assert.equal((await publicView()).publication.name,'送审作品一');
 const rollback=await refresh(),rollbackKey='work-order:'+(await order(rollback.review_id)).id;
 const beforeRollback=(await publicView()).publication.revision;
 await f.db.query(`CREATE FUNCTION test_fail_archive_decision() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF NEW.request_id='${rollbackKey}' THEN RAISE EXCEPTION 'test failure after publication change'; END IF; RETURN NEW; END $$`);
 await f.db.query('CREATE TRIGGER test_fail_archive_decision BEFORE INSERT ON product_admin_requests FOR EACH ROW EXECUTE FUNCTION test_fail_archive_decision()');
 let failed;try{failed=await decide(rollback.review_id,'approved');}
 finally{await f.db.query('DROP TRIGGER test_fail_archive_decision ON product_admin_requests');}
 assert.equal((await file(rollback.review_id)).status,'pending');assert.equal((await publicView()).publication.revision,beforeRollback);
 assert.equal((await f.db.query("SELECT count(*)::int n FROM product_events WHERE resource_id=$1 AND kind='work_reviewed'",[rollback.review_id])).rows[0].n,0);
 assert.ok(['failed','unknown'].includes(failed.state),failed.state);
 assert.equal((await reconcile(rollback.review_id)).state,'completed');
 const fourth=await refresh();
 const fourthOrder=await order(fourth.review_id);
 const rawDecision=async()=>{
  const resp=await fetch(f.adminBase+'/admin/v1/product/work-orders/'+fourthOrder.id+'/decide',{method:'POST',headers:{Authorization:'Bearer '+f.token('dealer'),'Idempotency-Key':randomUUID(),'Content-Type':'application/json'},body:JSON.stringify({revision:fourthOrder.revision,conclusion:'approved',reason:'并发',age_rating:'general'})});
  return resp.status;
 };
 assert.deepEqual((await Promise.all([rawDecision(),rawDecision()])).sort(),[200,409]);
 assert.equal((await business.query("SELECT count(*)::int n FROM business_archive.case_decisions WHERE case_id=$1 AND state='applied'",[fourth.review_id])).rows[0].n,1);
 const published=(await publicView()).publication;
 assert.equal(published.name,'送审作品二');
 const live=(await file(fourth.review_id));
 const sendEvidence=async event=>{
  const response=await fetch(f.archiveOrigin+'/internal/v1/case-events',{method:'POST',
   headers:{Authorization:'Bearer '+f.archivePeer.token,'Content-Type':'application/json'},body:JSON.stringify(event)});
  return {status:response.status,code:(await response.json()).code};
 };
 const lateEvidence={
  event_id:'ai:'+fourth.review_id,domain:'review',case_id:fourth.review_id,attempt_id:fourth.review_id,
  version:String(BigInt(live.source_version)+1n),tenant_id:live.tenant_id,account_id:live.account_id,
  status:'rejected',outcome:{reason:'AI suggestion'},
  evidence:{snapshot:{name:'Do not replace frozen snapshot'}},submitted_at:live.submitted_at,
  recorded_at:new Date().toISOString(),ai_evidence:{audit_id:'test-audit-finding',suggestion:'rejected'}
 };
 assert.deepEqual(await sendEvidence({...lateEvidence,attempt_id:'missing-attempt'}),{status:503,code:'case_archive_not_ready'});
 assert.deepEqual(await sendEvidence({...lateEvidence,tenant_id:'tenant-b'}),{status:409,code:'archive_identity_conflict'});
 assert.deepEqual(await sendEvidence({...lateEvidence,account_id:'unrelated-account'}),{status:409,code:'archive_identity_conflict'});
 assert.deepEqual(await sendEvidence({...lateEvidence,operation:'reserved-human-decision'}),{status:400,code:'invalid_case_event'});
 assert.deepEqual(await Promise.all([sendEvidence(lateEvidence),sendEvidence(lateEvidence)]),
  [{status:200,code:'ok'},{status:200,code:'ok'}]);
 assert.deepEqual(await sendEvidence({...lateEvidence,ai_evidence:{suggestion:'approved'}}),{status:409,code:'archive_event_conflict'});
 const oldRound=await file(second.review_id);
 const oldEvidence={...lateEvidence,event_id:'ai:'+second.review_id,case_id:second.review_id,attempt_id:second.review_id,
  version:oldRound.source_version,ai_evidence:{audit_id:'older-finding',suggestion:'approved'}};
 assert.deepEqual(await sendEvidence(oldEvidence),{status:200,code:'ok'});
 const workOrderDetail=await product('GET','work-orders/'+fourthOrder.id,undefined,{actor:'dealer'});
 assert.equal(workOrderDetail.conclusion,'approved');
 assert.deepEqual(workOrderDetail.ai_evidence,
  [{event_id:lateEvidence.event_id,recorded_at:lateEvidence.recorded_at,evidence:lateEvidence.ai_evidence}]);
 await product('GET','work-orders/'+fourthOrder.id,undefined,{actor:'test-other-tenant',status:404});
 assert.deepEqual(await file(fourth.review_id),live);
 assert.equal(oldRound.status,'cancelled');
 assert.deepEqual(await file(second.review_id),oldRound);
 assert.deepEqual((await publicView()).publication,published);
 const pending = await refresh();
 const pendingFile = await file(pending.review_id);
 const pendingOrder = await order(pending.review_id);
 const pendingPath = 'work-orders/'+pendingOrder.id;
 const {frozen_digest} = await product('GET',pendingPath,undefined,{actor:'dealer'});
 const routingEvent = (identity, digest, assessments) => ({
  ...lateEvidence, event_id:'route:'+randomUUID(), case_id:identity.case_id, attempt_id:identity.attempt_id,
  version:String(identity.source_version), ai_evidence:{moderation:{
   schema_version:1, frozen_digest:digest, policy_version:'test-c14', assessments,
  }},
 });
 const r0 = {level:'R0',categories:[]};
 const r4 = {level:'R4',categories:['minor','violence']};
 assert.deepEqual(await sendEvidence(routingEvent(pendingFile,'0'.repeat(64),[r4])),
  {status:409,code:'case_frozen_digest_conflict'});
 assert.deepEqual(await sendEvidence(routingEvent(pendingFile,frozen_digest,[r0,null])),
  {status:200,code:'ok'});
 assert.ok((await product('GET','work-orders?queue=await_detection',undefined,{actor:'dealer'}))
  .items.some(item=>item.id===pendingOrder.id));
 await decide(pending.review_id,'approved',{status:409,code:'case_detection_pending'});
 assert.equal((await product('GET',pendingPath,undefined,{actor:'dealer'})).ai_evidence[0].routing.coverage,'partial');
 assert.deepEqual(await sendEvidence(routingEvent(pendingFile,frozen_digest,[{level:'R2',categories:['political']},r0])),
  {status:200,code:'ok'});
 assert.ok((await product('GET','work-orders?queue=focused',undefined,{actor:'dealer'}))
  .items.some(item=>item.id===pendingOrder.id));
 assert.deepEqual(await sendEvidence(routingEvent(pendingFile,frozen_digest,[{level:'R3',categories:['violence']},r0])),
  {status:200,code:'ok'});
 assert.deepEqual(await sendEvidence(routingEvent(pendingFile,frozen_digest,[r0,r0])),
  {status:200,code:'ok'});
 assert.ok((await product('GET','work-orders?queue=priority',undefined,{actor:'dealer'}))
  .items.some(item=>item.id===pendingOrder.id));
 assert.equal((await file(pending.review_id)).status,'pending');
 assert.equal((await decide(pending.review_id,'approved')).state,'completed');
 const restricted = await refresh();
 const restrictedFile = await file(restricted.review_id);
 const restrictedOrder = await order(restricted.review_id);
 const restrictedPath = 'work-orders/'+restrictedOrder.id;
 const restrictedDigest = (await product('GET',restrictedPath,undefined,{actor:'dealer'})).frozen_digest;
 const seriousEvent = routingEvent(restrictedFile,restrictedDigest,[r4,null]);
 const lateSeriousEvent = routingEvent(pendingFile,frozen_digest,[r4]);
 for (const result of await Promise.all([
  sendEvidence(seriousEvent),sendEvidence(seriousEvent),
  sendEvidence(routingEvent(restrictedFile,restrictedDigest,[r4])),
  sendEvidence(lateSeriousEvent),
 ])) assert.deepEqual(result,{status:200,code:'ok'});
 assert.deepEqual(await sendEvidence(routingEvent(restrictedFile,restrictedDigest,[r0,r0])),
  {status:200,code:'ok'});
 await admin('GET',restricted.review_id,undefined,{status:404});
 await admin('GET',restricted.review_id+'/archive',undefined,{status:404});
 await product('GET',restrictedPath,undefined,{actor:'dealer',status:404});
 await product('GET',restrictedPath,undefined,{actor:'root',status:404});
 await decide(restricted.review_id,'approved',{status:404});
 assert.ok(!(await product('GET','work-orders?source=publication&queue=team',undefined,{actor:'dealer'}))
  .items.some(item=>item.id===restrictedOrder.id));
 const incidents=(await business.query(`SELECT r.id, r.state, a.raw->>'attempt_id' attempt_id, a.content
   FROM business_archive.risk_reviews r JOIN business_archive.security_audit_records a ON a.id=r.audit_record_id
   WHERE r.direction='card' ORDER BY a.raw->>'attempt_id'`)).rows;
 assert.equal(incidents.length,2);
 assert.deepEqual(new Set(incidents.map(item=>item.attempt_id)),new Set([restricted.review_id,pending.review_id]));
 assert.ok(incidents.every(item=>item.state==='pending' && item.content===null));
 const incident = incidents.find(item=>item.attempt_id===restricted.review_id);
 const specializedPath = 'security-audit/risk-reviews/'+incident.id;
 await product('GET',specializedPath,undefined,{actor:'dealer',status:403});
 const specialized = await product('GET',specializedPath);
 assert.equal(specialized.evidence.case_id,restricted.review_id);
 assert.equal(specialized.evidence.attempt_id,restricted.review_id);
 assert.equal(specialized.evidence.coverage,'partial');
 const dismissed = await product('POST',specializedPath+'/decision',{
  revision:specialized.revision,conclusion:'dismissed',reason:'复核记录',
 });
 assert.equal(dismissed.state,'dismissed');
 const wrongTicket=await f.call('POST','/api/v1/support/tickets',{subject:'不同账号',text:'核对请求'},{actor:'bob'});
 await product('POST',specializedPath+'/appeal',{revision:dismissed.revision,support_case_id:wrongTicket.id},{status:404});
 const support=await f.call('POST','/api/v1/support/tickets',{subject:'审核申诉',text:'请复核本轮'});
 const appeal={revision:dismissed.revision,support_case_id:support.id};
 await product('POST',specializedPath+'/appeal',appeal,{actor:'dealer',status:403});
 const reopened=await product('POST',specializedPath+'/appeal',appeal);
 assert.equal(reopened.state,'pending');
 assert.equal(reopened.appeals[0].prior_decision.state,'dismissed');
 assert.equal((await product('POST',specializedPath+'/appeal',appeal)).revision,reopened.revision);
 await product('POST',specializedPath+'/decision',{
  revision:dismissed.revision,conclusion:'confirmed',reason:'过期的决定',
 },{status:409,code:'revision_conflict'});
 await product('GET',restrictedPath,undefined,{actor:'root',status:404});
 assert.equal((await file(restricted.review_id)).status,'pending');
 assert.equal((await file(pending.review_id)).status,'approved');
 assert.equal((await order(pending.review_id)).state,'completed');
 const alertPath='security-audit/alerts';
 const prefetch=(await product('GET',alertPath)).items;
 assert.equal(prefetch.filter(a=>a.kind==='r4_exposure').length,0,'approval did not evidence a returned response');
 assert.equal((await publicView()).publication.name,'送审作品二');
 let alert;
 for(let i=0;i<40&&!alert;i++){
  alert=(await product('GET',alertPath)).items.find(row=>row.kind==='r4_exposure');
  if(!alert) await new Promise(resolve=>setTimeout(resolve,100));
 }
 assert.ok(alert,'successful work view records a durable exposure receipt');
 assert.equal(alert.count,1);
 assert.equal(alert.risk_review_id,incidents.find(item=>item.attempt_id===pending.review_id).id);
 await product('GET',alertPath+'/'+alert.id,undefined,{actor:'dealer',status:403});
 const claimed=await product('POST',alertPath+'/'+alert.id+'/claim',{revision:alert.revision});
 await product('POST',alertPath+'/'+alert.id+'/claim',{revision:alert.revision},{status:409});
 await product('POST',alertPath+'/'+alert.id+'/close',{revision:claimed.revision,reason:'专审已处理'});
 assert.equal((await product('GET',alertPath+'/'+alert.id)).status,'closed');
 const quality=await product('GET','security-audit/review-quality');
 assert.equal(quality.queues.length,4);
 assert.ok(quality.queues.some(q=>q.queue==='restricted'&&q.pending>=1));
 assert.equal(quality.sample_scope.sampled,0);
 await product('POST','security-audit/review-quality/spotchecks',{
  case_id:pending.review_id,attempt_id:pending.review_id,conclusion:'confirmed',
 },{status:404,code:'sample_not_eligible'});
 const {PgModerationOperations}=await import('../../src/data/security-audit/operations.js');
 const outageStore=new PgModerationOperations(business);
 const fixed=Math.floor(Date.now()/300000)*300000;
 for(const [i,delta] of [5,45,85].entries()) {
  await business.query(`INSERT INTO business_archive.security_audit_records
    (id,detection_request_id,service_code,request_time,raw,tenant_id)
    VALUES($1,$1,'query_security_check_pro',$2,$3,'tenant-a')`,
   ['outage-fixture-'+i,new Date(fixed-300000+delta*1000).toISOString(),{
    source:'realtime_guardrail',mode:'enforce',moderation_disposition:'unconfirmed',
    failure_reason:'moderation_timeout',model_id:'route-model',direction:'input',request_id:'failure-'+i,
   }]);
 }
 await outageStore.scanOutages(5,3,60);
 await outageStore.scanOutages(5,3,60);
 const outage=(await product('GET',alertPath)).items.filter(row=>row.kind==='guardrail_unavailable');
 assert.equal(outage.length,1);
 assert.equal(outage[0].count,3);
 // In-app subscriptions: R4 by default; level and kind filters apply; read marks move forward only.
 assert.deepEqual(await product('GET','security-audit/alert-subscription'),{kinds:['r4_exposure','guardrail_bypass','guardrail_unavailable'],levels:['R4'],defaulted:true});
 await product('GET','security-audit/alert-subscription',undefined,{actor:'dealer',status:403});
 const notices=async()=>product('GET','security-audit/alert-notices');
 const wanted=(await product('GET',alertPath)).items.filter(row=>row.status!=='closed'&&row.level==='R4');
 let inbox=await notices();
 assert.deepEqual(inbox.items.map(row=>row.id),wanted.map(row=>row.id));
 assert.equal(inbox.unread_count,wanted.length);
 const saved=await product('POST','security-audit/alert-subscription',{kinds:['guardrail_unavailable'],levels:['R3','R4']});
 assert.deepEqual(saved,{kinds:['guardrail_unavailable'],levels:['R3','R4'],defaulted:false});
 inbox=await notices();
 assert.ok(inbox.items.length>=1 && inbox.items.every(row=>row.kind==='guardrail_unavailable'&&row.read===false));
 await product('POST','security-audit/alert-subscription',{kinds:['bogus'],levels:[]},{status:400,code:'invalid_subscription'});
 await product('POST','security-audit/alert-notices/read',{before:inbox.items[0].last_at});
 inbox=await notices();
 assert.equal(inbox.unread_count,0);assert.ok(inbox.items.every(row=>row.read));
 await product('POST','security-audit/alert-notices/read',{before:'2000-01-01T00:00:00Z'});
 assert.equal((await notices()).unread_count,0,'An older mark never resurfaces read alerts');
 await product('POST','security-audit/alert-notices/read',{before:'yesterday'},{status:400,code:'invalid_field'});
 await f.reviewClient.shutdown();
 const archive=await admin('GET',fourth.review_id+'/archive');assert.ok(archive);
 assert.deepEqual((await file(fourth.review_id)).evidence,live.evidence);
});

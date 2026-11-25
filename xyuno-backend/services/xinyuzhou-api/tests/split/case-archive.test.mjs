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
 assert.equal((await publicView()).publication.name,'送审作品二');
 const live=(await file(fourth.review_id));
 await f.reviewClient.shutdown();
 const archive=await admin('GET',fourth.review_id+'/archive');assert.ok(archive);
 assert.deepEqual((await file(fourth.review_id)).evidence,live.evidence);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';

test('two SQL databases: publication archive, original version, cancellation, tenant scope and command recovery',async t=>{
 assert.equal(process.env.XYUNO_SPLIT_ENDPOINTS,'1','test needs the split server entrypoints');
 const f=await endpointFixture(t,'case-archive',{caseArchive:true,archiveTimeoutMs:500,separateAdminDatabase:true,secondAdminPeer:true,
   createTestDatabase:localCaseDatabase,upstreamHandler(req,res){
    if(req.url!='/api/bootstrap'||req.headers.authorization!=='Bearer test-other-tenant')return false;
    res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({principal:{id:'other',tenant_id:'tenant-b',role:'admin'}}));return true;
   }});
 f.reviewPeer.timeoutMs=500;
 const business=f.adminServer.business.db;
 const file=async id=>(await business.query('SELECT * FROM business_archive.case_files WHERE domain=$1 AND case_id=$2',['review',id])).rows[0];
 const admin=(method,path,body,options={})=>f.call(method,'/admin/v1/product/reviews/'+path,body,{actor:'dealer',...options});
 const decide=(id,status,options={})=>admin('POST',id+'/decision',{status,reason:'验收',age_rating:'general'},options);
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
 await decide(pub.review_id,'approved');assert.equal((await publicView()).publication.name,'送审作品一');
 const refresh=async()=>{const path='/api/v1/publications/'+pub.id;const current=await f.call('GET',path);return f.call('PATCH',path,{revision:current.revision,visibility:'public',refresh_content:true});};
 const second=await refresh(),third=await refresh();
 assert.notEqual(second.review_id,third.review_id);assert.equal((await file(second.review_id)).status,'cancelled');
 await decide(second.review_id,'approved',{status:409});
 const key=randomUUID();
 let lost=0;
 function loseConfirmed(req,res){if(lost||req.headers['idempotency-key']!==key||req.method!=='POST'||!req.url.endsWith('/decision'))return;
  const end=res.end;res.end=function(...args){if(res.statusCode!==200)return end.apply(this,args);lost++;return this;};}
 f.reviewClient.internal.prependListener('request',loseConfirmed);
 try {await decide(third.review_id,'rejected',{key,status:504,code:'review_result_unknown'});} finally {f.reviewClient.internal.off('request',loseConfirmed);}
 assert.equal(lost,1);await decide(third.review_id,'rejected',{key});assert.equal((await file(third.review_id)).status,'rejected');
 assert.equal((await publicView()).publication.name,'送审作品一');
 const rollback=await refresh(),rollbackKey=randomUUID();
 const beforeRollback=(await publicView()).publication.revision;
 await f.db.query(`CREATE FUNCTION test_fail_archive_decision() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF NEW.request_id='${rollbackKey}' THEN RAISE EXCEPTION 'test failure after publication change'; END IF; RETURN NEW; END $$`);
 await f.db.query('CREATE TRIGGER test_fail_archive_decision BEFORE INSERT ON product_admin_requests FOR EACH ROW EXECUTE FUNCTION test_fail_archive_decision()');
 try{await decide(rollback.review_id,'approved',{key:rollbackKey,status:500});}
 finally{await f.db.query('DROP TRIGGER test_fail_archive_decision ON product_admin_requests');}
 assert.equal((await file(rollback.review_id)).status,'pending');assert.equal((await publicView()).publication.revision,beforeRollback);
 assert.equal((await f.db.query("SELECT count(*)::int n FROM product_events WHERE resource_id=$1 AND kind='work_reviewed'",[rollback.review_id])).rows[0].n,0);
 await decide(rollback.review_id,'approved',{key:rollbackKey});
 const fourth=await refresh();
 const rawDecision=async actor=>{
  const resp=await fetch(f.adminBase+'/admin/v1/product/reviews/'+fourth.review_id+'/decision',{method:'POST',headers:{Authorization:'Bearer '+f.token(actor),'Idempotency-Key':randomUUID(),'Content-Type':'application/json'},body:JSON.stringify({status:'approved',reason:'并发',age_rating:'general'})});
  return resp.status;
 };
 assert.deepEqual((await Promise.all(['root','dealer'].map(rawDecision))).sort(),[200,409]);
 assert.equal((await business.query("SELECT count(*)::int n FROM business_archive.case_decisions WHERE case_id=$1 AND state='applied'",[fourth.review_id])).rows[0].n,1);
 assert.equal((await publicView()).publication.name,'送审作品二');
 const live=(await file(fourth.review_id));
 await f.reviewClient.shutdown();
 const archive=await admin('GET',fourth.review_id+'/archive');assert.ok(archive);
 assert.deepEqual((await file(fourth.review_id)).evidence,live.evidence);
});

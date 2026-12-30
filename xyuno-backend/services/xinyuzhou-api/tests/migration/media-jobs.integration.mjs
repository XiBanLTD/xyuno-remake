import test from 'node:test';
import assert from 'node:assert/strict';
import {adminFixture} from '../helpers/admin-operations-fixture.mjs';
import {PgMediaJobsRepository} from '../../src/data/repositories/media-jobs.js';
import {MediaJobs,MEDIA_ACTIVE_LIMIT} from '../../src/business/media/jobs.js';
// Batch 6 (C7): an image made in a conversation is registered once per key, made by a worker in phases that are recorded before the next
// begins, never asked of the provider twice, staged privately and sent to review; the player sees nothing of it before review approves.
const account={id:'alice',tenant_id:'tenant',credential:'sk-alice',grants:['chat:text','history:write']};
const ASSET=n=>'asset_'+String(n).padStart(8,'0')+'-0000-0000-0000-000000000000';
const failure=code=>Object.assign(new Error(code),{code});
async function setup(t,schema,{provider=true,services={}}={}){
 const f=await adminFixture(t,{schema});
 await f.db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('alice','tenant','alice-device'),('bob','tenant','bob-device')");
 for(const [id,owner] of [['conv','alice'],['bobs','bob']])await f.db.query("INSERT INTO conversations(id,account_id,title,kind,work_snapshot,persona_snapshot,configuration_id) VALUES($1,$2,'会话','character','{\"kind\":\"character\",\"name\":\"角色\",\"content\":{}}','{}','test')",[id,owner]);
 const log={checks:[],staged:[],submitted:[],generated:[],downloads:0};
 const stub={mode:'ok',download:'ok',review:'ok',check:'ok',auth:'ok'};
 const visual=provider?{
  async generate(request){log.generated.push(request);
   if(stub.mode==='not_sent')throw Object.assign(failure('provider_rejected'),{details:{outcome:'not_sent'}});
   if(stub.mode==='confirmed')throw Object.assign(failure('provider_refused'),{details:{outcome:'confirmed'}});
   if(stub.mode==='unknown')throw failure('provider_timeout');
   if(stub.mode==='empty')return {};
   return {url:'https://results.invalid/'+request.requestId+'.png'};},
  async download(url){log.downloads++;
   if(stub.download==='transient')throw Object.assign(failure('media_download_failed'),{status:502});
   if(stub.download==='invalid')throw Object.assign(failure('invalid_image'),{status:422});
   return Buffer.from('image-bytes');},
 }:undefined;
 const base={
  model:async()=>'img-model',
  checkPrompt:async(acct,model,text,options)=>{log.checks.push({model,text,options});if(stub.check==='deny')throw Object.assign(failure('inference_moderation_unconfirmed'),{message:'内容安全检查未通过'});},
  reference:async (acct,id)=>'https://objects.invalid/'+id,
  stage:async(acct,key,bytes)=>{if(!log.staged.some(item=>item.key===key))log.staged.push({key,bytes:bytes.length});return {id:ASSET(1)};},
  submitForReview:async(acct,input)=>{if(stub.review==='down')throw Object.assign(failure('case_archive_unavailable'),{status:503});log.submitted.push(input);return {id:'gen_'+'a'.repeat(64)};},
  sign:async key=>'https://signed.invalid/'+key,
  authenticate:async sealed=>{if(stub.auth==='revoked'||sealed!=='sealed:sk-alice')throw failure('unauthorized');return account;},
  seal:value=>'sealed:'+value,...services,
 };
 const repository=new PgMediaJobsRepository(f.db);
 const media=new MediaJobs({repository,transaction:run=>f.db.transaction(client=>run(new PgMediaJobsRepository(client)))},base,visual);
 let n=0;
 const create=(body={},who=account,conversation='conv',key='media-key-'+(++n))=>media.create(who,conversation,{operation:'image.generate',prompt:'一只猫',...body},key);
 const run=async()=>{const rows=await repository.claim(media.owner,10,120);for(const row of rows)await media.process(row);return rows.length;};
 const row=id=>f.one('SELECT * FROM conversation_media_jobs WHERE id=$1',[id]);
 const review=async(job,status)=>{
  const current=await row(job.id);
  await f.db.query("INSERT INTO assets(id,account_id,object_key,status,width,height,bytes) VALUES($1,'alice','webapp2-assets/'||$1||'.webp','ready',64,64,100) ON CONFLICT DO NOTHING",[ASSET(1)]);
  await f.db.query("INSERT INTO generation_reviews(id,account_id,source_id,source_version,generated_images,status) VALUES($1,'alice',$2,1,ARRAY[$3],$4) ON CONFLICT(id) DO UPDATE SET status=$4",[current.review_id,'media:'+job.id,ASSET(1),status]);
 };
 return {...f,media,repository,create,run,row,review,log,stub,visual};
}
test('a request is checked before it is registered: operation, prompt, references, key, provider, model, conversation',async t=>{
 const f=await setup(t,'media_create');
 const bad=(body,code,who,conversation,key)=>assert.rejects(f.create(body,who,conversation,key),{code});
 await bad({operation:'video.fromText'},'video_unavailable');
 await bad({operation:'video.fromImages',asset_ids:[ASSET(1)]},'video_unavailable');
 await bad({operation:'image.remix'},'unsupported_operation');
 await bad({prompt:'  '},'invalid_field');
 await bad({prompt:'长'.repeat(2001)},'invalid_field');
 await bad({extra:1},'unknown_field');
 await bad({asset_ids:[ASSET(1)]},'invalid_reference');
 await bad({operation:'image.edit'},'invalid_reference');
 await bad({operation:'image.edit',asset_ids:[ASSET(1),ASSET(2),ASSET(3),ASSET(4)]},'invalid_reference');
 await bad({operation:'image.edit',asset_ids:[ASSET(1),ASSET(1)]},'invalid_reference');
 await bad({operation:'image.edit',asset_ids:['../etc']},'invalid_reference');
 await bad({},'idempotency_key_required',account,'conv','short');
 await bad({},'permission_denied',{...account,grants:['history:write']});
 await bad({},'not_found',account,'bobs');
 await bad({},'not_found',account,'nothing');
 assert.equal(await f.count('SELECT count(*) n FROM conversation_media_jobs'),0);
 const unavailable=await setup(t,'media_unavailable',{provider:false});
 await assert.rejects(unavailable.create(),{code:'media_generation_unavailable'});
 const noModel=await setup(t,'media_no_model',{services:{model:async()=>null}});
 await assert.rejects(noModel.create(),{code:'purpose_unavailable'},'without an image model in the snapshot nothing is made');
 assert.equal(await noModel.count('SELECT count(*) n FROM conversation_media_jobs'),0);
});
test('a key registers one job; the same request replays it, a different one under the key conflicts; three unfinished at a time',async t=>{
 const f=await setup(t,'media_idempotency');
 const first=await f.create({},account,'conv','media-key-same');
 assert.deepEqual([first.status,first.operation,first.prompt,first.conversation_id],['queued','image.generate','一只猫','conv']);
 assert.deepEqual(await f.create({},account,'conv','media-key-same'),first);
 await assert.rejects(f.create({prompt:'一只狗'},account,'conv','media-key-same'),{code:'idempotency_conflict'});
 await assert.rejects(f.create({},account,'bobs','media-key-same'),{code:'idempotency_conflict'},'the key is bound to the conversation it was first used in');
 const [x,y]=await Promise.all([f.create({},account,'conv','media-race-key-1'),f.create({},account,'conv','media-race-key-1')]);
 assert.equal(x.id,y.id,'two requests with one key at once register one job');
 assert.equal(await f.count('SELECT count(*) n FROM conversation_media_jobs'),2);
 assert.equal((await f.row(first.id)).credential,'sealed:sk-alice','the job holds the player\'s sealed credential, as a task does');
 await f.create();
 assert.equal(await f.count("SELECT count(*) n FROM conversation_media_jobs WHERE phase='queued'"),MEDIA_ACTIVE_LIMIT);
 await assert.rejects(f.create(),{code:'media_busy'});
});
test('a worker makes the image, stages it, sends it to review, and the player sees nothing until review approves it',async t=>{
 const f=await setup(t,'media_flow');
 const job=await f.create({operation:'image.edit',asset_ids:[ASSET(7)]});
 assert.equal(await f.run(),1);
 const done=await f.row(job.id);
 assert.deepEqual([done.phase,done.asset_id,done.review_id,done.credential],['in_review',ASSET(1),'gen_'+'a'.repeat(64),null],'a finished job drops its credential');
 assert.deepEqual(f.log.checks.map(item=>[item.model,item.text,item.options.requestId]),[['img-model','一只猫','media:'+job.id]],'the prompt goes through the guardrail first');
 assert.equal(f.log.generated.length,1);
 assert.deepEqual([f.log.generated[0].requestId,f.log.generated[0].model,f.log.generated[0].references],[job.id,'img-model',['https://objects.invalid/'+ASSET(7)]],'a fixed request key per job, the player\'s own reference as an address');
 assert.deepEqual(f.log.submitted,[{source:'media:'+job.id,prompt:'一只猫',references:[ASSET(7)],asset:ASSET(1)}]);
 const seen=async()=>f.media.get(account,'conv',job.id);
 // Before approval: in review, and nothing about the result is shown.
 await f.review(job,'pending');
 const pending=await seen();
 assert.equal(pending.status,'in_review');
 assert.deepEqual(Object.keys(pending).sort(),['conversation_id','created_at','id','operation','prompt','status']);
 for(const value of [ASSET(1),'results.invalid','gen_aaaa','signed.invalid'])assert.ok(!JSON.stringify(pending).includes(value),'nothing of the result before approval: '+value);
 assert.ok(!JSON.stringify(await f.media.list(account,'conv')).includes(ASSET(1)));
 await f.review(job,'rejected');
 const rejected=await seen();
 assert.deepEqual([rejected.status,rejected.error.code,'image' in rejected],['rejected','review_rejected',false]);
 await f.review(job,'cancelled');
 assert.equal((await seen()).status,'cancelled');
 await f.review(job,'approved');
 const approved=await seen();
 assert.deepEqual([approved.status,approved.image.id,approved.image.url],['succeeded',ASSET(1),'https://signed.invalid/webapp2-assets/'+ASSET(1)+'.webp']);
 assert.deepEqual((await f.media.list(account,'conv')).items.map(item=>item.status),['succeeded']);
 await assert.rejects(f.media.get({...account,id:'bob'},'conv',job.id),{code:'not_found'},'another account cannot read it');
 await assert.rejects(f.media.get(account,'bobs',job.id),{code:'not_found'});
});
test('a worker that died while asking the provider leaves an unknown job that is never submitted again',async t=>{
 const f=await setup(t,'media_unknown');
 const job=await f.create();
 const [claimed]=await f.repository.claim(f.media.owner,1,120);
 assert.equal(claimed.id,job.id);
 assert.deepEqual(await f.repository.claim(f.media.owner,1,120),[],'a live claim is not taken twice');
 assert.equal(await f.repository.begin(job.id,f.media.owner),true,'the moment before the provider is asked');
 await f.db.query("UPDATE conversation_media_jobs SET lease_until=now()-interval '1 second' WHERE id=$1",[job.id]);
 assert.equal(await f.run(),1);
 const row=await f.row(job.id);
 assert.deepEqual([row.phase,row.error_code,row.credential],['unknown','submission_unknown',null]);
 assert.equal(f.log.generated.length,0,'the provider was not asked again');
 assert.equal(await f.run(),0,'and an unknown job is not picked up again');
 assert.equal((await f.media.get(account,'conv',job.id)).status,'unknown');
 // A worker that died before asking (prompt check, references) leaves a job that simply runs.
 const early=await f.create();
 await f.repository.claim(f.media.owner,1,120);
 await f.db.query("UPDATE conversation_media_jobs SET lease_until=now()-interval '1 second' WHERE id=$1",[early.id]);
 assert.equal(await f.run(),1);
 assert.equal((await f.row(early.id)).phase,'in_review');
});
test('the provider\'s answer decides: not accepted fails cleanly, anything unclear is unknown, a refused prompt never reaches it',async t=>{
 const f=await setup(t,'media_outcomes');
 f.stub.mode='not_sent';
 const a=await f.create();await f.run();
 assert.deepEqual([(await f.row(a.id)).phase,(await f.row(a.id)).error_code],['failed','provider_rejected']);
 f.stub.mode='confirmed';
 const b=await f.create();await f.run();
 assert.deepEqual([(await f.row(b.id)).phase,(await f.row(b.id)).error_code],['failed','provider_refused']);
 f.stub.mode='unknown';
 const c=await f.create();await f.run();
 assert.deepEqual([(await f.row(c.id)).phase,(await f.row(c.id)).error_code],['unknown','provider_timeout']);
 const calls=f.log.generated.length;
 f.stub.mode='ok';f.stub.check='deny';
 const e=await f.create({prompt:'被拒的提示词'});
 await f.run();
 const denied=await f.row(e.id);
 assert.deepEqual([denied.phase,denied.error_code],['failed','inference_moderation_unconfirmed']);
 assert.equal(f.log.generated.length,calls,'the provider was not asked');
 assert.equal((await f.media.get(account,'conv',e.id)).error.message,'内容安全检查未通过');
 f.stub.check='ok';f.stub.auth='revoked';
 const g=await f.create();
 await f.run();
 assert.deepEqual([(await f.row(g.id)).phase,(await f.row(g.id)).error_code],['failed','permission_denied']);
});
test('saving and sending to review are resumed, not repeated: a storage or review outage retries later, an invalid image fails',async t=>{
 const f=await setup(t,'media_resume');
 f.stub.download='transient';
 const a=await f.create();
 await f.run();
 let row=await f.row(a.id);
 assert.deepEqual([row.phase,row.result_url,row.error_code],['saving','https://results.invalid/'+a.id+'.png',''],'the finished image stays recorded');
 assert.ok(row.not_before>new Date(),'tried again later');
 assert.equal(f.log.generated.length,1);
 assert.equal(await f.run(),0,'not before its time');
 await f.db.query("UPDATE conversation_media_jobs SET not_before=now() WHERE id=$1",[a.id]);
 f.stub.download='ok';f.stub.review='down';
 await f.run();
 row=await f.row(a.id);
 assert.deepEqual([row.phase,row.asset_id],['submitting',ASSET(1)]);
 assert.equal(f.log.generated.length,1,'the provider was asked once through all of this');
 await f.db.query("UPDATE conversation_media_jobs SET not_before=now() WHERE id=$1",[a.id]);
 f.stub.review='ok';
 await f.run();
 assert.equal((await f.row(a.id)).phase,'in_review');
 assert.deepEqual([f.log.staged.length,f.log.submitted.length,f.log.generated.length],[1,1,1],'one image, one review');
 f.stub.download='invalid';
 const b=await f.create({prompt:'坏图'});
 await f.run();
 assert.deepEqual([(await f.row(b.id)).phase,(await f.row(b.id)).error_code],['failed','invalid_image']);
 f.stub.download='transient';
 const c=await f.create({prompt:'一天后放弃'});
 await f.run();
 await f.db.query("UPDATE conversation_media_jobs SET created_at=now()-interval '25 hours',not_before=now() WHERE id=$1",[c.id]);
 await f.run();
 assert.equal((await f.row(c.id)).phase,'failed','a result that cannot be read for a day is given up');
});
test('two workers never take the same job',async t=>{
 const f=await setup(t,'media_claim');
 for(const i of [1,2,3])await f.db.query("INSERT INTO conversation_media_jobs(id,account_id,conversation_id,request_key,fingerprint,operation,prompt,model) VALUES($1,'alice','conv',$2,'x','image.generate','p','m')",['media_'+i,'claim-key-'+i]);
 const [one,two]=await Promise.all([f.repository.claim('worker-1',2,120),f.repository.claim('worker-2',2,120)]);
 const ids=[...one,...two].map(row=>row.id);
 assert.equal(new Set(ids).size,ids.length);
 assert.equal(ids.length,3);
 const holder=one.some(row=>row.id==='media_1')?'worker-1':'worker-2',other=holder==='worker-1'?'worker-2':'worker-1';
 assert.equal(await f.repository.move('media_1',other,'failed'),false,'only the holder of a claim moves a job');
 assert.equal(await f.repository.move('media_1',holder,'failed'),true);
});

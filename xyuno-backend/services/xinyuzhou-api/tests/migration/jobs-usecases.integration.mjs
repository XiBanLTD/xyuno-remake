import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { temporaryPostgres } from '../helpers/postgres.mjs';
import { Database } from '../../src/runtime/legacy-database.js';
import { JobsFacade as JobsService } from '../../src/runtime/jobs.js';
import { ControlService } from '../../src/runtime/admin-control.js';
import { BusinessError } from '../../src/api/errors.js';
import { BusinessError as RuleError } from '../../src/business/rules.js';
import { PgJobsRepository } from '../../src/data/repositories/jobs.js';
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test('typed task use cases preserve durable turns, candidates, inner OS, summaries and cancellation', {timeout:30000}, async t=>{
 const postgres=temporaryPostgres(),db=new Database(postgres.config,'jobs_usecases');
 let worker;
 t.after(async()=>{await worker?.close();await db.close();postgres.close();});
 await db.migrate();await new ControlService(db).migrate();
 const account=(await db.query(`INSERT INTO accounts(id,tenant_id,upstream_user_id,profile_settings)
 VALUES('alice','fixture','alice','{"injection_enabled":false,"extraction_enabled":false}') RETURNING *`)).rows[0];
 Object.assign(account,{credential:'sk-test-alice',grants:['chat:text','history:read','history:write']});
 const calls=[],cancelled=[];
 const inference={budget:async()=>({budget:12000,promptBudget:10000,inputBudget:2900,applicationCharacters:0}),
  generate:async(_,request,options)=>{
   calls.push({request:structuredClone(request),id:options.requestId});
   const system=request.messages[0].content;
   if(system.startsWith('全局规则：开场白不会产生内心 OS'))return {text:JSON.stringify({trigger:'未尽之言',text:'我还是放心不下她。'})};
   if(system.startsWith('整理会话历史'))return {text:JSON.stringify({status:'ok',summary:'我们约定明天归还蓝钥匙。'})};
   return {text:'我会记得蓝钥匙的约定。',usage:{prompt_tokens:8,completion_tokens:6}};
  },cancel:async(_,id)=>cancelled.push(id)};
 worker=new JobsService({db,identity:{authenticate:async()=>account},credential:{seal:x=>x,open:x=>x},inference,pollMs:5});
 const snapshot={kind:'character',name:'图书馆管理员',content:{identity:'图书馆管理员',innerOs:true}};
 await db.query(`INSERT INTO conversations(id,account_id,title,kind,work_snapshot) VALUES('conv','alice','fixture','character',$1)`,[JSON.stringify(snapshot)]);
 const complete=async initial=>{
  worker.stopped=false;await worker.scan();
  for(let i=0;i<400;i++){
   const current=await worker.get(account,initial.id);
   if(['completed','failed','cancelled'].includes(current.status)){worker.stopped=true;assert.equal(current.status,'completed',JSON.stringify(current.error));return current;}
   await delay(10);
  }
  assert.fail('job did not finish');
 };
 let turn;
 await t.test('turn commits paired messages and replays without a second inference',async()=>{
  worker.stopped=true;
  const key=randomUUID(),body={expected_revision:0,input:{text:'我们明天归还蓝钥匙。'}};
  turn=await complete(await worker.enqueue(account,'conv','turn',body,key));
  assert.equal(turn.result.revision,1);
  const rows=(await db.query('SELECT * FROM messages WHERE conversation_id=$1 ORDER BY seq',['conv'])).rows;
  assert.equal(rows.length,2);assert.equal(rows[0].role,'user');assert.equal(rows[1].role,'assistant');
  const count=calls.length;
  const replay=await worker.enqueue(account,'conv','turn',body,key);
  assert.equal(replay.id,turn.id);assert.equal(replay.status,'completed');assert.equal(calls.length,count);
  assert.equal((await db.query("SELECT count(*)::int n FROM generation_jobs WHERE kind='close' AND input->>'automatic'='true'")).rows[0].n,1);
 });
 await t.test('candidate leaves canonical messages, revision and state unchanged',async()=>{
  const result=await complete(await worker.enqueue(account,'conv','candidate',{expected_revision:1,instruction:'换一种回答'},randomUUID()));
  assert.ok(result.result.candidate.id);assert.equal(result.result.revision,1);
  assert.equal((await db.query("SELECT count(*)::int n FROM messages WHERE conversation_id='conv' AND active")).rows[0].n,2);
  assert.equal((await db.query("SELECT revision FROM conversations WHERE id='conv'")).rows[0].revision,1);
 });
 await t.test('inner OS updates only display snapshot and caches the exact answer',async()=>{
  const before=(await db.query("SELECT revision FROM conversations WHERE id='conv'")).rows[0].revision;
  const body={expected_revision:before,message_id:turn.result.message.id};
  const result=await complete(await worker.enqueue(account,'conv','inner_os',body,randomUUID()));
  assert.equal(result.result.inner_os,'我还是放心不下她。');
  const message=(await db.query('SELECT * FROM messages WHERE id=$1',[turn.result.message.id])).rows[0];
  assert.equal(message.state_snapshot.inner_os,result.result.inner_os);assert.equal(message.content,turn.result.message.text);
  assert.equal((await db.query("SELECT revision FROM conversations WHERE id='conv'")).rows[0].revision,before);
  const count=calls.length;
  assert.equal((await worker.enqueue(account,'conv','inner_os',body,randomUUID())).id,result.id);
  assert.equal(calls.length,count);
 });
 await t.test('manual summary persists memory without changing dialogue revision',async()=>{
  const result=await complete(await worker.enqueue(account,'conv','summary',{expected_revision:1},randomUUID()));
  assert.equal(result.result.summary_updated,true);
  const summary=(await db.query("SELECT * FROM conversation_summaries WHERE conversation_id='conv'")).rows[0];
  assert.equal(summary.text,'我们约定明天归还蓝钥匙。');assert.equal(summary.covered_through_seq,2);
  assert.equal((await db.query("SELECT revision FROM conversations WHERE id='conv'")).rows[0].revision,1);
 });
 await t.test('pending cancellation clears credentials and never submits inference',async()=>{
  const initial=await worker.assist(account,'polish',{text:'待取消'},randomUUID());
  const count=calls.length;
  const repository=new PgJobsRepository(db);
  const stored=await repository.findOwnedJob(account.id,initial.id,false);
  assert.ok(stored.created_at instanceof Date);
  assert.ok(stored.updated_at instanceof Date);
  assert.equal((await repository.claimCandidate([[account.id]])).rows.length,0,'excluded account array remains one pg parameter');
  assert.equal((await repository.claimCandidate([[]])).rows[0].id,initial.id);
  const cancelledJob=await worker.cancel(account,initial.id,randomUUID());
  assert.equal(cancelledJob.status,'cancelled');assert.equal(calls.length,count);
  assert.equal((await db.query('SELECT credential FROM generation_jobs WHERE id=$1',[initial.id])).rows[0].credential,null);
 });
 await t.test('abort reasons retain the legacy inference classification at the adapter boundary',async()=>{
  const seen=[];
  const oldGenerate=inference.generate;
  inference.generate=async(_,request,settings)=>{seen.push(settings.signal.reason);throw settings.signal.reason;};
  const controller=new AbortController();
  controller.abort(new RuleError('conflict','lease_lost','fixture'));
  await assert.rejects(worker.inference.generate(account,{model:'fixture',messages:[]},{requestId:'abort',parentRequestId:'abort-parent',billingPurpose:'user',configuration:'',signal:controller.signal}),{code:'lease_lost'});
  assert.ok(seen[0] instanceof BusinessError);
  assert.equal(seen[0].status,409);
  inference.generate=oldGenerate;
 });
 await t.test('optional deadline is stored once and recovered steps keep their original request ID',async()=>{
  const job=(await db.query(`INSERT INTO generation_jobs(id,account_id,request_id,kind,fingerprint,input,status,lease_owner)
   VALUES('optional','alice','optional-parent','turn','fixture','{"conversation":{"configuration_id":"","model":"fixture"}}','running',$1) RETURNING *`,[worker.owner])).rows[0];
  let requested=0;
  worker.inference.generate=async(_,request,{signal})=>{
   requested++;
   await new Promise((resolve,reject)=>{const timer=setTimeout(resolve,1000);signal.addEventListener('abort',()=>{clearTimeout(timer);reject(signal.reason);},{once:true});});
   return {text:'never'};
  };
  const entry={account,controller:new AbortController()};
  const request={model:'fixture',messages:[]};
  const first=await worker.step(job,entry,'inner-os',request,{optional:true,timeoutMs:20});
  assert.deepEqual(first,{text:'',skipped:'inner_os_timeout'});
  assert.deepEqual(await worker.step(job,entry,'inner-os',request,{optional:true,timeoutMs:20}),first);
  assert.equal(requested,1);assert.equal(entry.controller.signal.aborted,false);
  const stored=(await db.query("SELECT * FROM generation_steps WHERE job_id='optional'")).rows[0];
  await assert.rejects(worker.step(job,entry,'inner-os',{...request,messages:[{role:'user',content:'changed'}]},{discardRejectedSummary:true}),{code:'summary_context_changed'});
  assert.equal((await db.query("SELECT request_id FROM generation_steps WHERE job_id='optional'")).rows[0].request_id,stored.request_id);
 });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {adminFixture} from '../helpers/admin-operations-fixture.mjs';
// Batch 6 (C11): an operator's prompt test is queued as a task of a configured test account by an entrusted admin command that is
// permissioned, idempotent, size-checked against the guardrail's single-text limit, audited without its text, and readable only by
// the operator who started it. Running the task (guardrail, no wallet) is proved in the player-web integration test on a real Client.
const card={name:'陆时',content:{identity:'一个沉默的侦探。',personality:'克制。',scenario:'雨夜的事务所。',opening:'<narration>雨还在下。</narration>'}};
async function setup(t,schema,{configured=true}={}){
 const f=await adminFixture(t,{schema});
 await f.db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('tester','tenant','tester-device')");
 const seen=[];
 if(configured)f.product.promptTest={modelTarget:{tenant_id:'tenant',node_id:'node'},seal:value=>'sealed:'+value,model:async()=>'qwen3.7-plus',account:async()=>({id:'tester',tenant_id:'tenant',credential:'sk-test',grants:['chat:text','history:write']})};
 const granted={...f.admin,permissions:['product.prompt.manage']};
 const send=(extra={},who=f.root,key)=>f.call('/prompt-tests',{method:'POST',who,key,body:{action:'send',prompt_id:'prompt_a',version:2,template:'你是一个测试用的系统提示。',...card,history:[{role:'assistant',content:'你好。'}],text:'今晚下雨吗？',...extra}});
 return {...f,send,granted,seen};
}
test('who may test: a superadmin, a tenant dealer, or an operator with the permission',async t=>{
 const f=await setup(t,'ptest_access');
 for(const who of [f.admin,f.other]){
  await assert.rejects(f.send({},who),{code:'permission_denied'});
  await assert.rejects(f.call('/prompt-tests',{who,query:'task=x'}),{code:'permission_denied'});
 }
 for(const who of [f.root,f.dealer,f.granted])assert.equal((await f.send({text:'谁在门外？'},who)).status,'pending');
});
test('a test is queued once per key as a task of the test account, with the template frozen and nothing of the text in the audit',async t=>{
 const f=await setup(t,'ptest_send');
 const first=await f.send({},f.root,'ptest-key-1');
 assert.deepEqual([first.status,first.model,first.id===first.task_id],['pending','qwen3.7-plus',true]);
 assert.deepEqual(await f.send({},f.root,'ptest-key-1'),first,'the same key and body answers the first task');
 await assert.rejects(f.send({text:'换一句'},f.root,'ptest-key-1'),{code:'idempotency_conflict'});
 assert.equal(await f.count("SELECT count(*) n FROM generation_jobs WHERE kind='prompt_test'"),1,'the replay queued nothing');
 const job=await f.one("SELECT * FROM generation_jobs WHERE kind='prompt_test'");
 assert.deepEqual([job.account_id,job.status,job.conversation_id,job.action_id],['tester','pending',null,null]);
 assert.equal(job.credential,'sealed:sk-test','the test account\'s credential is sealed into the task, not an operator\'s');
 assert.deepEqual(job.input.model_target,{tenant_id:'tenant',node_id:'node'});
 assert.deepEqual(job.input.prompt_test,{actor_id:'root',tenant:'',prompt_id:'prompt_a',version:2});
 assert.deepEqual([job.input.template.text,job.input.template.source.checksum.length,job.input.text],['你是一个测试用的系统提示。',64,'今晚下雨吗？']);
 assert.equal(job.input.character.name,'陆时');
 assert.equal(await f.count('SELECT count(*) n FROM '+f.billing.schema+'.chat_turns'),0,'no turn order, so nothing in a player\'s wallet');
 const audit=(await f.db.query("SELECT actor_id,tenant_id,details FROM product_operations WHERE action='prompt_test.send'")).rows;
 assert.equal(audit.length,1);
 assert.deepEqual([audit[0].actor_id,audit[0].details.prompt_id,audit[0].details.version,audit[0].details.history_lines],['root','prompt_a',2,1]);
 for(const secret of ['你是一个测试用的系统提示','今晚下雨','沉默的侦探'])assert.ok(!JSON.stringify(audit[0].details).includes(secret),'the audit does not hold '+secret);
});
test('a send is checked before it is queued: scheme, version, card, dialogue, and the guardrail\'s 2000-character limit',async t=>{
 const f=await setup(t,'ptest_validation');
 const bad=(extra,code)=>assert.rejects(f.send(extra),{code});
 await bad({prompt_id:' '},'invalid_field');
 await bad({version:0},'invalid_field');
 await bad({template:'   '},'invalid_field');
 await bad({name:''},'invalid_field');
 await bad({text:''},'invalid_field');
 await bad({extra:1},'unknown_field');
 await bad({content:{identity:'x',nonsense:1}},'unknown_field');
 await bad({history:[{role:'system',content:'x'}]},'invalid_field');
 await bad({history:Array.from({length:41},()=>({role:'user',content:'行'}))},'invalid_field');
 await bad({template:'长'.repeat(2001)},'text_too_long');
 await bad({history:[{role:'user',content:'话'.repeat(2000)}]},'text_too_long');
 assert.equal((await f.send({text:'长'.repeat(5000)})).status,'pending','the line under test is checked on its own, not with the context');
 assert.equal(await f.count("SELECT count(*) n FROM generation_jobs WHERE kind='prompt_test'"),1);
 await assert.rejects(f.call('/prompt-tests',{method:'POST',who:f.root,body:{action:'run'}}),{code:'invalid_field'});
 await assert.rejects(f.call('/prompt-tests',{method:'PATCH',who:f.root,body:{}}),{code:'method_not_allowed'});
});
test('without a configured test account nothing is queued',async t=>{
 const f=await setup(t,'ptest_unconfigured',{configured:false});
 await assert.rejects(f.send(),{code:'prompt_tests_unavailable'});
 assert.equal(await f.count("SELECT count(*) n FROM generation_jobs"),0);
});
test('a test is readable by the operator who started it (and a superadmin), with its reply only once completed',async t=>{
 const f=await setup(t,'ptest_read');
 const mine=await f.send({},f.granted);
 const view=await f.call('/prompt-tests',{who:f.granted,query:'task='+mine.id});
 assert.deepEqual([view.status,view.finished,view.prompt_id,view.version,view.model,'text' in view],['pending',false,'prompt_a',2,'qwen3.7-plus',false]);
 const other={...f.dealer,id:'dealer-2'};
 await assert.rejects(f.call('/prompt-tests',{who:other,query:'task='+mine.id}),{code:'not_found'},'another operator of the same tenant does not see it');
 await assert.rejects(f.call('/prompt-tests',{who:f.granted,query:'task=nothing'}),{code:'not_found'});
 await assert.rejects(f.call('/prompt-tests',{who:f.granted}),{code:'invalid_field'});
 assert.equal((await f.call('/prompt-tests',{who:f.root,query:'task='+mine.id})).status,'pending','a superadmin sees every test');
 await f.db.query("UPDATE generation_jobs SET status='completed',result='{\"text\":\"回复正文\"}' WHERE id=$1",[mine.id]);
 const done=await f.call('/prompt-tests',{who:f.granted,query:'task='+mine.id});
 assert.deepEqual([done.status,done.finished,done.text],['completed',true,'回复正文']);
 await f.db.query("UPDATE generation_jobs SET status='failed',result=NULL,error='{\"code\":\"inference_moderation_unconfirmed\",\"message\":\"内容安全检查未通过\"}' WHERE id=$1",[mine.id]);
 const failed=await f.call('/prompt-tests',{who:f.granted,query:'task='+mine.id});
 assert.deepEqual([failed.status,failed.finished,failed.error.code,'text' in failed],['failed',true,'inference_moderation_unconfirmed',false]);
});
test('prepare reads a card upload and reports without saving, for those who may test',async t=>{
 const f=await setup(t,'ptest_prepare');
 const data=Buffer.from(JSON.stringify({spec:'chara_card_v2',data:{name:'陆时',description:'一个沉默的侦探。',first_mes:'你好。'}})).toString('base64');
 const prepared=await f.call('/prompt-tests',{method:'POST',who:f.root,body:{action:'prepare',name:'lu.json',data}});
 assert.equal(prepared.name,'陆时');
 assert.ok(prepared.content.identity||prepared.content.scenario||prepared.content.opening);
 assert.ok(prepared.report.validation);
 assert.equal(await f.count("SELECT count(*) n FROM generation_jobs"),0);
 await assert.rejects(f.call('/prompt-tests',{method:'POST',who:f.admin,body:{action:'prepare',name:'lu.json',data}}),{code:'permission_denied'});
 await assert.rejects(f.call('/prompt-tests',{method:'POST',who:f.root,body:{action:'prepare',name:'lu.json',data:'***'}}),{code:'invalid_field'});
});

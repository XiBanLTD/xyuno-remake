import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {adminFixture} from '../helpers/admin-operations-fixture.mjs';
import {PgPromptBindingRepository} from '../../src/data/repositories/prompt-bindings.js';
import {PromptTemplates} from '../../src/business/prompts/bindings.js';
// Batch 6 (C10, H9): purposes are bound to the text of a published prompt version by entrusted admin commands that are
// revisioned, idempotent, tenant-limited and audited; a task asks for the text in force and freezes it.
const sum=text=>createHash('sha256').update(text,'utf8').digest('hex');
async function setup(t,schema){
 const f=await adminFixture(t,{schema});
 const granted={...f.admin,permissions:['product.prompt.manage']};
 const bind=(body,who=f.root,key)=>f.call('/prompt-bindings',{method:'POST',who,key,body});
 const text=(content,extra={})=>({action:'bind',purpose:'support',revision:0,prompt_id:'prompt_a',version:1,content,checksum:sum(content),...extra});
 return {...f,granted,bind,text,templates:new PromptTemplates(new PgPromptBindingRepository(f.db))};
}
test('who may manage bindings: a superadmin, a tenant dealer, or an operator with the permission',async t=>{
 const f=await setup(t,'bindings_access');
 await assert.rejects(f.call('/prompt-bindings'),{code:'permission_denied'});
 await assert.rejects(f.bind(f.text('你好'),f.admin),{code:'permission_denied'});
 assert.deepEqual((await f.call('/prompt-bindings',{who:f.dealer})).items,[],'a tenant dealer manages prompts, so manages their bindings');
 const view=await f.call('/prompt-bindings',{who:f.granted});
 assert.deepEqual(view.items,[]);
 assert.deepEqual(view.purposes,['role','memory_short','memory_long','lingxin_lite','agent','support']);
 await assert.rejects(f.bind(f.text('x',{tenant_id:'tenant'}),f.granted),{code:'unknown_field'},'a tenant operator cannot name a scope');
});
test('binding checks the purpose, the checksum, the text and the revision, and a replay of the same key returns the first answer',async t=>{
 const f=await setup(t,'bindings_write');
 assert.deepEqual(await f.bind(f.text('客服模板 v1'),f.root,'bind-key-1'),{purpose:'support',tenant_id:'',action:'bind',revision:1});
 assert.deepEqual(await f.bind(f.text('客服模板 v1'),f.root,'bind-key-1'),{purpose:'support',tenant_id:'',action:'bind',revision:1});
 assert.equal(await f.count('SELECT count(*) n FROM prompt_binding_history'),1,'the replay wrote nothing');
 await assert.rejects(f.bind(f.text('x',{purpose:'chat'})),{code:'invalid_field'});
 await assert.rejects(f.bind(f.text('x',{checksum:sum('y'),revision:1})),{code:'checksum_mismatch'});
 {const {checksum,...bare}=f.text('没有校验值也可以',{purpose:'agent',version:3});await f.bind(bare);assert.equal((await f.one("SELECT checksum FROM prompt_bindings WHERE purpose='agent'")).checksum,sum('没有校验值也可以'),'the stored checksum is the text\'s own');await f.bind({action:'unbind',purpose:'agent',revision:1});}
 await assert.rejects(f.bind(f.text('  ',{revision:1})),{code:'invalid_content'});
 await assert.rejects(f.bind(f.text('x'.repeat(100001),{revision:1})),{code:'invalid_content'});
 await assert.rejects(f.bind(f.text('a\0b',{revision:1})),{code:'invalid_content'});
 await assert.rejects(f.bind(f.text('客服模板 v2')),{code:'revision_conflict'},'revision 0 is stale once bound');
 assert.deepEqual(await f.bind(f.text('客服模板 v2',{revision:1,version:2})),{purpose:'support',tenant_id:'',action:'bind',revision:2});
 const view=await f.call('/prompt-bindings',{who:f.root});
 assert.deepEqual(view.items.map(r=>[r.purpose,r.tenant_id,r.version,r.revision,r.length]),[['support','',2,2,7]]);
 assert.equal(JSON.stringify(view).includes('客服模板 v2'),false,'the text itself is not returned to the page');
 assert.deepEqual(view.history.filter(h=>h.purpose==='support').map(h=>[h.action,h.version,h.revision]),[['bind',2,2],['bind',1,1]]);
 await assert.rejects(f.db.query('UPDATE prompt_binding_history SET actor_id=\'x\''),/append-only/);
 await assert.rejects(f.db.query('DELETE FROM prompt_binding_history'),/append-only/);
});
test('a tenant binding overrides the platform one, a tenant operator reaches only their own tenant, and unbinding falls back',async t=>{
 const f=await setup(t,'bindings_tenant');
 await f.bind(f.text('平台模板'));
 assert.deepEqual(await f.bind(f.text('本租户模板',{revision:0}),f.granted),{purpose:'support',tenant_id:'tenant',action:'bind',revision:1});
 const other={...f.other,permissions:['product.prompt.manage']};
 assert.deepEqual((await f.call('/prompt-bindings',{who:other})).items.map(r=>r.tenant_id),[''],'another tenant sees the platform binding and not this one');
 assert.deepEqual((await f.call('/prompt-bindings',{who:f.granted})).items.map(r=>r.tenant_id),['','tenant']);
 assert.equal((await f.templates.resolve('support','tenant','内置')).text,'本租户模板');
 assert.equal((await f.templates.resolve('support','other','内置')).text,'平台模板');
 assert.equal((await f.templates.resolve('role','tenant','内置')).text,'内置');
 assert.deepEqual((await f.templates.resolve('support','tenant','内置')).source,{prompt_id:'prompt_a',version:1,checksum:sum('本租户模板')});
 await assert.rejects(f.bind({action:'unbind',purpose:'support',revision:1},f.granted).then(r=>f.bind({action:'unbind',purpose:'support',revision:1},f.granted)),{code:'revision_conflict'},'a second unbind of the same revision is stale (revision is 0 now)');
 assert.equal((await f.templates.resolve('support','tenant','内置')).text,'平台模板','unbinding the tenant row falls back to the platform text');
 await assert.rejects(f.bind({action:'unbind',purpose:'agent',revision:0}),{code:'not_found'});
 const audit=(await f.db.query("SELECT actor_id,tenant_id,details FROM product_operations WHERE action LIKE 'prompt_binding.%' ORDER BY id")).rows;
 assert.equal(audit.length,3);
 assert.ok(audit.every(row=>!JSON.stringify(row.details).includes('本租户模板')),'the audit holds identifiers and a checksum, not the text');
});
test('a superadmin can bind a named tenant; concurrent binds of one scope end with one winner',async t=>{
 const f=await setup(t,'bindings_race');
 assert.equal((await f.bind(f.text('A',{tenant_id:'tenant'}))).tenant_id,'tenant');
 const results=await Promise.allSettled(Array.from({length:6},(_,i)=>f.bind(f.text('并发'+i,{purpose:'agent',version:i+1}))));
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 assert.ok(results.filter(r=>r.status==='rejected').every(r=>r.reason.code==='revision_conflict'));
 assert.equal(await f.count("SELECT count(*) n FROM prompt_bindings WHERE purpose='agent'"),1);
});

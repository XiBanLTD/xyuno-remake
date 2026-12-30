import test from 'node:test';
import assert from 'node:assert/strict';
import {adminFixture} from '../helpers/admin-operations-fixture.mjs';
import {PgLabelPromptRepository} from '../../src/data/repositories/guardrail-label-prompts.js';
// Batch 6 (C3, H6): the operator's prompts for the labels a passing input check names are saved as numbered revisions by the superadmin only,
// replayed by key, audited without their wording, and read back as the configuration in force.
const body=(extra={})=>({revision:0,general_prompt:'沿用概括后的称呼，按角色设定自然回应。',prompts:{political_n:'不展开政治话题。'},intercept:{sexual_terms:false},...extra});
test('only a superadmin reads or saves; the empty configuration is revision 0 and lists the labels the page needs',async t=>{
 const f=await adminFixture(t,{schema:'label_prompts_access'});
 for(const who of [f.admin,f.dealer,f.other])await assert.rejects(f.call('/guardrail-label-prompts',{who}),{code:'permission_denied'});
 await assert.rejects(f.call('/guardrail-label-prompts',{method:'POST',who:f.admin,body:body()}),{code:'permission_denied'});
 const view=await f.call('/guardrail-label-prompts',{who:f.root});
 assert.deepEqual([view.revision,view.general_prompt,view.prompts,view.intercept],[0,'',{},{}]);
 assert.ok(view.known_labels.includes('political_n'));
 assert.ok(view.default_intercept.includes('political_n')&&!view.default_intercept.includes('political_figure'));
 assert.equal(view.prompt_limit,400);
});
test('a save is a new revision; a stale or malformed one changes nothing; the same key replays the first answer',async t=>{
 const f=await adminFixture(t,{schema:'label_prompts_write'});
 const save=(b,key)=>f.call('/guardrail-label-prompts',{method:'POST',who:f.root,body:b,key});
 assert.deepEqual(await save(body(),'label-key-1'),{revision:1});
 assert.deepEqual(await save(body(),'label-key-1'),{revision:1});
 assert.equal(await f.count('SELECT count(*) n FROM guardrail_label_prompts'),1,'the replay wrote nothing');
 await assert.rejects(save(body()),{code:'revision_conflict'},'revision 0 is stale once saved');
 for(const bad of [body({revision:1,general_prompt:'x'.repeat(401)}),body({revision:1,prompts:{'Bad-Label':'x'}}),body({revision:1,intercept:{political_n:'yes'}}),body({revision:1,prompts:{political_n:'a\0b'}}),body({revision:-1}),{revision:1,extra:true}])
  await assert.rejects(save(bad),e=>['invalid_field','unknown_field','invalid_amount'].includes(e.code),JSON.stringify(bad).slice(0,80));
 assert.deepEqual(await save(body({revision:1,general_prompt:'  第二版  ',prompts:{}}),'label-key-2'),{revision:2});
 const view=await f.call('/guardrail-label-prompts',{who:f.root});
 assert.deepEqual([view.revision,view.general_prompt,view.prompts,view.intercept],[2,'第二版',{},{sexual_terms:false}],'the last revision is the one in force, trimmed');
 assert.equal(await f.count('SELECT count(*) n FROM guardrail_label_prompts'),2,'the first revision is kept');
 await assert.rejects(f.db.query("UPDATE guardrail_label_prompts SET general_prompt='x'"),/append-only/);
 await assert.rejects(f.db.query('DELETE FROM guardrail_label_prompts'),/append-only/);
 const audit=(await f.db.query("SELECT details FROM product_operations WHERE action='guardrail_label_prompts.save' ORDER BY id")).rows;
 assert.equal(audit.length,2);
 assert.equal(audit.some(row=>JSON.stringify(row.details).includes('不展开政治话题')||JSON.stringify(row.details).includes('第二版')),false,'the audit keeps sizes and counts, not the wording');
 assert.deepEqual(await new PgLabelPromptRepository(f.db).current(),{revision:2,general_prompt:'第二版',prompts:{},intercept:{sexual_terms:false}});
});

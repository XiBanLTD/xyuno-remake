import test from 'node:test';
import assert from 'node:assert/strict';
import {runtimeFixture} from '../helpers/runtime-fixture.mjs';
// 固定 POST /api/v1/moderation/report 在真实装配下的错误翻译：报告无效返回 400；已存模板损坏是服务端问题，返回 500（Q5，D3 用户 2026-12-28 授权，
// 原先误报 400「检测报告无效。」）；其余错误（如仓储抛错）原样上抛为 500。走完整装配（createXinyuzhouServer），供错误翻译搬迁前后对照。
const key='input-moderation-short-words-v1';
const reportId='01234567-89ab-cdef-0123-456789abcdef';
const high=label=>({id:reportId,mode:'short-words',segments:[{start:0,length:20,riskLevel:'high',labels:[{label,positions:[[2,8]]}]}]});
const none={id:reportId,mode:'short-words',segments:[{start:0,length:20,riskLevel:'none'}]};
const invalid={error:{code:'invalid_moderation_report',message:'检测报告无效。'}};
const brokenTemplate={error:{code:'invalid_rules',message:'检测规则模板配置无效，请联系管理员处理。'}};
test('检测报告错误翻译：报告无效、模板无效与仓储抛错',async t=>{
 const names=['WEBAPP2_MODERATION_ROLE_ARN','WEBAPP2_MODERATION_SIGNER_FILE'],previous=names.map(name=>process.env[name]);
 // 仅让 enabled 为真；报告接口不会签发凭据。
 process.env.WEBAPP2_MODERATION_ROLE_ARN='acs:ram::0:role/fixture';process.env.WEBAPP2_MODERATION_SIGNER_FILE='/nonexistent/fixture-signer.json';
 t.after(()=>names.forEach((name,index)=>previous[index]===undefined?delete process.env[name]:process.env[name]=previous[index]));
 const f=await runtimeFixture(t);
 assert.equal((await f.request('/api/v1/me')).status,200);
 const report=async body=>{const response=await f.request('/api/v1/moderation/report',{method:'POST',body});return {status:response.status,body:await response.json()};};
 await t.test('未建模板表：沿用默认规则，返回替换结果',async()=>{
  assert.deepEqual(await report(high('violent_weapons')),{status:200,body:{ok:true,outcome:'replaced',replacements:[{start:2,end:8,text:'那件物品'}]}});
 });
 await t.test('报告无效：400 invalid_moderation_report「检测报告无效。」',async()=>{
  assert.deepEqual(await report({}),{status:400,body:invalid});
  assert.deepEqual(await report({id:'not-a-uuid',segments:[{start:0,length:1,riskLevel:'none'}]}),{status:400,body:invalid});
  assert.deepEqual(await report({...none,service:'other'}),{status:400,body:invalid});
 });
 await f.db.query('CREATE TABLE role_prompt_templates(model_id text PRIMARY KEY, revision integer NOT NULL, template jsonb)');
 await t.test('已存模板：按模板规则替换',async()=>{
  await f.db.query('INSERT INTO role_prompt_templates(model_id,revision,template) VALUES($1,3,$2)',[key,JSON.stringify({rules:{violent_weapons:'某物'},intercept:{violent_weapons:true}})]);
  assert.deepEqual(await report(high('violent_weapons')),{status:200,body:{ok:true,outcome:'replaced',replacements:[{start:2,end:8,text:'某物'}]}});
 });
 await t.test('模板损坏：500 invalid_rules「检测规则模板配置无效，请联系管理员处理。」（请求本身有效），不需要规则的报告不读取模板',async()=>{
  for(const template of [{rules:{violent_weapons:1}},{rules:{violent_weapons:'x'},intercept:{violent_weapons:'yes'}},'text']){
   await f.db.query('UPDATE role_prompt_templates SET template=$2 WHERE model_id=$1',[key,JSON.stringify(template)]);
   assert.deepEqual(await report(high('violent_weapons')),{status:500,body:brokenTemplate});
  }
  assert.deepEqual(await report(none),{status:200,body:{ok:true,outcome:'allowed',replacements:null}});
 });
 await t.test('仓储抛错：不翻译成模板损坏或 400，按通用 500 上抛；不需要规则的报告不受影响',async()=>{
  await f.db.query('ALTER TABLE role_prompt_templates RENAME COLUMN template TO template_gone');
  const failure=await report(high('violent_weapons'));
  assert.equal(failure.status,500);
  assert.notEqual(failure.body.error?.code,'invalid_rules');assert.notEqual(failure.body.error?.code,'invalid_moderation_report');
  assert.notEqual(failure.body.error?.message,'检测报告无效。');assert.notEqual(failure.body.error?.message,brokenTemplate.error.message);
  assert.deepEqual(await report(none),{status:200,body:{ok:true,outcome:'allowed',replacements:null}});
 });
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ModerationService} from '../../src/business/moderation/service.js';
import {modelGuardrailView} from '../../src/business/moderation/model-view.js';

test('model guardrail view resolves only active authorized model references and exposes safe configuration', async () => {
  const service = new ModerationService([
    {ref:'active',mode:'observe',version:'8'}, {ref:'off',mode:'off'}, {ref:'other-model',mode:'enforce'},
  ], {configured:()=>true,check:async()=>{throw Error('no detection in view');}}, {save:async()=>{}});
  let reads=0;
  const read=async()=>{reads++;return {distribution:{state:'active',sequence:'19',models:[
    {id:'m',version:1,guardrail_policy_ref:'active'}, {id:'off-model',guardrail_policy_ref:'off'},
    {id:'missing-model',guardrail_policy_ref:'missing'},
  ]}};};
  await assert.rejects(modelGuardrailView({role:'admin'},read,service), /仅超级管理员/);
  assert.equal(reads,0);
  const page=await modelGuardrailView({role:'superadmin'},read,service) as any;
  assert.deepEqual(page.distribution.models[0], {id:'m',version:1,guardrail_policy_ref:'active',guardrail_policy:{
    ref:'active',configured:true,available:true,mode:'observe',version:'8',source:'business_configuration',
  }});
  assert.equal(page.distribution.models[1].guardrail_policy.mode,'off');
  assert.equal(page.distribution.models[1].guardrail_policy.available,false);
  assert.equal(page.distribution.models[2].guardrail_policy.configured,false);
  assert.equal(JSON.stringify(page).includes('other-model'),false);
  const unavailable={distribution:{state:'unavailable'}};
  assert.equal(await modelGuardrailView({role:'superadmin'},async()=>unavailable,service),unavailable);
});

test('policy version is optional and safe; gateway absence is unavailable without losing registered mode', async () => {
  const records:any[]=[];
  const detector={configured:()=>false,check:async()=>{throw Error('unconfigured');}};
  const service=new ModerationService([{ref:'legacy',mode:'observe'},{ref:'v',mode:'enforce',version:'8'}],detector,{save:async r=>{records.push(r);}});
  assert.deepEqual(service.describe('legacy'), {ref:'legacy',configured:true,available:false,mode:'observe',source:'business_configuration'});
  for (const version of ['', 'with space', '<script>', 'a'.repeat(101), 8])
    assert.throws(()=>new ModerationService([{ref:'v',mode:'observe',version:version as string}],detector,{save:async()=>{}}), /invalid_guardrail_policies/);
  const running=new ModerationService([{ref:'v',mode:'observe',version:'8'}],{check:async()=>({suggestion:'pass',request_id:null,labels:[],risk_level:null})},{save:async r=>{records.push(r);}});
  await running.check({operation_id:'op',request_id:'r',tenant_id:'t',account_id:'a',model_id:'m',model_version:'1',policy_ref:'v',direction:'input',input_attribution:'current_user',text:'hello'});
  assert.equal(records[0].raw.policy_version,'8');
  assert.equal(records[0].raw.model_version,'1');
  await service.check({operation_id:'legacy-op',request_id:'legacy-r',tenant_id:'t',account_id:'a',model_id:'m',model_version:'1',policy_ref:'legacy',direction:'output',text:'hello'});
  assert.equal(Object.hasOwn(records[1].raw,'policy_version'), false);
  await service.check({operation_id:'unavailable-op',request_id:'unavailable-r',tenant_id:'t',account_id:'a',model_id:'m',model_version:'1',policy_ref:'v',direction:'output',text:'hello'});
  assert.equal(records[2].raw.policy_version, '8');
  assert.equal(records[2].raw.failure_reason, 'policy_unavailable');
});

test('admin price view maps denied roles before reading the peer', async () => {
  const {modelGuardrailAdminView}=await import('../../src/api/moderation/model-view.js');
  const {BusinessError}=await import('../../src/api/errors.js');
  const service=new ModerationService([], {configured:()=>false,check:async()=>{throw Error('unused');}}, {save:async()=>{}});
  for (const role of ['dealer','admin']) {
    await assert.rejects(modelGuardrailAdminView({role},async()=>{throw Error('unauthorized peer read');},service),
      (error:unknown)=>error instanceof BusinessError && error.status===403 && error.code==='permission_denied');
  }
});

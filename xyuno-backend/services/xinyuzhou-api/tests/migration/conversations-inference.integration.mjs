import test from 'node:test';
import assert from 'node:assert/strict';
import {runtimeFixture} from '../helpers/runtime-fixture.mjs';
// 固定真实装配下会话服务拿到的是组合根里的推理执行器：创建会话必须调用它的 budget，并按返回的预算校验上下文。
// 业务层以 inference 是否存在区分「按预算校验」与「固定上下文校验」两条分支，注入方式变化不得改变走哪条。
const work={kind:'character',name:'图书管理员',content:{identity:'图书馆管理员',opening:'开场白'}};
test('创建会话使用装配时注入的推理执行器校验预算',async t=>{
 const budgets=[];let budget={budget:12000,promptBudget:9100,inputBudget:2900,applicationCharacters:0};
 const inference={budget:async(account,configuration,signal,model)=>{budgets.push({account:account.id,credential:account.credential,configuration,model,aborted:signal.aborted});return budget;},
  generate:async()=>({text:'测试回复',finish_reason:'stop',request_id:'fixture'}),cancel:async()=>{}};
 const f=await runtimeFixture(t,{inference});
 const json=async response=>({status:response.status,body:await response.json()});
 const created=await json(await f.request('/api/v1/works',{method:'POST',body:work}));
 assert.equal(created.status,200);
 const create=body=>f.request('/api/v1/conversations',{method:'POST',body}).then(json);
 await t.test('预算充足：调用一次 budget，参数为账号、配置、模型，并成功创建',async()=>{
  budgets.length=0;
  const result=await create({work_id:created.body.id,configuration_id:'test'});
  assert.equal(result.status,200);
  assert.equal(budgets.length,1);
  assert.equal(budgets[0].configuration,'test');
  assert.equal(budgets[0].model,'qwen3.7-plus');
  assert.equal(budgets[0].credential,f.token('alice'));
  assert.equal(budgets[0].aborted,false);
 });
 await t.test('预算过小：按注入执行器返回的预算拒绝创建，不写入会话',async()=>{
  budgets.length=0;budget={budget:1,promptBudget:1,inputBudget:1,applicationCharacters:0};
  const before=(await f.db.query('SELECT count(*)::int n FROM conversations')).rows[0].n;
  const result=await create({work_id:created.body.id,configuration_id:'test'});
  assert.equal(budgets.length,1);
  assert.ok(result.status>=400,'创建被拒绝：'+JSON.stringify(result));
  assert.equal((await f.db.query('SELECT count(*)::int n FROM conversations')).rows[0].n,before);
 });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';
// PG13：/profile 的 facts 按 id 升序，默认 200 条，facts_limit / facts_cursor 向后翻页；已删除的事实不在其中。
test('画像事实分页：默认上限、翻页不重不漏、删除的不在列、非法参数、账号隔离、写入接口不变',async t=>{
 const f=await endpointFixture(t,'profile_fact_pages');
 const alice=(await f.account('alice')).account_id,bob=(await f.account('bob')).account_id;
 const get=(suffix='',actor='alice',expect={})=>f.call('GET','/api/v1/profile'+suffix,undefined,{actor,...expect});
 const statuses=['confirmed','inferred','disabled','deleted'];
 for(let i=0;i<450;i++)await f.db.query("INSERT INTO account_profiles(id,account_id,category,fact,status) VALUES($1,$2,'偏好',$3,$4)",['fact_'+String(i).padStart(4,'0'),alice,'事实'+i,statuses[i%4]]);
 await f.db.query("INSERT INTO account_profiles(id,account_id,category,fact,status) VALUES('fact_bob',$1,'偏好','别人的','confirmed')",[bob]);
 const all=(await f.db.query("SELECT id FROM account_profiles WHERE account_id=$1 AND status<>'deleted' ORDER BY id",[alice])).rows.map(r=>r.id);
 assert.equal(all.length,338);
 await t.test('没有参数：前 200 条，带 facts_has_more 与下一页游标；settings、revision 与元素结构不变',async()=>{
  const result=await get();
  assert.deepEqual(result.facts.map(x=>x.id),all.slice(0,200));
  assert.equal(result.facts_has_more,true);assert.equal(result.facts_next_cursor,all[199]);
  assert.equal(typeof result.revision,'number');assert.ok(result.settings&&typeof result.settings==='object');
  assert.deepEqual(Object.keys(result.facts[0]).sort(),['account_id','category','fact','id','revision','source_message_ids','status','updated_at']);
  assert.ok(result.facts.every(x=>x.status!=='deleted'));
 });
 await t.test('不足一页：全部返回，没有更多',async()=>{
  const result=await get('','bob');
  assert.deepEqual(result.facts.map(x=>x.id),['fact_bob']);assert.equal(result.facts_has_more,false);assert.equal(result.facts_next_cursor,null);
 });
 await t.test('按游标翻到末页：页间不重复不遗漏',async()=>{
  for(const size of [1,50,200]){
   let cursor='',ids=[],guard=0;
   for(;;){
    const result=await get('?facts_limit='+size+(cursor?'&facts_cursor='+encodeURIComponent(cursor):''));
    assert.ok(result.facts.length<=size);ids.push(...result.facts.map(x=>x.id));
    if(!result.facts_has_more){assert.equal(result.facts_next_cursor,null);break;}
    assert.equal(result.facts_next_cursor,result.facts.at(-1).id);cursor=result.facts_next_cursor;
    if(++guard>400)assert.fail('pagination does not terminate');
   }
   assert.deepEqual(ids,all,'facts_limit='+size);
  }
 });
 await t.test('非法 facts_limit / facts_cursor 一律 400 invalid_pagination',async()=>{
  assert.equal((await get('?facts_limit=200')).facts.length,200);
  for(const bad of ['0','201','-1','1.5','abc','1e1','0x10'])await get('?facts_limit='+bad,'alice',{status:400,code:'invalid_pagination'});
  await get('?facts_cursor='+'x'.repeat(161),'alice',{status:400,code:'invalid_pagination'});
  await get('?limit=0','alice');
 });
 await t.test('修改与删除事实的接口不变，删除后不再出现在列表',async()=>{
  const profile=await get('?facts_limit=1');
  const fact=profile.facts[0];
  const patched=await f.call('PATCH','/api/v1/profile/facts/'+fact.id,{revision:fact.revision,fact:'改过的事实'},{actor:'alice',route:'/api/v1/profile/facts/:id'});
  assert.equal(patched.fact,'改过的事实');
  await f.call('DELETE','/api/v1/profile/facts/'+fact.id,{revision:patched.revision},{actor:'alice',route:'/api/v1/profile/facts/:id'});
  assert.equal((await get('?facts_limit=1')).facts[0].id,all[1]);
 });
});

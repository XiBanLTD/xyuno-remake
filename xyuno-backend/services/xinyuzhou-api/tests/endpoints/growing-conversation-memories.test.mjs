import test from 'node:test';
import assert from 'node:assert/strict';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';
import {createConversation} from '../helpers/conversation-fixture.mjs';
// PG13：记忆按 id 升序，默认 200 条，limit / cursor 向后翻页。保存存档仍读取全部记忆。
test('会话记忆分页：默认上限、翻页不重不漏、停用记忆也在列、非法参数、写入后可见、权限隔离',async t=>{
 const f=await endpointFixture(t,'memory_pages');
 const {conversation,path}=await createConversation(f);
 const get=(suffix='',actor='alice',expect={})=>f.call('GET',path+'/memories'+suffix,undefined,{actor,...expect});
 for(let i=0;i<450;i++)await f.db.query("INSERT INTO conversation_memories(id,conversation_id,text,enabled) VALUES($1,$2,$3,$4)",['mem_'+String(i).padStart(4,'0'),conversation.id,'记忆'+i,i%3!==0]);
 const other=await createConversation(f);
 await f.db.query("INSERT INTO conversation_memories(id,conversation_id,text) VALUES('mem_other',$1,'别的会话')",[other.conversation.id]);
 const all=(await f.db.query('SELECT id FROM conversation_memories WHERE conversation_id=$1 ORDER BY id',[conversation.id])).rows.map(r=>r.id);
 await t.test('没有参数：前 200 条，带 has_more 与下一页游标，元素结构不变',async()=>{
  const result=await get();
  assert.deepEqual(result.items.map(m=>m.id),all.slice(0,200));
  assert.equal(result.has_more,true);assert.equal(result.next_cursor,all[199]);
  assert.deepEqual(Object.keys(result.items[0]).sort(),['client_ref','conversation_id','enabled','id','origin','revision','source_message_ids','text','updated_at']);
  assert.ok(result.items.some(m=>m.enabled===false),'停用的记忆也在列表里');
 });
 await t.test('不足一页：全部返回，没有更多',async()=>{
  const result=await f.call('GET',other.path+'/memories',undefined,{actor:'alice'});
  assert.deepEqual(result.items.map(m=>m.id),['mem_other']);assert.equal(result.has_more,false);assert.equal(result.next_cursor,null);
 });
 await t.test('按游标翻到末页：页间不重复不遗漏',async()=>{
  for(const size of [1,64,200]){
   let cursor='',ids=[],guard=0;
   for(;;){
    const result=await get('?limit='+size+(cursor?'&cursor='+encodeURIComponent(cursor):''));
    assert.ok(result.items.length<=size);ids.push(...result.items.map(m=>m.id));
    if(!result.has_more){assert.equal(result.next_cursor,null);break;}
    assert.equal(result.next_cursor,result.items.at(-1).id);cursor=result.next_cursor;
    if(++guard>500)assert.fail('pagination does not terminate');
   }
   assert.deepEqual(ids,all,'limit='+size);
  }
 });
 await t.test('非法 limit / cursor 一律 400 invalid_pagination；任意未知游标只是空页',async()=>{
  assert.equal((await get('?limit=200')).items.length,200);
  for(const bad of ['0','201','-1','1.5','abc','1e1','0x10'])await get('?limit='+bad,'alice',{status:400,code:'invalid_pagination'});
  await get('?cursor='+'x'.repeat(161),'alice',{status:400,code:'invalid_pagination'});
  assert.deepEqual((await get('?cursor=zzz')).items,[]);
 });
 await t.test('写入后列表可见，下一页顺序不变；其他账号与租户读不到',async()=>{
  const fresh=await f.call('GET',path,undefined,{actor:'alice'});
  const created=await f.call('POST',path+'/memories',{revision:fresh.revision,text:'新记忆'},{actor:'alice',route:path+'/memories'});
  assert.ok(created.id);
  const ids=[];for(let cursor='';;){const page=await get('?limit=200'+(cursor?'&cursor='+encodeURIComponent(cursor):''));ids.push(...page.items.map(m=>m.id));if(!page.has_more)break;cursor=page.next_cursor;}
  assert.equal(ids.length,451);assert.equal(ids.filter(id=>id===created.id).length,1);assert.deepEqual(ids,[...ids].sort());
  for(const actor of ['bob','carol'])await get('',actor,{status:404,code:'not_found'});
 });
});

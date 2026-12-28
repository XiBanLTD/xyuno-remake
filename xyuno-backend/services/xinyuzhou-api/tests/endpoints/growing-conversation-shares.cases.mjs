import test from 'node:test';
import assert from 'node:assert/strict';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';
import {createConversation} from '../helpers/conversation-fixture.mjs';
// PG13：分享列表按 created_at DESC, id DESC，默认 100 条，limit / cursor 向后翻页；已撤回的分享不在列表里，但可作游标。
test('会话分享分页：默认上限、翻页不重不漏、同时间戳按 id、撤回的游标、非法参数、权限隔离',async t=>{
 const f=await endpointFixture(t,'share_pages');
 const {conversation,path}=await createConversation(f);
 const alice=(await f.account('alice')).account_id;
 const get=(suffix='',actor='alice',expect={})=>f.call('GET',path+'/shares'+suffix,undefined,{actor,...expect});
 // 250 条有效、20 条已撤回；每 3 条共用一个时间戳，ids 与时间顺序相反，用来验证 (created_at,id) 倒序。
 for(let i=0;i<270;i++)await f.db.query("INSERT INTO conversation_shares(id,account_id,conversation_id,title,messages,active,created_at) VALUES($1,$2,$3,$4,'[]'::jsonb,$5,'2026-12-01T00:00:00Z'::timestamptz+make_interval(secs=>$6))",
  ['share_'+String(i%2?i:999-i).padStart(4,'0'),alice,conversation.id,'分享'+i,i%13!==0,Math.floor(i/3)+1]);
 const all=(await f.db.query('SELECT id FROM conversation_shares WHERE account_id=$1 AND conversation_id=$2 AND active ORDER BY created_at DESC,id DESC',[alice,conversation.id])).rows.map(r=>r.id);
 const withdrawn=(await f.db.query('SELECT id FROM conversation_shares WHERE NOT active ORDER BY created_at DESC,id DESC')).rows.map(r=>r.id);
 assert.ok(all.length>200&&withdrawn.length>10);
 await t.test('没有参数：最新 100 条，带 has_more 与下一页游标，元素结构不变',async()=>{
  const result=await get();
  assert.deepEqual(result.items.map(s=>s.id),all.slice(0,100));
  assert.equal(result.has_more,true);assert.equal(result.next_cursor,all[99]);
  assert.deepEqual(Object.keys(result.items[0]).sort(),['created_at','id','title']);
  assert.ok(result.items.every(s=>!withdrawn.includes(s.id)));
 });
 await t.test('不足一页：全部返回，没有更多',async()=>{
  const other=await createConversation(f);
  const empty=await f.call('GET',other.path+'/shares',undefined,{actor:'alice'});
  assert.deepEqual(empty,{items:[],has_more:false,next_cursor:null});
 });
 await t.test('按游标翻到末页：页间不重复不遗漏',async()=>{
  for(const size of [1,33,100]){
   let cursor='',ids=[],guard=0;
   for(;;){
    const result=await get('?limit='+size+(cursor?'&cursor='+encodeURIComponent(cursor):''));
    assert.ok(result.items.length<=size);ids.push(...result.items.map(s=>s.id));
    if(!result.has_more){assert.equal(result.next_cursor,null);break;}
    assert.equal(result.next_cursor,result.items.at(-1).id);cursor=result.next_cursor;
    if(++guard>300)assert.fail('pagination does not terminate');
   }
   assert.deepEqual(ids,all,'limit='+size);
  }
 });
 await t.test('已撤回的分享仍可作游标；新建的分享排在最前',async()=>{
  const middle=withdrawn[5];
  const rows=(await f.db.query('SELECT id FROM conversation_shares WHERE account_id=$1 AND conversation_id=$2 AND active AND (created_at,id)<(SELECT created_at,id FROM conversation_shares WHERE id=$3) ORDER BY created_at DESC,id DESC LIMIT 5',[alice,conversation.id,middle])).rows.map(r=>r.id);
  assert.deepEqual((await get('?limit=5&cursor='+middle)).items.map(s=>s.id),rows);
  const created=await f.call('POST',path+'/shares',{title:'新分享',message_ids:[(await f.db.query('SELECT id FROM messages WHERE conversation_id=$1 ORDER BY seq LIMIT 1',[conversation.id])).rows[0].id]},{actor:'alice',route:path+'/shares'});
  assert.equal((await get()).items[0].id,created.id);
 });
 await t.test('非法 limit / cursor 一律 400 invalid_pagination；别人的、别的会话的分享不能作游标',async()=>{
  assert.equal((await get('?limit=100')).items.length,100);
  for(const bad of ['0','101','-1','1.5','abc','1e1','0x10'])await get('?limit='+bad,'alice',{status:400,code:'invalid_pagination'});
  await get('?cursor='+'x'.repeat(161),'alice',{status:400,code:'invalid_pagination'});
  await get('?cursor=share_missing','alice',{status:400,code:'invalid_pagination'});
  const foreign=await createConversation(f,'bob');
  await f.db.query("INSERT INTO conversation_shares(id,account_id,conversation_id,title,messages) VALUES('share_bob',$1,$2,'别人','[]'::jsonb)",[(await f.account('bob')).account_id,foreign.conversation.id]);
  await get('?cursor=share_bob','alice',{status:400,code:'invalid_pagination'});
 });
 await t.test('其他账号与租户读不到该会话的分享',async()=>{
  for(const actor of ['bob','carol'])await get('',actor,{status:404,code:'not_found'});
 });
});

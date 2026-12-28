import test from 'node:test';
import assert from 'node:assert/strict';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';
import {createConversation} from '../helpers/conversation-fixture.mjs';
// PG13：候选默认返回最近 100 条（页内升序），limit / cursor 向更早翻页；view?candidates=all 同样只带最近 100 条。
test('会话候选分页：默认上限、翻页不重不漏、同时间戳按 id、非法参数、已隐藏候选、权限隔离',async t=>{
 const f=await endpointFixture(t,'candidate_pages');
 const {conversation,anchor,path}=await createConversation(f);
 const other=await createConversation(f);
 const get=(suffix='',actor='alice',expect={})=>f.call('GET',path+'/candidates'+suffix,undefined,{actor,...expect});
 // 一个被回溯隐藏的锚点：它的候选不出现在任何一页里。
 await f.db.query("INSERT INTO messages(id,conversation_id,seq,role,content,active) VALUES('hidden-anchor',$1,90,'user','旧',false)",[conversation.id]);
 await f.db.query("INSERT INTO message_candidates(id,conversation_id,anchor_message_id,content,source_revision) VALUES('cand_hidden',$1,'hidden-anchor','隐藏',0)",[conversation.id]);
 // 250 条；每 3 条共用一个时间戳，ids 与插入顺序相反，用来验证 (created_at,id) 排序。
 for(let i=0;i<250;i++)await f.db.query("INSERT INTO message_candidates(id,conversation_id,anchor_message_id,content,source_revision,created_at) VALUES($1,$2,$3,$4,0,'2026-12-01T00:00:00Z'::timestamptz+make_interval(secs=>$5))",
  ['cand_'+String(999-i).padStart(4,'0'),conversation.id,anchor,'候选'+i,Math.floor(i/3)+1]);
 await f.db.query("INSERT INTO message_candidates(id,conversation_id,anchor_message_id,content,source_revision) VALUES('cand_other',$1,$2,'别的会话',0)",[other.conversation.id,other.anchor]);
 const all=(await f.db.query("SELECT id FROM message_candidates WHERE conversation_id=$1 AND anchor_message_id=$2 ORDER BY created_at,id",[conversation.id,anchor])).rows.map(r=>r.id);
 assert.equal(all.length,250);
 await t.test('没有参数：最近 100 条升序，带 has_more 与更早一页的游标，元素结构不变',async()=>{
  const result=await get();
  assert.deepEqual(result.items.map(c=>c.id),all.slice(-100));
  assert.equal(result.has_more,true);assert.equal(result.next_cursor,all[150]);
  assert.deepEqual(Object.keys(result.items[0]).sort(),['anchor_message_id','content','conversation_id','created_at','id','job_id','source_revision','state_snapshot']);
 });
 await t.test('候选不足一页：全部返回，没有更多；隐藏锚点的候选不出现',async()=>{
  const result=await f.call('GET',other.path+'/candidates',undefined,{actor:'alice'});
  assert.deepEqual(result.items.map(c=>c.id),['cand_other']);assert.equal(result.has_more,false);assert.equal(result.next_cursor,null);
  const ids=new Set();for(let cursor='';;){const page=await get('?limit=100'+(cursor?'&cursor='+cursor:''));page.items.forEach(c=>ids.add(c.id));if(!page.has_more)break;cursor=page.next_cursor;}
  assert.equal(ids.has('cand_hidden'),false);assert.equal(ids.size,250);
 });
 await t.test('按游标一路翻到最早：页内升序、页间不重复不遗漏',async()=>{
  for(const size of [1,9,100]){
   let cursor='',pages=[],guard=0;
   for(;;){
    const result=await get('?limit='+size+(cursor?'&cursor='+encodeURIComponent(cursor):''));
    assert.ok(result.items.length<=size);pages.unshift(result.items.map(c=>c.id));
    if(!result.has_more){assert.equal(result.next_cursor,null);break;}
    assert.equal(result.next_cursor,result.items[0].id);cursor=result.next_cursor;
    if(++guard>300)assert.fail('pagination does not terminate');
   }
   assert.deepEqual(pages.flat(),all,'limit='+size);
  }
 });
 await t.test('view?candidates=all 只带最近 100 条并带翻页字段；candidates=latest 不变',async()=>{
  const view=await f.call('GET',path+'/view?candidates=all',undefined,{actor:'alice'});
  assert.deepEqual(view.candidates.items.map(c=>c.id),all.slice(-100));assert.equal(view.candidates.has_more,true);
  const latest=await f.call('GET',path+'/view?candidates=latest',undefined,{actor:'alice'});
  assert.deepEqual(Object.keys(latest.candidates),['items']);
 });
 await t.test('非法 limit / cursor 一律 400 invalid_pagination',async()=>{
  assert.equal((await get('?limit=100')).items.length,100);
  for(const bad of ['0','101','-1','1.5','abc','1e1','0x10'])await get('?limit='+bad,'alice',{status:400,code:'invalid_pagination'});
  await get('?cursor='+'x'.repeat(161),'alice',{status:400,code:'invalid_pagination'});
  await get('?cursor=cand_missing','alice',{status:400,code:'invalid_pagination'});
  await get('?cursor=cand_other','alice',{status:400,code:'invalid_pagination'});
 });
 await t.test('其他账号与租户读不到该会话的候选',async()=>{
  for(const actor of ['bob','carol'])await get('',actor,{status:404,code:'not_found'});
 });
});

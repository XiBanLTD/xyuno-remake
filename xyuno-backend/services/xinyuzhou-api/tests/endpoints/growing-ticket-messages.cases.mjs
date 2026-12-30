import test from 'node:test';
import assert from 'node:assert/strict';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';
// PG13：工单详情的 messages 默认只返回最近 100 条，message_limit / message_cursor 向更早翻页。
// 参数名、默认值与翻页方向见 docs/PG13_GROWING_COLLECTIONS_20261228.md 2.1。
test('工单详情消息分页：默认上限、翻页不重不漏、同时间戳按 id、非法参数、权限与租户隔离',async t=>{
 const f=await endpointFixture(t,'ticket_message_pages');
 const call=(actor,method,path,body,expect={})=>f.call(method,path,body,{actor,...expect});
 const base='/api/v1/support/tickets';
 const ticket=await call('alice','POST',base,{subject:'分页',text:'第一条'});
 const small=await call('alice','POST',base,{subject:'很短',text:'只有一条'});
 // 250 条再加上创建时的一条；每 3 条共用一个时间戳，ids 与插入顺序相反，用来验证 (created_at,id) 排序。
 for(let i=0;i<250;i++)await f.db.query("INSERT INTO product_ticket_messages(id,ticket_id,author_id,author_role,text,created_at) VALUES($1,$2,'alice',$3,$4,'2026-12-01T00:00:00Z'::timestamptz+make_interval(secs=>$5))",
  ['support_msg_'+String(999-i).padStart(4,'0'),ticket.id,i%2?'operator':'user','消息'+i,Math.floor(i/3)+1]);
 const all=(await f.db.query('SELECT id FROM product_ticket_messages WHERE ticket_id=$1 ORDER BY created_at,id',[ticket.id])).rows.map(row=>row.id);
 assert.equal(all.length,251);
 const detail=(query='',actor='alice',expect={})=>call(actor,'GET',base+'/'+ticket.id+query,undefined,expect);
 await t.test('没有参数：最近 100 条按时间升序，带 has_more 与更早一页的游标，原有字段不变',async()=>{
  const result=await detail();
  assert.equal(result.id,ticket.id);assert.equal(result.subject,'分页');
  assert.deepEqual(result.messages.map(m=>m.id),all.slice(-100));
  assert.equal(result.messages_has_more,true);assert.equal(result.messages_next_cursor,all[151]);
  assert.deepEqual(Object.keys(result.messages[0]).sort(),['attachments','author_id','author_role','context','created_at','id','text','ticket_id']);
 });
 await t.test('消息不足一页：全部返回，没有更多',async()=>{
  const result=await call('alice','GET',base+'/'+small.id);
  assert.equal(result.messages.length,1);assert.equal(result.messages_has_more,false);assert.equal(result.messages_next_cursor,null);
 });
 await t.test('按游标一路翻到最早：每页内升序、页间不重复不遗漏',async()=>{
  for(const size of [1,7,40,100]){
   let cursor='',pages=[],guard=0;
   for(;;){
    const result=await detail('?message_limit='+size+(cursor?'&message_cursor='+encodeURIComponent(cursor):''));
    assert.ok(result.messages.length<=size);pages.unshift(result.messages.map(m=>m.id));
    if(!result.messages_has_more){assert.equal(result.messages_next_cursor,null);break;}
    assert.equal(result.messages_next_cursor,result.messages[0].id);cursor=result.messages_next_cursor;
    if(++guard>300)assert.fail('pagination does not terminate');
   }
   assert.deepEqual(pages.flat(),all,'message_limit='+size);
  }
 });
 await t.test('message_limit=100 可用，越界、非整数、非十进制以及非法游标一律 400 invalid_pagination',async()=>{
  assert.equal((await detail('?message_limit=100')).messages.length,100);
  for(const bad of ['0','101','-1','1.5','abc','1e1','0x10','9007199254740993'])await detail('?message_limit='+bad,'alice',{status:400,code:'invalid_pagination'});
  await detail('?message_cursor='+'x'.repeat(161),'alice',{status:400,code:'invalid_pagination'});
  await detail('?message_cursor=support_msg_missing','alice',{status:400,code:'invalid_pagination'});
  const other=(await call('alice','GET',base+'/'+small.id)).messages[0].id;
  await detail('?message_cursor='+other,'alice',{status:400,code:'invalid_pagination'});
 });
 await t.test('PATCH 返回的详情同样只带最近 100 条；非法参数在改状态前被拒绝，状态不变',async()=>{
  await call('alice','PATCH',base+'/'+ticket.id+'?message_limit=0',{status:'closed'},{status:400,code:'invalid_pagination'});
  assert.equal((await detail()).status,'open');
  const closed=await call('alice','PATCH',base+'/'+ticket.id+'?message_limit=5',{status:'closed'});
  assert.equal(closed.status,'closed');assert.deepEqual(closed.messages.map(m=>m.id),all.slice(-5));assert.equal(closed.messages_has_more,true);
 });
 await t.test('他人与其他租户读不到：带游标也是 404',async()=>{
  for(const actor of ['bob','carol'])await detail('?message_cursor='+all[10],actor,{status:404});
 });
 await t.test('管理端详情使用同样的参数；运营范围外的租户仍是 404',async()=>{
  const path='/admin/v1/product/tickets/'+ticket.id;
  const result=await call('root','GET',path);
  assert.deepEqual(result.messages.map(m=>m.id),all.slice(-100));assert.equal(result.messages_has_more,true);assert.equal(result.messages_next_cursor,all[151]);
  const older=await call('root','GET',path+'?message_limit=30&message_cursor='+all[151]);
  assert.deepEqual(older.messages.map(m=>m.id),all.slice(121,151));assert.equal(older.messages_next_cursor,all[121]);
  await call('root','GET',path+'?message_limit=101',undefined,{status:400,code:'invalid_pagination'});
  const foreign=await call('carol','POST',base,{subject:'另租户',text:'证据'});
  await call('dealer','GET','/admin/v1/product/tickets/'+foreign.id,undefined,{status:404});
 });
});

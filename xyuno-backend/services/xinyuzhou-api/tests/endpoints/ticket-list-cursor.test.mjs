import test from 'node:test';
import assert from 'node:assert/strict';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';
// Q12（D3 用户 2026-12-28 授权）：管理端工单列表默认顺序是「未读在前，再按创建时间、id」。游标按请求开始时刻的已读状态排序，
// 翻页期间打开工单（标记已读）不会让工单换组，因此不重复、不遗漏。
const ids=value=>value.items.map(item=>item.id);
test('管理端工单列表翻页期间打开工单：不重复、不遗漏，已读状态仍如实显示',async t=>{
 const f=await endpointFixture(t,'ticket_list_cursor');
 await f.account('alice');
 const admin=(path,expect={})=>f.call('GET','/admin/v1/product/tickets'+path,undefined,{actor:'root',...expect});
 const created=[];
 for(let i=1;i<=6;i++)created.push((await f.call('POST','/api/v1/support/tickets',{subject:'工单'+i,text:'内容'+i},{actor:'alice'})).id);
 // t1 在列表开始前已读：位于已读组，其余为未读组。
 await f.call('GET','/admin/v1/product/tickets/'+created[0],undefined,{actor:'root'});
 const reference=ids(await admin('?limit=100'));
 assert.deepEqual(reference,[...created.slice(1),created[0]],'未读在前，再按创建时间');
 const walk=async(opened)=>{
  const seen=[];let cursor='';
  for(let guard=0;guard<10;guard++){
   const page=await admin('?limit=2'+(cursor?'&cursor='+encodeURIComponent(cursor):''));
   seen.push(...ids(page));
   for(const item of page.items){assert.equal('cursor_read' in item||'cursor_as_of' in item||'cursor_created_at' in item,false,'内部游标列不外露');}
   if(page.next_cursor===null)break;
   cursor=page.next_cursor;
   if(guard===0)for(const id of opened)await f.call('GET','/admin/v1/product/tickets/'+id,undefined,{actor:'root'});
  }
  return seen;
 };
 // 翻第一页后打开已经看过的 t2 与尚未看到的 t5：旧游标会让 t2 换到已读组而再次出现。
 const seen=await walk([created[1],created[4]]);
 assert.deepEqual(seen,reference,'翻页期间打开工单后：顺序与开始时一致，不重复、不遗漏');
 // 列表里已读状态是当前值。
 const after=await admin('?limit=100');
 assert.deepEqual(after.items.map(item=>[item.id,item.is_read]),[[created[2],false],[created[3],false],[created[5],false],[created[0],true],[created[1],true],[created[4],true]]);
});

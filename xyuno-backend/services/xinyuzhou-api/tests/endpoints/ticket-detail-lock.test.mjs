import test from 'node:test';
import assert from 'node:assert/strict';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';
// Q10（D3 用户 2026-12-28 授权）：工单详情 GET 不再对工单行加 FOR UPDATE。用另一连接持有该行的行锁，
// 读详情不应被阻塞；标记已读只在需要写时才触及该行；PATCH 仍然先锁行。
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const settles=async(promise,ms=3000)=>Promise.race([promise.then(value=>({value})),wait(ms).then(()=>'blocked')]);
test('工单详情 GET 不被行锁阻塞，已读标记结果不变',async t=>{
 const f=await endpointFixture(t,'ticket_detail_lock');
 await f.account('alice');
 const ticket=await f.call('POST','/api/v1/support/tickets',{subject:'读锁',text:'内容'},{actor:'alice'});
 const adminGet=()=>f.call('GET','/admin/v1/product/tickets/'+ticket.id,undefined,{actor:'root'});
 const userGet=()=>f.call('GET','/api/v1/support/tickets/'+ticket.id,undefined,{actor:'alice'});
 const readAt=async()=>(await f.db.query('SELECT operator_read_at::text AS at FROM product_tickets WHERE id=$1',[ticket.id])).rows[0].at;
 const holdLock=async()=>{
  const holder=await f.db.connect();
  await holder.query('BEGIN');await holder.query('SELECT id FROM product_tickets WHERE id=$1 FOR UPDATE',[ticket.id]);
  return {release:async()=>{await holder.query('ROLLBACK');holder.release();}};
 };
 await t.test('用户端详情 GET 在他人持有行锁时仍立即返回',async()=>{
  const lock=await holdLock();
  try{
   const result=await settles(userGet());
   assert.notEqual(result,'blocked','GET 不应等待行锁');assert.equal(result.value.id,ticket.id);
  }finally{await lock.release();}
 });
 await t.test('用户端 PATCH 仍先锁行：持锁期间等待，释放后完成',async()=>{
  const lock=await holdLock();
  const patch=f.call('PATCH','/api/v1/support/tickets/'+ticket.id,{status:'closed'},{actor:'alice'});
  try{assert.equal(await settles(patch,1000),'blocked');}finally{await lock.release();}
  assert.equal((await patch).status,'closed');
  await f.call('PATCH','/api/v1/support/tickets/'+ticket.id,{status:'open'},{actor:'alice'});
 });
 await t.test('管理端详情：两个并发读者都得到已读，已读时间只写一次',async()=>{
  assert.equal(await readAt(),null);
  const [first,second]=await Promise.all([adminGet(),adminGet()]);
  assert.deepEqual([first.is_read,second.is_read],[true,true]);
  const stored=await readAt();assert.notEqual(stored,null);
  assert.equal((await adminGet()).is_read,true);
  assert.equal(await readAt(),stored,'再次读取不改写已读时间');
 });
 await t.test('管理端详情：已读工单在他人持有行锁时仍立即返回',async()=>{
  const lock=await holdLock();
  try{
   const result=await settles(adminGet());
   assert.notEqual(result,'blocked','已读工单的 GET 不应等待行锁');assert.deepEqual([result.value.id,result.value.is_read],[ticket.id,true]);
  }finally{await lock.release();}
 });
});

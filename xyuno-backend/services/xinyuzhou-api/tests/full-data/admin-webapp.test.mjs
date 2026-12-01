import test from 'node:test';
import assert from 'node:assert/strict';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';
test('business admin frontend reads accounts and handles rejected access over HTTP',async t=>{
 const f=await endpointFixture(t,'admin-webapp');
 assert.ok(f.adminBase);
 const {adminRequest,ApiError}=await import(new URL('../../../../../xyuno-business-admin/src/live/infra/api.ts',import.meta.url).href);
 const original=globalThis.fetch;
 // Resolve browser-relative URLs against the isolated admin listener.
 globalThis.fetch=(url,init)=>original(typeof url==='string' && url.startsWith('/admin/v1/')?new URL(url,f.adminBase):url,init);
 try{
  const accounts=await adminRequest(f.token('root'),'product/accounts');
  assert.ok(accounts.items.length);
  const created=await adminRequest(f.token('dealer'),'product/catalog','POST',{
   name:'隔离验收商品',kind:'credits',price:0,config:{credits:1}
  });
  assert.ok(created.id);
  let cursor='',found=false;
  const seen=new Set();
  do {
   assert.ok(!seen.has(cursor),'catalog pagination advances');seen.add(cursor);
   const page=await adminRequest(f.token('dealer'),'product/catalog?limit=100&cursor='+encodeURIComponent(cursor));
   found=page.items.some(row=>row.id===created.id && row.name==='隔离验收商品');
   cursor=page.next_cursor ?? '';
  } while(!found && cursor);
  assert.ok(found,'created item appears in the same catalog list used by the UI');
  await assert.rejects(adminRequest('invalid-fixture-token','product/accounts'),e=>e instanceof ApiError && e.status===401 && Boolean(e.code));
 }finally{globalThis.fetch=original;}
});

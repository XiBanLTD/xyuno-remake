import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';

test('stored wallet: concurrent payment/refund, cross-tenant denial and database fault rollback', {timeout:120000},async t=>{
 assert(process.env.XYUNO_ENDPOINT_DATA_SEED,'This suite requires the disposable full-data seed');
 const f=await endpointFixture(t,'stored-ledger');
 const account=(await f.db.query(`SELECT a.id,a.tenant_id,a.upstream_user_id FROM accounts a JOIN billing.wallets w ON w.tenant_id=a.tenant_id AND w.user_id=a.upstream_user_id LEFT JOIN product_safety s ON s.account_id=a.id WHERE a.product_status='active' AND NOT COALESCE(s.youth_enabled,false) AND a.tenant_id NOT IN ('tenant-a','tenant-b') ORDER BY a.id LIMIT 1`)).rows[0];
 assert(account,'Stored eligible account and wallet must exist');
 const token='sk-stored-wallet-'+randomUUID();f.identities.set(token,{tenant_id:account.tenant_id,user_id:account.upstream_user_id,application_id:'app-fixture',token_id:'stored-wallet-fixture',scopes:['history:read','history:write','chat:text']});
 const call=(method,path,body,options={})=>f.call(method,'/api/v1'+path,body,{actor:token,route:'/api/v1'+path.replace(/\/orders\/[^/]+/,'/orders/:id'),...options});
 const wallet=async()=> (await f.db.query('SELECT balance::text,held::text FROM billing.wallets WHERE tenant_id=$1 AND user_id=$2',[account.tenant_id,account.upstream_user_id])).rows[0];
 const before=await wallet();
 const product=await f.call('POST','/admin/v1/product/catalog',{tenant_id:account.tenant_id,name:'stored-wallet acceptance',kind:'credits',price:0,config:{credits:12345}},{actor:'root',route:'/admin/v1/product/catalog'});
 const order=await call('POST','/commerce/orders',{product_id:product.id});
 await call('POST','/commerce/orders/'+order.id+'/pay-sandbox',{}, {actor:'bob',status:404,code:'not_found'});
 assert(JSON.stringify(await wallet())===JSON.stringify(before),'Denied payment leaves stored wallet unchanged');
 await Promise.all(Array.from({length:12},()=>call('POST','/commerce/orders/'+order.id+'/pay-sandbox',{})));
 const paid=await wallet();assert(BigInt(paid.balance)===BigInt(before.balance)+12345n&&paid.held===before.held,'One credit, existing held funds unchanged');
 const creditCount=(await f.db.query("SELECT count(*)::int AS n FROM billing.entries WHERE tenant_id=$1 AND user_id=$2 AND operation_id=$3",[account.tenant_id,account.upstream_user_id,'adjust:order:'+order.id])).rows[0].n;
 assert.equal(creditCount,1);
 await Promise.all(Array.from({length:12},()=>call('POST','/commerce/orders/'+order.id+'/refund',{})));
 assert(JSON.stringify(await wallet())===JSON.stringify(before),'Concurrent refunds restore stored balance and held exactly');
 assert.equal((await f.db.query('SELECT count(*)::int AS n FROM billing.entries WHERE tenant_id=$1 AND user_id=$2 AND operation_id=$3',[account.tenant_id,account.upstream_user_id,'adjust:order-refund:'+order.id])).rows[0].n,1);
 // Inject a real PostgreSQL division-by-zero at the final order write, after the
 // ledger credit ran, using the same transaction connection. No schema changes.
 const failedOrder=await call('POST','/commerce/orders',{product_id:product.id});const key=randomUUID();
 const nativeConnect=f.db.connect.bind(f.db);let injected=0;
 // Wrap the returned facade without assigning to it: its Proxy forwards writes
 // to pg.Client, so assigning query would recursively re-enter the serial queue.
 f.db.connect=async()=>{const c=await nativeConnect();const query=c.query;return new Proxy(c,{get(target,property){if(property!=='query')return Reflect.get(target,property);return function(command,...args){const text=typeof command==='string'?command:command.text;const values=Array.isArray(args[0])?args[0]:command.values||[];if(!injected&&/update\s+"?product_orders"?/i.test(text)&&text.includes('paid')&&values.includes(failedOrder.id)){injected++;return query.call(c,'SELECT 1/0');}return query.call(c,command,...args);};}});};
 try{
  const response=await fetch(f.base+'/api/v1/commerce/orders/'+failedOrder.id+'/pay-sandbox',{method:'POST',signal:AbortSignal.timeout(15000),headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','Idempotency-Key':key},body:'{}'});
  const result=await response.json();
  f.record({method:'POST',route:'/api/v1/commerce/orders/:id/pay-sandbox',expectedStatus:500,actualStatus:response.status,passed:response.status===500,assertions:['injected database failure after ledger credit']});assert.equal(response.status,500);assert.equal(injected,1);
 }finally{f.db.connect=nativeConnect;}
 assert(JSON.stringify(await wallet())===JSON.stringify(before),'Late DB error rolls back wallet credit');
 assert.equal((await f.db.query('SELECT count(*)::int AS n FROM billing.entries WHERE tenant_id=$1 AND user_id=$2 AND operation_id=$3',[account.tenant_id,account.upstream_user_id,'adjust:order:'+failedOrder.id])).rows[0].n,0);
 assert.equal((await f.db.query('SELECT status FROM product_orders WHERE id=$1',[failedOrder.id])).rows[0].status,'pending');
 assert.equal((await f.db.query('SELECT count(*)::int AS n FROM idempotency WHERE account_id=$1 AND key=$2',[account.id,key])).rows[0].n,0);
 await call('POST','/commerce/orders/'+failedOrder.id+'/pay-sandbox',{}, {key});
 await call('POST','/commerce/orders/'+failedOrder.id+'/refund',{});
 assert(JSON.stringify(await wallet())===JSON.stringify(before),'Retry same key after rollback succeeds without double effect');
});

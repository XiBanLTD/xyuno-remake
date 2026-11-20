import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';

test('dual-database operations: account and ticket contention; committed withdrawal retries on another Client',async t=>{
 assert.ok(process.env.XYUNO_ENDPOINT_DATA_SEED,'Requires an isolated restored-data fixture');
 assert.equal(process.env.XYUNO_SPLIT_ENDPOINTS,'1');
 const f=await endpointFixture(t,'admin-command-retry',{secondAdminPeer:true});
 const admin=(method,path,body,options={})=>f.call(method,'/admin/v1/product'+path,body,{
  actor:'dealer',...options,route:'/admin/v1/product'+(options.route??path.split('?')[0]),
 });
 const user=(method,path,body,options={})=>f.call(method,'/api/v1'+path,body,{
  ...options,route:'/api/v1'+(options.route??path.split('?')[0]),
 });
 const count=async(sql,values)=>(await f.db.query(sql,values)).rows[0].n;
 const burst=work=>Promise.all(Array.from({length:8},work));

 // An original account and a populated support thread from the restored archive.
 const stored=(await f.db.query("SELECT id FROM accounts WHERE product_status='active' AND tenant_id NOT IN ('tenant-a','tenant-b') ORDER BY id LIMIT 1")).rows[0];
 assert.ok(stored);
 await admin('GET','/billing?account_id='+stored.id,undefined,{status:404,code:'not_found'});
 const accountAudits=()=>count("SELECT count(*)::int n FROM product_operations WHERE resource_id=$1 AND action='account_suspend'",[stored.id]);
 const beforeAudits=await accountAudits(), suspensionKey=randomUUID();
 const suspension={status:'suspended',reason:'双库隔离并发验证',expected_status:'active'};
 await burst(()=>admin('PATCH','/accounts/'+stored.id,suspension,{actor:'root',route:'/accounts/:id',key:suspensionKey}));
 assert.equal(await accountAudits(),beforeAudits+1);
 await admin('PATCH','/accounts/'+stored.id,suspension,{actor:'root',route:'/accounts/:id',status:409,code:'status_conflict'});
 await admin('PATCH','/accounts/'+stored.id,{status:'active',expected_status:'suspended'},{actor:'root',route:'/accounts/:id'});

 const ticket=(await f.db.query("SELECT t.id,a.tenant_id,a.upstream_user_id FROM product_tickets t JOIN accounts a ON a.id=t.account_id WHERE a.product_status='active' AND a.tenant_id NOT IN ('tenant-a','tenant-b') ORDER BY t.id LIMIT 1")).rows[0];
 assert.ok(ticket);
 const token='sk-stored-'+randomUUID();
 f.identities.set(token,{tenant_id:ticket.tenant_id,user_id:ticket.upstream_user_id,application_id:'app-fixture',token_id:'ticket-owner',scopes:['history:read','history:write']});
 await user('PATCH','/support/tickets/'+ticket.id,{status:'open'},{actor:token,route:'/support/tickets/:id'});
 const messages=()=>count('SELECT count(*)::int n FROM product_ticket_messages WHERE ticket_id=$1',[ticket.id]);
 const beforeMessages=await messages(), replyKey=randomUUID(), reply={text:'并发唯一回复'};
 const replies=await burst(()=>admin('POST','/tickets/'+ticket.id+'/messages',reply,{actor:'root',route:'/tickets/:id/messages',key:replyKey}));
 assert.equal(new Set(replies.map(item=>item.id)).size,1);
 assert.equal(await messages(),beforeMessages+1);

 // Construct a legitimate pending withdrawal through the public purchase flow.
 const alice=await f.account('alice');
 await user('POST','/creator/applications',{statement:'双库验收创作者'}).then(application=>
  admin('POST','/creators/'+application.id+'/decision',{status:'approved'},{route:'/creators/:id/decision'}));
 async function purchase(product){
  const order=await user('POST','/commerce/orders',{product_id:product.id},{actor:'bob'});
  await user('POST','/commerce/orders/'+order.id+'/pay-sandbox',{},{actor:'bob',route:'/commerce/orders/:id/pay-sandbox'});
 }
 await purchase(await admin('POST','/catalog',{name:'双库积分',kind:'credits',price:0,config:{credits:2000000}}));
 await purchase(await admin('POST','/catalog',{name:'双库分账',kind:'membership',price:1000000,config:{days:1},beneficiary_id:alice.account_id,share_bps:5000}));
 const earning=(await user('GET','/commerce/earnings')).items[0];
 await f.db.query("UPDATE product_earnings SET available_at=now()-interval '1 second' WHERE id=$1",[earning.id]);
 await admin('POST','/earnings/'+earning.id+'/settle',{},{route:'/earnings/:id/settle'});
 const balance=async()=>BigInt((await user('GET','/commerce/wallet')).balance);
 const initialBalance=await balance(),amount=100000;
 const withdrawal=await user('POST','/commerce/withdrawals',{amount});
 assert.equal(await balance(),initialBalance-BigInt(amount));
 const key=randomUUID(),decision={status:'rejected',reason:'退款验收'};
 const decide=(options={})=>admin('POST','/withdrawals/'+withdrawal.id+'/decision',decision,{route:'/withdrawals/:id/decision',key,...options});
 const refundCount=()=>count("SELECT count(*)::int n FROM billing.entries WHERE operation_id=$1",['adjust:withdrawal-refund:'+withdrawal.id]);
 // Force a PG error on the final idempotency insert, after the cross-schema refund.
 const ownerDb=f.reviewClient.business.db,connect=ownerDb.connect.bind(ownerDb);
 let injected=0;
 ownerDb.connect=async()=>{
  const client=await connect();
  return new Proxy(client,{get(target,property){
   if(property!=='query')return Reflect.get(target,property);
   return (sql,...args)=>{
    const text=typeof sql==='string'?sql:sql.text;
    const values=Array.isArray(args[0])?args[0]:sql.values;
    if(!injected && /insert into "product_admin_requests"/i.test(text) && values?.includes(key)){
     injected++;return client.query('SELECT 1/0');
    }
    return client.query(sql,...args);
   };
  }});
 };
 try{await decide({status:500});}finally{ownerDb.connect=connect;}
 assert.equal(injected,1);
 assert.equal(await refundCount(),0);
 assert.equal(await balance(),initialBalance-BigInt(amount));
 assert.equal((await f.db.query('SELECT status FROM product_withdrawals WHERE id=$1',[withdrawal.id])).rows[0].status,'pending');
 assert.equal(await count('SELECT count(*)::int n FROM product_operations WHERE resource_id=$1',[withdrawal.id]),0);
 assert.equal(await count('SELECT count(*)::int n FROM product_admin_requests WHERE request_id=$1',[key]),0);
 let dropped=0;
 const loseCommittedResponse=(req,res)=>{
  if(req.headers['idempotency-key']!==key)return;
  const end=res.end;
  res.end=function(...args){
   if(res.statusCode!==200)return end.apply(this,args);
   dropped++;
   return this;
  };
 };
 f.reviewClient.internal.prependListener('request',loseCommittedResponse);
 let unknown;
 try {unknown=await decide({status:504});}
 finally {f.reviewClient.internal.off('request',loseCommittedResponse);}
 assert.equal(dropped,1);
 assert.match(unknown.error.code,/result_unknown$/);
 assert.equal(await balance(),initialBalance);
 assert.equal(await refundCount(),1);
 // A restarted/fresh Client knows the result using only the original transaction DB.
 f.reviewPeer.origin=f.secondClientOrigin;
 let secondHops=0;
 const observe=req=>{if(req.headers['idempotency-key']===key)secondHops++;};
 f.server.internal.on('request',observe);
 try{
  const replays=await burst(()=>decide());
  assert.ok(replays.every(r=>r.id===withdrawal.id && r.status==='rejected'));
 }finally{f.server.internal.off('request',observe);}
 assert.equal(secondHops,8);
 assert.equal(await refundCount(),1);
 assert.equal(await balance(),initialBalance);
 assert.equal(await count('SELECT count(*)::int n FROM product_operations WHERE resource_id=$1',[withdrawal.id]),1);
 assert.equal(await count('SELECT count(*)::int n FROM product_admin_requests WHERE request_id=$1',[key]),1);
});

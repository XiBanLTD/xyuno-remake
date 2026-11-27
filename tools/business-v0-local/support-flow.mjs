import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {randomBytes,createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
export async function verifySupport({root,version,db,product,assets,storage,token,base}) {
 const browser=process.env.SUPPORT_FIXTURE_BROWSER==='1';
 const run='support_'+Date.now()+'_'+randomBytes(3).toString('hex'), accountId='acc_'+run,foreignId='acc_foreign_'+run;
 const tenant='support_local_'+version;
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES($1,$3,$1,$4),($2,$5,$2,$6)",[accountId,foreignId,tenant,JSON.stringify({name:`[本地客服${version}] 用户`}),tenant+'_foreign',JSON.stringify({name:'[本地客服] 外租户'})]);
 const account=(await db.query('SELECT * FROM accounts WHERE id=$1',[accountId])).rows[0];
 const user=async(path,method='GET',body,key=run+'_'+randomBytes(4).toString('hex'))=>product.handle({account,method,path:'/api/v1/support/tickets'+path,body,requestId:key});
 const admin=async(path,method='GET',body,key=run+'_reply',expected=200,auth=token)=>{
  const response=await fetch(base+'/admin/v1/product/tickets/'+path,{method,headers:{Authorization:'Bearer '+auth,'Content-Type':'application/json','Idempotency-Key':key},...(body?{body:JSON.stringify(body)}:{})});
  const data=await response.json();assert.equal(response.status,expected,JSON.stringify(data));return data && typeof data.code==='string' && 'data' in data ? data.data : data;
 };
 const sharp=createRequire(root+'/xyuno-backend/services/xinyuzhou-api/package.json')('sharp');
 const image=await sharp({create:{width:320,height:180,channels:3,background:'#d9e7ff'}}).composite([{input:Buffer.from('<svg width="320" height="180"><text x="24" y="100" font-size="28" fill="#243f77">Local support '+version+'</text></svg>')}]).png().toBuffer();
 const uploaded=await assets.upload(account,run+'_asset',{data:image.toString('base64')});
 const ticket=await user('','POST',{subject:`${browser?'[本地浏览器验收]':'[本地真实事务]'} 客服会话 ${version}`,text:'我想咨询附件中的使用问题。',attachments:[uploaded.id]});
 const other=(await db.query('INSERT INTO product_tickets(id,account_id,subject) VALUES($1,$2,$3) RETURNING *',['ticket_foreign_'+run,foreignId,'外租户工单'])).rows[0];
 const detail=await admin(ticket.id);assert.equal(detail.messages.length,1);assert.equal(detail.is_read,true);assert.deepEqual(detail.messages[0].attachments,[uploaded.id]);
 const signed=await admin(`${ticket.id}/assets/${uploaded.id}`);const imageResponse=await fetch(signed.url);assert.equal(imageResponse.status,200);assert.ok((await imageResponse.arrayBuffer()).byteLength>0);
 const tampered=new URL(signed.url);tampered.searchParams.set('signature','0'.repeat(64));assert.equal((await fetch(tampered)).status,403);
 await admin(`${other.id}/assets/${uploaded.id}`,'GET',undefined,undefined,404);
 const replyText=browser?'您好，已收到附件，请按说明操作，有问题可以继续追问。':'客服回复'.repeat(1000);const body={text:replyText}, key=run+'_operator';
 const replied=await admin(`${ticket.id}/messages`,'POST',body,key);assert.equal(replied.ticket_id,ticket.id);assert.equal(replied.author_role,'operator');
 assert.deepEqual(await admin(`${ticket.id}/messages`,'POST',body,key),replied);
 await admin(`${ticket.id}/messages`,'POST',{text:'变更的内容'},key,409);
 const textHash=text=>createHash('sha256').update(text).digest('hex');
 const receiptQuery=(requestId,text)=>new URLSearchParams({request_id:requestId,text_sha256:textHash(text)});
 const receiptPath=`${ticket.id}/receipt?`+receiptQuery(key,replyText);assert.ok(receiptPath.length<300);assert.ok(!receiptPath.includes(encodeURIComponent(replyText)));
 const receipt=await admin(receiptPath);assert.deepEqual(receipt,{found:true,result:replied});
 assert.deepEqual(await admin(`${ticket.id}/receipt?`+receiptQuery(run+'_absent',replyText)),{found:false});
 await admin(`${ticket.id}/receipt?`+receiptQuery(key,'不匹配'),'GET',undefined,undefined,409);
 const receiptRequest={method:'GET',path:`/admin/v1/product/tickets/${ticket.id}/receipt`,
   url:new URL('http://local/?'+receiptQuery(key,replyText))};
 if(version==='v1') receiptRequest.query={request_id:key,text_sha256:textHash(replyText)};
 const code=expected=>error=>error.code===expected;
 await assert.rejects(product.adminHandle({...receiptRequest,actor:{id:'foreign-op',role:'dealer',tenant_id:tenant+'_foreign'}}),code('not_found'));
 await assert.rejects(product.adminHandle({...receiptRequest,actor:{id:'user-op',role:'user'}}),code('forbidden'));
 const otherActor=await product.adminHandle({...receiptRequest,actor:{id:'other-op',role:'dealer',tenant_id:tenant}});assert.deepEqual(otherActor,{found:false});
 await assert.rejects(product.adminHandle({...receiptRequest,path:'/admin/v1/product/tickets/missing_ticket/receipt',actor:{id:'other-op',role:'dealer',tenant_id:tenant}}),code('not_found'));
 const readBack=await user('/'+ticket.id);assert.equal(readBack.status,'answered');assert.equal(readBack.messages.at(-1).text,replyText);
 const eventCount=Number((await db.query("SELECT count(*) n FROM product_events WHERE resource_id=$1 AND kind='support_reply'",[ticket.id])).rows[0].n);assert.equal(eventCount,1);
 const scoped='mk-ops-'+randomBytes(32).toString('hex');
 if(version==='v0') {
  await db.query('INSERT INTO review_ticket_operators(id,tenant_id,digest,expires_at) VALUES($1,$2,$3,now()+interval \'1 day\')',['op_'+run,tenant,createHash('sha256').update(scoped).digest('hex')]);
  await admin(`${other.id}/receipt?`+receiptQuery(key,replyText),'GET',undefined,undefined,404,scoped);
  const scopedKey=run+'_scoped';const scopedReply=await admin(`${ticket.id}/messages`,'POST',{text:'受限客服身份的普通回复'},scopedKey,200,scoped);
  assert.deepEqual(await admin(`${ticket.id}/receipt?`+receiptQuery(scopedKey,'受限客服身份的普通回复'),'GET',undefined,undefined,200,scoped),{found:true,result:scopedReply});
  assert.deepEqual(await admin(`${ticket.id}/receipt?`+receiptQuery(key,replyText),'GET',undefined,undefined,200,scoped),{found:false});
 }
 await user('/'+ticket.id+'/messages','POST',{text:'谢谢，我还有一个后续问题，请继续协助。',attachments:[]});
 const reopened=await user('/'+ticket.id);assert.equal(reopened.status,'open');assert.equal(reopened.operator_read_at,null);assert.equal(reopened.messages.at(-1).author_role,'user');
 const result={version,run,ticket_id:ticket.id,account_id:accountId,asset_id:uploaded.id,subject:ticket.subject,checks:['real asset upload prepare/put/finish and attachment reference','authorized admin attachment signature and private disk read','tampered signature rejected','unattached asset rejected','normal reply answered and user service readback','same-key replay and conflicting body rejected',browser?'short browser reply and SHA256 receipt':'4000 Chinese characters reply, short SHA256 receipt URL, exact user readback', 'read-only receipt found/missing/conflict and tenant/actor/nonexistent authorization','one support_reply event','user follow-up reopens and clears read marker'],coverage:'User side uses real ProductService and AssetsService transactions in isolated local DB. User HTTP/auth/client UI is not covered because gateway identity is unavailable. Admin operations use running HTTP.'};
 writeFileSync(`${root}/.runtime/business-v0-local/support-${version}-${browser?'browser':'verification'}.json`,JSON.stringify(result,null,2)+'\n',{mode:0o600});console.log(JSON.stringify(result));return result;
}

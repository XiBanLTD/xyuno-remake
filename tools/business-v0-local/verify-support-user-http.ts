// Real legacy browser SDK -> running legacy HTTP -> isolated PostgreSQL.
// Identity transport alone is an explicit local contract double, not a gateway.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {randomBytes,createHash,createHmac} from 'node:crypto';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../../',import.meta.url)).replace(/\/$/,'');
const runtime=root+'/.runtime/business-v0-local',legacy=root+'/../xyuno';
const require=createRequire(root+'/xyuno-backend/services/xinyuzhou-api/package.json');
const {Client}=require('pg'),{WebSocket}=require('ws'),sharp=require('sharp');
Bun.plugin({name:'legacy-sdk-existing-dependencies',setup(build){
 build.onResolve({filter:/^(parse5|css-tree)$/},({path})=>({path:require.resolve(path)}));
}});
const {GatewayApi}=await import(legacy+'/webapp2/src/services/api.ts');
const {BusinessWorkspace}=await import(legacy+'/webapp2/src/services/business.ts');
const meta=JSON.parse(readFileSync(runtime+'/baseline-metadata.json','utf8'));
assert.equal(meta.api,'http://127.0.0.1:18084');
const dsn=new URL(JSON.parse(readFileSync(root+'/.runtime/dev-admin/environment.json','utf8')).WEBAPP2_DATABASE_URL);
assert.equal(dsn.hostname,'localhost');assert.match(dsn.searchParams.get('host')!,/^\/private\/tmp\/xyuno-admin-pg-/);assert.match(meta.database,/^xyuno_v0_readonly_[a-f0-9]{12}$/);dsn.pathname='/'+meta.database;
const db=new Client({connectionString:dsn.href});await db.connect();await db.query('SET search_path=webapp2,public');
const run=randomBytes(8).toString('hex'),tenant='support_http_'+run,fixtureFile=runtime+'/support-identity-fixtures.json';
const fixtures=existsSync(fixtureFile)?JSON.parse(readFileSync(fixtureFile,'utf8')):{};
const save=()=>writeFileSync(fixtureFile,JSON.stringify(fixtures,null,2)+'\n',{mode:0o600});
const keys=Array.from({length:3},()=> 'sk-local-support-'+randomBytes(32).toString('hex'));
keys.forEach((key,i)=>fixtures[key]={expires_at:Date.now()+3600000,revoked:false,subject:{tenant_id:i===2?tenant+'ff':tenant,user_id:'support_user_'+randomBytes(8).toString('hex'),token_id:'support_token_'+randomBytes(8).toString('hex'),application_id:'',scopes:['history:read','history:write']}});save();
const nativeFetch=globalThis.fetch;
// This is only a same-origin mount adapter, preserving the SDK request method,
// body, Authorization, Idempotency-Key and error handling unchanged.
globalThis.fetch=(input:any,options:any)=>nativeFetch(typeof input==='string'&&input.startsWith('/webapp2/')?meta.api+input.slice('/webapp2'.length):input,options);
const clients=keys.map(key=>new BusinessWorkspace(new GatewayApi(key)));
const adminToken=readFileSync(runtime+'/admin.token','utf8').trim(),op='mk-ops-'+randomBytes(32).toString('hex'),opId='op_http_'+run;
const admin=async(path:string,method='GET',body?:any,token=adminToken,key=run+'_'+randomBytes(4).toString('hex'),status=200)=>{const response=await nativeFetch(meta.api+'/admin/v1/product/'+path,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','Idempotency-Key':key},...(body===undefined?{}:{body:JSON.stringify(body)})});const data=await response.json();assert.equal(response.status,status,JSON.stringify(data));return data;};
const sockets:any[]=[];
function socket(path:string,protocol?:string){const ws=new WebSocket('ws://127.0.0.1:18084'+path,protocol),frames:any[]=[];sockets.push(ws);ws.on('message',(raw:any)=>frames.push(JSON.parse(raw.toString())));ws.on('error',()=>{});const channel={ws,frames,closeCode:undefined as number|undefined};ws.on('close',(code:number)=>channel.closeCode=code);return channel;}
async function waitFor(test:()=>any,label:string,ms=10000){const end=Date.now()+ms;while(Date.now()<end){const value=test();if(value)return value;await new Promise(r=>setTimeout(r,40));}throw Error('Timed out '+label);}
const code=(expected:string)=>(e:any)=>e.code===expected;
const checks:string[]=[];
try {
 await db.query('INSERT INTO review_ticket_operators(id,tenant_id,digest,expires_at) VALUES($1,$2,$3,now()+interval \'1 day\')',[opId,tenant,createHash('sha256').update(op).digest('hex')]);
 const management=socket('/admin/v1/product/tickets/events/ws');await waitFor(()=>management.ws.readyState===1,'admin websocket open');management.ws.send(JSON.stringify({type:'auth',token:op}));await waitFor(()=>management.frames.find((x:any)=>x.type==='checkpoint'),'admin checkpoint');
 const user=socket('/api/v1/social/ws','xinban.social.v1');await waitFor(()=>user.ws.readyState===1,'user websocket open');user.ws.send(JSON.stringify({type:'authenticate',api_key:keys[0],after_seq:0}));await waitFor(()=>user.frames.find((x:any)=>x.type==='session.ready'),'user ready');
 const bytes=await sharp({create:{width:40,height:30,channels:3,background:'#aaccff'}}).png().toBuffer();
 const uploadKey='http_asset_'+run;
 const asset=await clients[0].write('/assets','POST',{data:bytes.toString('base64')},uploadKey);
 assert.deepEqual(await clients[0].write('/assets','POST',{data:bytes.toString('base64')},uploadKey),asset);
 const phases=(await db.query('SELECT key FROM idempotency WHERE key=ANY($1)',[[uploadKey+':prepare',uploadKey+':finish']])).rows;assert.equal(phases.length,2);
 const row=(await db.query('SELECT * FROM assets WHERE id=$1',[asset.id])).rows[0];assert.equal(row.status,'ready');assert.ok(existsSync(runtime+'/private-assets/'+row.object_key.split('/').at(-1)));
 assert.equal((await clients[0].api.imageContent(asset.id)).size>0,true);
 await assert.rejects(clients[1].api.imageContent(asset.id),code('asset_not_found'));
 const ticketKey='http_ticket_'+run,body={subject:'[本地旧SDK HTTP] 客服闭环 '+run,text:'请协助查看截图。',attachments:[asset.id]};
 const ticket=await clients[0].write('/support/tickets','POST',body,ticketKey);
 assert.deepEqual(await clients[0].write('/support/tickets','POST',body,ticketKey),ticket);
 await assert.rejects(clients[0].write('/support/tickets','POST',{...body,text:'冲突'},ticketKey),code('idempotency_conflict'));
 const updated=await waitFor(()=>management.frames.find((x:any)=>x.type==='ticket.updated'&&x.ticket_id===ticket.id),'admin ticket update');
 const listed=await admin('tickets?limit=100','GET',undefined,op);assert.ok(listed.items.some((x:any)=>x.id===ticket.id));
 const detail=await admin('tickets/'+ticket.id,'GET',undefined,op);assert.deepEqual(detail.messages[0].attachments,[asset.id]);
 const signed=await admin(`tickets/${ticket.id}/assets/${asset.id}`,'GET',undefined,op);assert.equal((await nativeFetch(signed.url)).status,200);
 const tampered=new URL(signed.url);tampered.searchParams.set('signature','0'.repeat(64));assert.equal((await nativeFetch(tampered)).status,403);
 const expired=new URL(signed.url),expires=String(Math.floor(Date.now()/1000)-1),secret=readFileSync(runtime+'/service.token','utf8').trim();expired.searchParams.set('expires',expires);expired.searchParams.set('signature',createHmac('sha256',secret).update(row.object_key+'\n'+expires).digest('hex'));assert.equal((await nativeFetch(expired)).status,403);
 const unused=await clients[0].write('/assets','POST',{data:bytes.toString('base64')});await admin(`tickets/${ticket.id}/assets/${unused.id}`,'GET',undefined,op,undefined,404);
 const foreignTicket=await clients[2].write('/support/tickets','POST',{subject:'异租户',text:'隔离测试',attachments:[]});
 await admin('tickets/'+foreignTicket.id,'GET',undefined,op,undefined,404);await admin(`tickets/${foreignTicket.id}/assets/${asset.id}`,'GET',undefined,op,undefined,404);await admin(`tickets/${foreignTicket.id}/messages`,'POST',{text:'禁止跨租户'},op,undefined,404);
 for(const client of [clients[1],clients[2]]){
  await assert.rejects(client.read('/support/tickets/'+ticket.id),code('not_found'));
  await assert.rejects(client.write('/support/tickets/'+ticket.id+'/messages','POST',{text:'越权',attachments:[]}),code('not_found'));
  await assert.rejects(client.write('/support/tickets/'+ticket.id,'PATCH',{status:'closed'}),code('not_found'));
 }
 checks.push('real legacy GatewayApi + BusinessWorkspace HTTP upload and ticket create/replay/conflict; admin list/detail/WS receives same ticket','prepare/put/finish ready, private object, user authorized content; same-tenant other-user and foreign-tenant read/write/close denied','admin attachment ACL, unreferenced and cross-tenant denied; tampered and correctly signed expired URLs rejected');
 const replyKey='http_reply_'+run,replyBody={text:'客服已收到截图，请继续按说明操作。'};
 const reply=await admin(`tickets/${ticket.id}/messages`,'POST',replyBody,op,replyKey);assert.deepEqual(await admin(`tickets/${ticket.id}/messages`,'POST',replyBody,op,replyKey),reply);
 const receipt=await admin(`tickets/${ticket.id}/receipt?`+new URLSearchParams({request_id:replyKey,text_sha256:createHash('sha256').update(replyBody.text).digest('hex')}),'GET',undefined,op);assert.equal(receipt.found,true);
 const notification=await waitFor(()=>user.frames.find((x:any)=>x.type==='social.event'&&x.kind==='support_reply'&&x.resource_id===ticket.id),'user reply event');
 const readBack=await clients[0].read('/support/tickets/'+ticket.id);assert.equal(readBack.status,'answered');assert.equal(readBack.messages.at(-1).text,replyBody.text);
 const notifications=await clients[0].read('/social/events?category=system&limit=30');assert.ok(notifications.items.some((x:any)=>x.kind==='support_reply'&&x.resource_id===ticket.id));
 const resumed=socket('/api/v1/social/ws','xinban.social.v1');await waitFor(()=>resumed.ws.readyState===1,'resume open');resumed.ws.send(JSON.stringify({type:'authenticate',api_key:keys[0],after_seq:Number(notification.seq)-1}));await waitFor(()=>resumed.frames.some((x:any)=>Number(x.seq)===Number(notification.seq)),'cursor replay');
 const follow=await clients[0].write(`/support/tickets/${ticket.id}/messages`,'POST',{text:'继续追问',attachments:[]});assert.equal(follow.author_role,'user');const open=await clients[0].read('/support/tickets/'+ticket.id);assert.equal(open.status,'open');assert.equal(open.operator_read_at,null);
 await clients[0].write('/support/tickets/'+ticket.id,'PATCH',{status:'closed'});await admin(`tickets/${ticket.id}/messages`,'POST',{text:'关闭后禁止回复'},op,undefined,409);
 checks.push('scoped admin HTTP reply/replay/receipt -> old SDK answered/readback/system notifications + original social WS support_reply','original social WS after_seq resumes committed reply; user follow-up opens and clears operator marker; user closes and admin reply gets409');
 for(const path of ['reviews?limit=1','tickets?limit=1','session']) await admin(path,'GET',undefined,op);
 for(const path of ['accounts','reports','creators','dashboard']) await admin(path,'GET',undefined,op,undefined,403);
 await db.query('UPDATE review_ticket_operators SET disabled=true WHERE id=$1',[opId]);await admin('tickets','GET',undefined,op,undefined,401);await waitFor(()=>management.ws.readyState===3,'revoked admin WS');
 await clients[0].write('/support/tickets/'+ticket.id,'PATCH',{status:'open'});
 fixtures[keys[0]].revoked=true;save();await assert.rejects(clients[0].read('/support/tickets'),code('authorization_failed'));
 const deniedReply=await admin(`tickets/${ticket.id}/messages`,'POST',{text:'撤权后不可投递'});
 await waitFor(()=>user.ws.readyState===3&&resumed.ws.readyState===3,'revoked user sockets',32000);assert.equal(user.closeCode,1008);assert.equal(resumed.closeCode,1008);assert.ok(![...user.frames,...resumed.frames].some((x:any)=>x.kind==='support_reply'&&x.payload?.message_id===deniedReply.id));
 fixtures[keys[1]].expires_at=Date.now()-1000;save();await assert.rejects(clients[1].read('/support/tickets'),code('authorization_failed'));
 const unknown=new BusinessWorkspace(new GatewayApi('sk-local-support-'+randomBytes(32).toString('hex')));await assert.rejects(unknown.read('/support/tickets'),code('authorization_failed'));
 const malformed='sk-local-support-'+randomBytes(32).toString('hex');fixtures[malformed]={...fixtures[keys[2]],subject:{...fixtures[keys[2]].subject,tenant_id:'not_a_synthetic_tenant'}};save();
 await assert.rejects(new BusinessWorkspace(new GatewayApi(malformed)).read('/support/tickets'),code('authorization_failed'));delete fixtures[malformed];save();
 for(const [path,method,status] of [['/api/v1/support/tickets','PATCH',405],['/api/v1/support/tickets/'+ticket.id+'/messages','GET',404],['/api/v1/assets/'+asset.id,'DELETE',405]] as const){const denied=await nativeFetch(meta.api+path,{method,headers:{Authorization:'Bearer '+keys[2]}});assert.equal(denied.status,status);}
 checks.push('review_tickets allows reviews/tickets/session and denies accounts/reports/creators/dashboard; cross tenant denied; disabled operator HTTP401 and WS closes','identity contract double rejects unknown/revoked/expired synthetic SKs and malformed subject namespace; user WS closes1008 without delivering post-revocation reply; exact route/method whitelist rejects unsupported writes; original IdentityService authorizes every HTTP request');
 const result={run,ticket_id:ticket.id,asset_id:asset.id,account_id:row.account_id,tenant_id:tenant,checks,admin_seq:Number(updated.seq),user_reply_seq:Number(notification.seq),revoked_user_ws_codes:[user.closeCode,resumed.closeCode],coverage:'Actual legacy browser GatewayApi/BusinessWorkspace loaded unchanged by Bun; real running legacy HTTP+admin HTTP+user/admin WS+PostgreSQL+private disk. Only gateway identity transport is a private loopback harness contract double. No browser UI, cookie login, real gateway or cloud OSS acceptance.'};
 writeFileSync(runtime+'/support-user-http-verification.json',JSON.stringify(result,null,2)+'\n',{mode:0o600});console.log(JSON.stringify(result,null,2));
}finally {for(const ws of sockets)ws.close();for(const key of keys)fixtures[key].revoked=true;save();globalThis.fetch=nativeFetch;try {await db.query('UPDATE review_ticket_operators SET disabled=true WHERE id=$1',[opId]);} finally {await db.end();}}

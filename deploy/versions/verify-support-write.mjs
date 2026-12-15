// Explicit synthetic local seed. The user-side readback is a database assertion,
// not a user HTTP/identity claim. Durable records remain for restart verification.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {randomUUID,createHash} from 'node:crypto';
import {request} from 'node:http';
import {execFileSync} from 'node:child_process';
const require=createRequire(new URL('../../xyuno-backend/services/xinyuzhou-api/package.json',import.meta.url));
const {Client}=require('pg');
const root=new URL('../../',import.meta.url),results=[];
const readback=process.argv[2]==='--readback';
const previous=readback?JSON.parse(readFileSync(new URL('.runtime/docker-versions/support-write-verification.json',root),'utf8')).results:[];
function http(version,path,token,method='GET',body,key){
 const port=version==='v0'?22800:22801,payload=body?JSON.stringify(body):undefined;
 return new Promise((resolve,reject)=>{
  const req=request({hostname:'127.0.0.1',port,path,method,headers:{Host:version+'.localhost:'+port,Authorization:'Bearer '+token,...(key?{'Idempotency-Key':key}:{}),...(payload?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(payload)}:{})}},res=>{const chunks=[];res.on('data',b=>chunks.push(b));res.on('end',()=>{let data;try{data=JSON.parse(Buffer.concat(chunks));}catch{return reject(Error('Non-JSON support response'));}resolve({status:res.statusCode,value:data&&typeof data.code==='string'&&'data'in data?data.data:data});});});
  req.on('error',reject);req.setTimeout(15000,()=>req.destroy(Error('Support HTTP timeout')));req.end(payload);
 });
}
for(const version of ['v0','v1']) {
 const run='docker_'+version+'_'+randomUUID().replaceAll('-',''),prior=previous.find(row=>row.version===version);
 if(readback&&!prior)throw Error('Missing prior synthetic fixture');
 const account=prior?.account_id||'acc_'+run,ticket=prior?.ticket_id||'ticket_'+randomUUID(),key=prior?.request_id||run+'_reply';
 const text=prior?.text||'[Docker本地验收] 客服真实入口回复 '+version;
 let client,token;
 if(version==='v0') {
  const env=JSON.parse(readFileSync(new URL('.runtime/dev-admin/environment.json',root),'utf8'));
  const url=new URL(env.WEBAPP2_DATABASE_URL);
  if(url.hostname!=='localhost'||!url.searchParams.get('host')?.startsWith('/private/tmp/xyuno-admin-pg-'))throw Error('Refuse non-isolated external v0 seed');
  const meta=JSON.parse(readFileSync(new URL('.runtime/business-v0-local/baseline-metadata.json',root),'utf8'));
  if(!/^xyuno_v0_readonly_[0-9a-f]{12}$/.test(meta.database))throw Error('Unexpected external local authority database');
  url.pathname='/'+meta.database;client=new Client({connectionString:url.href});await client.connect();await client.query('SET search_path=webapp2,public');
  token=readFileSync(new URL('.runtime/business-v0-local/admin.token',root),'utf8').trim();
 } else token=readFileSync(new URL('.runtime/docker-versions/secrets/v1_root_token',root),'utf8').trim();
 const query=async(sql,params=[])=>{
  if(client)return (await client.query(sql,params)).rows;
  const code='import pg from "pg";import {readFileSync} from "node:fs";const c=new pg.Client({host:"postgres",database:"xyuno_v1_client",user:"xyuno_v1_client_run",password:readFileSync("/run/secrets/database_password","utf8").trim()});await c.connect();try{await c.query("SET search_path=webapp2,public");console.log(JSON.stringify((await c.query('+JSON.stringify(sql)+','+JSON.stringify(params)+')).rows));}finally{await c.end();}';
  return JSON.parse(execFileSync('docker',['compose','-f',new URL('deploy/versions/compose.v1.yaml',root).pathname,'exec','-T','client','bun','-e',code],{encoding:'utf8'}));
 };
 try {
  if(!readback){
  await query('INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES($1,$2,$1,$3)',[account,'local_'+run,JSON.stringify({name:'[Docker本地验收] '+version})]);
  await query('INSERT INTO product_tickets(id,account_id,subject) VALUES($1,$2,$3)',[ticket,account,'[Docker本地验收] 合成客服票据 '+version]);
  await query("INSERT INTO product_ticket_messages(id,ticket_id,author_id,author_role,text,attachments) VALUES($1,$2,$3,'user',$4,'[]')",['support_msg_'+randomUUID(),ticket,account,'[合成种子] 本地客服容器联调问题']);
  }
  const base=(version==='v0'?'/business-targets/v0':'/admin/v1')+'/product/tickets/'+ticket;
  const params=new URLSearchParams({request_id:key,text_sha256:createHash('sha256').update(text).digest('hex')});
  const first=readback?{status:200,value:(await http(version,base+'/receipt?'+params,token)).value.result}:await http(version,base+'/messages',token,'POST',{text},key);assert.equal(first.status,200);assert.equal(first.value.author_role,'operator');
  if(readback)assert.equal(first.value.id,prior.message_id);
  else {const again=await http(version,base+'/messages',token,'POST',{text},key);assert.deepEqual(again,first);}
  const receipt=await http(version,base+'/receipt?'+params,token);assert.equal(receipt.status,200);assert.deepEqual(receipt.value,{found:true,result:first.value});
  const [ticketState]=await query('SELECT status FROM product_tickets WHERE id=$1 AND account_id=$2',[ticket,account]);assert.equal(ticketState.status,'answered');
  const messages=await query("SELECT text FROM product_ticket_messages WHERE ticket_id=$1 AND author_role='operator'",[ticket]);assert.deepEqual(messages,[{text}]);
  const [{n}]=await query("SELECT count(*)::int n FROM product_events WHERE resource_id=$1 AND kind='support_reply'",[ticket]);assert.equal(n,1);
  results.push({version,account_id:account,ticket_id:ticket,request_id:key,message_id:first.value.id,text,checks:['public Docker HTTP operator reply','same-key exact replay','SHA256 receipt readback','user-owned record status/message readback','exactly one durable support_reply event'],coverage:'Synthetic local seed; no user HTTP or identity fixture used'});
  console.log('PASS '+version+(readback?' restart preserved original receipt/message/status/one event':' synthetic ticket real HTTP reply/replay/receipt/owner readback/one event'));
 } finally {if(client)await client.end();}
}
writeFileSync(new URL('.runtime/docker-versions/'+(readback?'restart-verification.json':'support-write-verification.json'),root),JSON.stringify({results},null,2)+'\n');

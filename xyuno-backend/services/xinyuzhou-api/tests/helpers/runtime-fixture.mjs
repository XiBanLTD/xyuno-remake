import http from 'node:http';
import pg from 'pg';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createXinyuzhouServer} from '../../src/runtime/server.js';
import {temporaryPostgres} from './postgres.mjs';
const listen=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve(`http://127.0.0.1:${server.address().port}`)));
const stop=async server=>{await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});};
// 单个 legacy 角色的真实装配，使用私有临时 PostgreSQL 集群（不占用共享的本机 PG），上游为本地可定制的 HTTP 服务。
// options.upstreamHandler(req,res) 返回 true 表示已处理；否则走默认上游：bootstrap（mk-root-fixture 为超级管理员）、identity、
// configurations、capabilities、consent、execution-policy。
// options.blockMigrations 为真时，先在私有集群里占住该 schema 的迁移咨询锁，启动后 ready 保持挂起，直到调用 release()。
export async function runtimeFixture(t,{upstreamHandler,tokens=['alice'],inference,role,blockMigrations=false}={}){
 const postgres=temporaryPostgres(),directory=mkdtempSync(join(tmpdir(),'runtime-fixture-'));
 const identities=new Map(tokens.map(user=>['sk-fixture-'+user,{tenant_id:'tenant-a',user_id:user,application_id:'app-fixture',token_id:'key-'+user,scopes:['history:read','history:write','chat:text']}]));
 const upstreamCalls=[];
 const upstreamServer=http.createServer(async(req,res)=>{
  try{
   upstreamCalls.push({method:req.method,path:req.url});
   if(await upstreamHandler?.(req,res))return;
   const token=(req.headers.authorization||'').slice(7);
   const reply=(value,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(value));};
   if(req.url==='/api/bootstrap')return token==='mk-root-fixture'?reply({principal:{id:'operator-root',role:'superadmin'}}):reply({},401);
   if(!identities.has(token))return reply({},401);
   if(req.url==='/gateway/v1/identity')return reply(identities.get(token));
   if(req.url==='/gateway/v1/configurations')return reply({default:'test',data:[{id:'test',available:true,application_characters:0}]});
   if(req.url==='/gateway/v1/capabilities')return reply({text:true,audio_input:true,audio_output:true});
   if(req.url==='/gateway/v1/webapp/consent')return reply({accepted:true,version:'test'});
   if(req.url==='/internal/v1/execution-policy')return reply({configuration_id:'test',application_id:'app-fixture',policy_hash:'test',messages:[]});
   reply({error:{code:'fixture_route_missing'}},404);
  }catch(error){if(!res.headersSent)res.writeHead(500,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{code:'fixture_error',message:error.message}}));}
 });
 const upstream=await listen(upstreamServer),credentialFile=join(directory,'service.token');
 writeFileSync(credentialFile,'e'.repeat(64),{mode:0o600});
 const schema='runtime_fixture_'+randomUUID().replaceAll('-','');
 let lock;
 const release=async()=>{const held=lock;lock=undefined;if(held){await held.query('SELECT pg_advisory_unlock(hashtextextended($1,0))',[schema+':migrations']).catch(()=>{});await held.end().catch(()=>{});}};
 if(blockMigrations){lock=new pg.Client(postgres.config);await lock.connect();await lock.query('SELECT pg_advisory_lock(hashtextextended($1,0))',[schema+':migrations']);}
 const server=createXinyuzhouServer({role,schema,assetStorage:null,
  config:{postgres:postgres.config,upstream,management:upstream,credentialFile,legacyMode:'none',browserSession:{publicOrigin:'http://127.0.0.1'}},
  inference:inference??{budget:async()=>({budget:12000,promptBudget:9100,inputBudget:2900,applicationCharacters:0}),generate:async()=>({text:'测试回复',finish_reason:'stop',request_id:randomUUID()}),cancel:async()=>{}}});
 const base=await listen(server);
 t.after(async()=>{
  try{
   await release();
   server.business.closeSockets?.();clearInterval(server.business?.product?.dashboardSampler);
   await stop(server);await server.businessClosed;await stop(upstreamServer);
  }finally{postgres.close();rmSync(directory,{recursive:true,force:true});}
 });
 if(!blockMigrations)await server.business.ready;
 const token=user=>'sk-fixture-'+user;
 const request=(path,{user='alice',method='GET',body,headers={}}={})=>fetch(base+path,{method,signal:AbortSignal.timeout(20000),
  headers:{Authorization:'Bearer '+token(user),Origin:base,'Idempotency-Key':randomUUID(),...(body!==undefined?{'Content-Type':'application/json'}:{}),...headers},body:body===undefined?undefined:JSON.stringify(body)});
 return {base,upstream,upstreamCalls,server,db:server.business.db,token,request,identities,release,ready:server.business.ready};
}

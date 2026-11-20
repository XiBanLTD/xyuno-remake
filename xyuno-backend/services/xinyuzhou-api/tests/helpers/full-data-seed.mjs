/** Test-only cloning of an explicitly marked, disconnected local data seed. */
import {readFileSync,realpathSync,statSync,lstatSync} from 'node:fs';
import {dirname,basename,join,isAbsolute} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import http from 'node:http';
import https from 'node:https';
const purpose='xyuno-endpoint-data-seed-20261117';
const quote=name=>'"'+name.replaceAll('"','""')+'"';
function privateFile(path){const stat=lstatSync(path);if(!stat.isFile()||(stat.mode&0o077)||process.getuid&&stat.uid!==process.getuid())throw Error('Full-data descriptor/marker must be a private owned regular file');}
export async function cloneFullDataSeed(path){
 if(!isAbsolute(path))throw Error('Full-data seed descriptor must be an absolute file path');privateFile(path);
 const descriptor=JSON.parse(readFileSync(path,'utf8'));
 if(descriptor.purpose!==purpose||descriptor.database!=='postgres'||typeof descriptor.socketDirectory!=='string'||!descriptor.socketDirectory.startsWith('/'))throw Error('Invalid full-data seed descriptor; TCP and arbitrary databases are forbidden');
 const root=realpathSync(descriptor.socketDirectory),temp=realpathSync(tmpdir());const stat=statSync(root);
 if(dirname(root)!==temp||!/^xyuno-pg-migration-[A-Za-z0-9]+$/.test(basename(root))||!stat.isDirectory()||(stat.mode&0o077)||process.getuid&&stat.uid!==process.getuid())throw Error('Seed must belong to a private temporaryPostgres cluster');
 const markerPath=join(root,'.xyuno-local-copy-20261117.json');privateFile(markerPath);const marker=JSON.parse(readFileSync(markerPath,'utf8'));
 const data=realpathSync(join(root,'data'));
 if(marker.purpose!=='xyuno-local-copy-20261117'||realpathSync(marker.dataDirectory)!==data||realpathSync(descriptor.dataDirectory)!==data)throw Error('Seed marker data_directory mismatch');
 const manager=new pg.Client({host:root,port:5432,user:'postgres',database:'template1',application_name:'xyuno-endpoint-clone-manager'});
 const database='xyuno_endpoint_'+randomUUID().replaceAll('-','');let created=false,closed=false;
 const config={host:root,port:5432,user:'postgres',database};
 const close=async()=>{if(closed)return;closed=true;try{if(created)await manager.query(`DROP DATABASE ${quote(database)} WITH (FORCE)`);}finally{await manager.end()}};
 try{
  await manager.connect();const server=(await manager.query("SELECT inet_server_addr() AS address,current_setting('data_directory') AS directory")).rows[0];
  if(server.address!==null||realpathSync(server.directory)!==data)throw Error('Connected cluster does not match the private seed');
  const seed=(await manager.query("SELECT datallowconn FROM pg_database WHERE datname='postgres'")).rows[0];
  if(!seed||seed.datallowconn!==false)throw Error('Seed database must have ALLOW_CONNECTIONS false before cloning');
  await manager.query(`CREATE DATABASE ${quote(database)} WITH TEMPLATE postgres`);created=true;
  const metadata=await inspectAndQuarantineClone(config);
  return {config,metadata,close};
 }catch(error){await close().catch(()=>{});throw error}
}

// Ref-counted so concurrent fixture lifecycles cannot restore another fixture's guard.
let references=0,blocked=0,originals;
const loopback=host=>['127.0.0.1','localhost','::1','[::1]'].includes(host);
function checkUrl(value){const url=new URL(value);if(!loopback(url.hostname)){blocked++;throw Error('Full-data acceptance blocked a non-loopback HTTP destination');}}
function checkRequest(args,protocol){const first=args[0];if(typeof first==='string'||first instanceof URL)return checkUrl(first);const options=first||{};if(options.socketPath){blocked++;throw Error('HTTP Unix sockets are not fixture endpoints');}const host=options.hostname||options.host||'localhost';checkUrl(protocol+'//'+host+(options.hostname&&options.port?':'+options.port:''));}
export function fullDataNetworkGuard(){
 const initial=blocked;
 if(references++===0){
  originals={fetch:globalThis.fetch,httpRequest:http.request,httpGet:http.get,httpsRequest:https.request,httpsGet:https.get};
  globalThis.fetch=(input,init)=>{checkUrl(typeof input==='string'||input instanceof URL?input:input.url);return originals.fetch(input,{...init,redirect:'error'})};
  http.request=function(...args){checkRequest(args,'http:');return originals.httpRequest.apply(this,args)};
  http.get=function(...args){checkRequest(args,'http:');return originals.httpGet.apply(this,args)};
  https.request=function(...args){checkRequest(args,'https:');return originals.httpsRequest.apply(this,args)};
  https.get=function(...args){checkRequest(args,'https:');return originals.httpsGet.apply(this,args)};
 }
 let released=false;
 return {get blocked(){return blocked-initial},release(){if(released)return;released=true;if(--references===0){globalThis.fetch=originals.fetch;http.request=originals.httpRequest;http.get=originals.httpGet;https.request=originals.httpsRequest;https.get=originals.httpsGet;}}};
}

// Only call on the freshly created disposable clone, before starting any worker.
export async function inspectAndQuarantineClone(config){
  const client=new pg.Client(config);await client.connect();let metadata;
  try{
   await client.query('BEGIN');await client.query('SET LOCAL search_path=webapp2,public');
   const collision=(await client.query("SELECT EXISTS(SELECT 1 FROM accounts WHERE tenant_id IN ('tenant-a','tenant-b')) OR EXISTS(SELECT 1 FROM billing.wallets WHERE tenant_id IN ('tenant-a','tenant-b')) AS collision")).rows[0].collision;
   if(collision)throw Error('Fixture tenant identity collides with restored data; do not reuse an existing principal');
   const counts={};const names=(await client.query("SELECT schemaname,tablename FROM pg_tables WHERE schemaname IN ('webapp2','billing') AND tablename<>'__xyuno_migrations' ORDER BY 1,2")).rows;
   for(const {schemaname,tablename} of names)counts[schemaname+'.'+tablename]=Number((await client.query(`SELECT count(*)::text AS n FROM ${quote(schemaname)}.${quote(tablename)}`)).rows[0].n);
   // These updates affect only the newly cloned disposable database. Preserve
   // every original row while preventing worker recovery of historical work.
   const quarantine={};
   quarantine.jobs=(await client.query("UPDATE generation_jobs SET status='cancelled',lease_owner=NULL,lease_until=NULL WHERE status IN ('pending','running')")).rowCount;
   quarantine.providerExecutions=(await client.query("UPDATE provider_executions SET status='failed' WHERE status IN ('prepared','submitted')")).rowCount;
   quarantine.providerLeases=(await client.query("UPDATE provider_leases SET expires_at='infinity'::timestamptz")).rowCount;
   quarantine.providers=(await client.query('UPDATE model_providers SET enabled=false WHERE enabled')).rowCount;
   quarantine.routes=(await client.query('UPDATE model_routes SET enabled=false WHERE enabled')).rowCount;
   await client.query('COMMIT');
   metadata={mode:'restored-full-data',existingBusinessRows:true,source:'local xyuno_server_20261117 snapshot',isolatedDatabase:true,originalTables:names.length,originalRows:Object.values(counts).reduce((a,b)=>a+b,0),tableRows:counts,quarantine,originalRowsDeletedDuringPreparation:0};
  }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}finally{await client.end()}
  return metadata;
}

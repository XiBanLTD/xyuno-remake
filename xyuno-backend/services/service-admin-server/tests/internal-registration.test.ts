import test from 'node:test';import assert from 'node:assert/strict';import {randomBytes} from 'node:crypto';import pg from 'pg';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {createManagementApp} from '../src/api/app.js';
import {BootstrapService} from '../src/business/bootstrap.js';
import {RootAndDigestCredentials,LegacyResponseCleaner} from '../src/infrastructure/credentials.js';
import {temporaryPostgres} from './helpers/postgres.js';import {InternalRegistrationService} from '../src/business/internal-registration.js';import {PgInternalRegistrationRepository} from '../src/data/internal-registration-repository.js';import {AesDeviceSecrets} from '../src/infrastructure/device-secrets.js';
test('internal registration serializes duplicate identities and preserves deleted allocations',async t=>{
 const temporary=temporaryPostgres(),pool=new pg.Pool(temporary.config);t.after(async()=>{await pool.end();temporary.close();});
 await pool.query(`CREATE SCHEMA platform;
 CREATE TABLE platform.accounts(id text primary key,disabled bigint default 0);
 CREATE TABLE platform.dealer_plans(dealer_id text,expires_at bigint default 0);
 CREATE TABLE platform.managed_apps(id text primary key,dealer_id text,disabled bigint default 0,deleted_at bigint default 0);
 CREATE TABLE platform.devices(id text primary key,dealer_id text,app_id text,name text,expires_at bigint default 0,disabled bigint default 0);
 CREATE TABLE platform.device_deletions(device_id text primary key);
 CREATE TABLE platform.device_keys(id text primary key,device_id text,digest text,expires_at bigint,revoked bigint default 0);
 CREATE TABLE platform.device_key_secrets(key_id text primary key,ciphertext bytea);
 CREATE TABLE platform.web_registrations(subject text primary key,app_id text,device_id text unique);
 CREATE TABLE platform.access_audit(actor_id text,action text,target text);
 INSERT INTO platform.accounts VALUES('dealer',0);INSERT INTO platform.dealer_plans VALUES('dealer',0);INSERT INTO platform.managed_apps(id,dealer_id) VALUES('app','dealer'),('other','dealer');`);
 const repository=new PgInternalRegistrationRepository(pool);await repository.initializeRotations();
 const service=new InternalRegistrationService(repository,new AesDeviceSecrets(randomBytes(32)),()=> 'dev_'+randomBytes(12).toString('hex'),()=>1000);
 const subject='xyr_'+'a'.repeat(64);
 const replies=await Promise.all(Array.from({length:12},()=>service.provision('app',subject)));
 for(const reply of replies)assert.deepEqual(reply,replies[0]);
 assert.equal((await pool.query('SELECT count(*) FROM platform.devices')).rows[0].count,'1');
 assert.equal((await pool.query('SELECT count(*) FROM platform.access_audit')).rows[0].count,'1');
 await assert.rejects(service.provision('other',subject),{kind:'conflict'});
 await assert.rejects(service.provision('app','email@example.com'),{kind:'invalid'});
 const original=replies[0]!,request={subject,device_id:original.device_id,tenant_id:original.tenant_id,key_id:original.key_id,operation_id:'rotate-one'};
 const serviceToken=randomBytes(32).toString('hex');
 const bootstrap=new BootstrapService({findActiveManagementPrincipal:async()=>undefined,listDealerApplications:async()=>[]},
  new RootAndDigestCredentials(serviceToken),{settings:{},voices:[],clientUrl:'',promptVariable:'',configuredSnCount:0},undefined,
  async()=>({id:'root',name:'fixture',role:'superadmin'}));
 const server=createServer(createManagementApp(bootstrap,new LegacyResponseCleaner([serviceToken]),{
  registration:{appId:'app',provision:service.provision.bind(service),rotate:service.rotate.bind(service)}}));
 server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise<void>(resolve=>server.close(()=>resolve())));
 const address=server.address();assert(address&&typeof address==='object');
 const call=(body:unknown,token=serviceToken)=>fetch('http://127.0.0.1:'+address.port+'/api/internal/web-registration/rotate',{
  method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body)});
 assert.equal((await call(request,'ams-fixture-session')).status,403);
 assert.equal((await call({...request,account_id:'untrusted'})).status,400);
 const rotations=await Promise.all(Array.from({length:12},async()=>{
  const reply=await call(request);assert.equal(reply.status,200);assert.equal(reply.headers.get('cache-control'),'no-store');
  return await reply.json() as Awaited<ReturnType<typeof service.rotate>>;
 }));
 assert(rotations.every(value=>value.issued_sk===rotations[0]!.issued_sk));
 assert.notEqual(rotations[0]!.key_id,original.key_id);
 const keyRows=(await pool.query('SELECT id,revoked,expires_at FROM platform.device_keys WHERE device_id=$1',[request.device_id])).rows;
 assert.equal(keyRows.length,2);
 assert.equal(Number(keyRows.find(row=>row.id===original.key_id).revoked),1);
 assert.equal(Number(keyRows.find(row=>row.id===rotations[0]!.key_id).revoked),0);
 assert.equal(keyRows[0].expires_at,keyRows[1].expires_at);
 assert.equal((await pool.query("SELECT count(*) FROM platform.access_audit WHERE action='rotate_web_account_sk'")).rows[0].count,'1');
 await assert.rejects(service.rotate('app',{...request,tenant_id:'foreign'}),{kind:'forbidden'});
 await assert.rejects(service.rotate('app',{...request,key_id:rotations[0]!.key_id}),{kind:'conflict'});
 await service.rotate('app',{...request,key_id:rotations[0]!.key_id,operation_id:'rotate-two'});
 await assert.rejects(service.rotate('app',request),{kind:'conflict'});
 await pool.query('INSERT INTO platform.device_deletions VALUES($1)',[replies[0]!.device_id]);
 await assert.rejects(service.provision('app',subject),{kind:'not_found',message:'该 SK 已删除。'});
 assert.equal((await pool.query('SELECT count(*) FROM platform.devices')).rows[0].count,'1');
 await pool.query("UPDATE platform.managed_apps SET disabled=1 WHERE id='other'");
 await assert.rejects(service.provision('other','xyr_'+'b'.repeat(64)),{kind:'conflict'});
 assert.equal((await pool.query('SELECT count(*) FROM platform.web_registrations')).rows[0].count,'1');
});

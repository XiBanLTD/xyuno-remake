import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {temporaryPostgres} from './helpers/postgres.js';
import {bootstrapLegacyPlatform} from './helpers/legacy-platform.js';
import {ApplicationSkService} from '../src/business/application-sk.js';
import {PgApplicationSkRepository} from '../src/data/application-sk-repository.js';
import {InternalRegistrationService} from '../src/business/internal-registration.js';
import {PgInternalRegistrationRepository} from '../src/data/internal-registration-repository.js';
import {AesDeviceSecrets} from '../src/infrastructure/device-secrets.js';
import {ManagementFailure} from '../src/business/errors.js';
import {parseRequestJson} from '../src/api/request-body.js';

const root={id:'root',role:'superadmin',name:'超级管理员',parent_id:null} as const;
test('APP/SK real PG and old Python: bigint values, ownership, versions, AES secrets, released/private routes and serialized registration', {timeout:60000}, async t=>{
 const temporary=temporaryPostgres(),pool=new pg.Pool(temporary.config),directory=mkdtempSync(join(tmpdir(),'xyuno-app-acceptance-'));
 t.after(async()=>{await pool.end();temporary.close();rmSync(directory,{recursive:true,force:true});});
 const old=await bootstrapLegacyPlatform(pool,directory,temporary.config),cipher=new AesDeviceSecrets(old.secret);
 const service=new ApplicationSkService(new PgApplicationSkRepository(pool),cipher,()=>1000);
 const app=await service.mutate(root,{action:'create_application',name:'APP',config:{timbre_code:'public',voice_codes:['public'],profile_enabled:false}});
 const appId=String(app.app_id),device=await service.mutate(root,{action:'create_device',app_id:appId,name:'SK'});
 assert.match(String(device.issued_sk),/^sk-[a-f0-9]{24}\.[a-f0-9]{64}$/);
 assert.deepEqual(await service.application(root,appId),old.run('application',{id:appId}).ok);
 assert.deepEqual(await service.view(root),old.run('view').ok);
 assert.deepEqual(await service.resolve(device.issued_sk),old.run('resolve',{key:device.issued_sk,now:1000}).ok);
 assert.equal((await service.resolve(device.issued_sk)).binding.config_version,0,'unpublished PG applications cannot expose draft routes');
 assert.deepEqual(await service.mutate(root,{action:'reveal_device_key',device_id:device.device_id}),old.run('mutate',{body:{action:'reveal_device_key',device_id:device.device_id},now:1000}).ok);
 const first=await service.application(root,appId);
 await pool.query('INSERT INTO platform.application_releases VALUES($1,1,$2)',[appId,JSON.stringify(first.config)]);
 await pool.query("INSERT INTO platform.application_routes VALUES($1,'good','app_u_public',1),($1,'stale','app_u_stale',0)",[appId]);
 await pool.query("INSERT INTO platform.application_voice_routes VALUES($1,'public','good','app_u_public',1),($1,'private','private-good','app_u_private',1),($1,'private','private-stale','app_u_old',0)",[appId]);
 await pool.query("INSERT INTO platform.voice_registrations(id,creator_id,name,model,fingerprint,state,voice_code) VALUES('voice-private','root','voice','test','f','completed','private')");
 await pool.query("INSERT INTO platform.business_voice_bindings VALUES($1,$2,'private','voice-private','ready',1,1,'op','')",[device.device_id,appId]);
 await pool.query("UPDATE platform.devices SET overrides='{\"timbre_code\":\"private\"}' WHERE id=$1",[device.device_id]);
 const resolved=await service.resolve(device.issued_sk);
 assert.deepEqual(resolved,old.run('resolve',{key:device.issued_sk,now:1000}).ok);
 assert.equal(resolved.binding.configurations.find(c=>c.voice==='private')!.upstream_routes.length,1);
 assert.equal(resolved.limits.dealer_concurrency,0); assert(!resolved.scopes.includes('profile:read'));
 const routes=await service.runtimeRoutes(device.issued_sk,resolved.binding.default_configuration_id,{appId:'enterprise',bySn:{'private-good':{license:'fixture-license'}},deviceCode:'device',conversationVariable:'conversation'});
 assert.deepEqual(routes.routes,[{app_id:'enterprise',sn:'private-good',license_key:'fixture-license',app_code:'app_u_private',device_code:'device',conversation_variable:'conversation'}]);
 await assert.rejects(service.runtimeRoutes('bad','',{} as any),{kind:'invalid',message:'需要有效的配置编号。'});
 await assert.rejects(service.runtimeRoutes(device.issued_sk,'cfg_other',{} as any),{kind:'forbidden'});
 // Authentication backfills an old missing secret using the same digest/AAD.
 await pool.query('DELETE FROM platform.device_key_secrets WHERE key_id=$1',[device.key_id]);
 await service.resolve(null,device.key_id);assert.equal((await pool.query('SELECT count(*) FROM platform.device_key_secrets')).rows[0].count,'0');
 await service.resolve(device.issued_sk);assert.equal((await service.mutate(root,{action:'reveal_device_key',device_id:device.device_id})).issued_sk,device.issued_sk);
 const errorCases=[
  {action:'configure_application',app_id:appId,version:0,name:null},
  {action:'configure_application',app_id:appId,version:1,config:null},
  {action:'configure_application',app_id:appId,version:1,name:null},
  {action:'create_application',dealer_id:null,name:'x'},
  {action:'create_application',name:'x',config:null},
  {action:'configure_device',device_id:device.device_id,assignment_version:0,concurrency:2},
  {action:'configure_device',device_id:device.device_id,assignment_version:1,app_id:null},
  {action:'configure_device',device_id:device.device_id,assignment_version:1,expires_at:null},
  {action:'delete_application',app_id:appId}, {action:'rotate_device_key',unexpected:true},
 ];
 const statuses:Record<string,number>={invalid:400,unauthorized:401,forbidden:403,not_found:404,conflict:409,unavailable:503};
 for(const body of errorCases){const expected=old.run('mutate',{body,now:1000});assert(expected.status,JSON.stringify(body));await assert.rejects(service.mutate(root,body),(error:unknown)=>error instanceof ManagementFailure&&statuses[error.kind]===expected.status&&error.message===expected.message);}
 await assert.rejects(service.mutate(root,parseRequestJson(`{"action":"configure_device","device_id":"${device.device_id}","assignment_version":1,"concurrency":1.0}`)),{kind:'invalid'});
 const races=await Promise.allSettled(Array.from({length:12},(_,i)=>service.mutate(root,{action:'configure_application',app_id:appId,version:1,name:'race-'+i})));
 assert.equal(races.filter(r=>r.status==='fulfilled').length,1);assert.equal((await service.application(root,appId)).version,2);
 assert.equal((await service.resolve(device.issued_sk)).binding.config_version,1,'draft update does not replace published snapshot');
 const registration=new InternalRegistrationService(new PgInternalRegistrationRepository(pool),cipher,()=> 'dev_'+randomBytes(12).toString('hex'),()=>1000),subject='xyr_'+'a'.repeat(64);
 const allocated=await Promise.all(Array.from({length:12},()=>registration.provision(appId,subject)));
 for(const value of allocated)assert.deepEqual(value,allocated[0]);
 assert.deepEqual(allocated[0],old.run('registration',{app_id:appId,subject,now:1000}).ok);
 assert.equal((await pool.query('SELECT count(*) FROM platform.web_registrations')).rows[0].count,'1');
 await service.mutate(root,{action:'delete_device_key',device_id:allocated[0]!.device_id});
 await assert.rejects(registration.provision(appId,subject),{kind:'not_found',message:'该 SK 已删除。'});
 assert.equal(old.run('registration',{app_id:appId,subject,now:1000}).message,'该 SK 已删除。');
 const next=await service.mutate(root,{action:'create_application',name:'move-target',config:{timbre_code:'next'}});
 await service.mutate(root,{action:'configure_device',device_id:device.device_id,assignment_version:1,app_id:next.app_id,name:'renamed',disabled:false});
 const moved=(await pool.query('SELECT * FROM platform.devices WHERE id=$1',[device.device_id])).rows[0];
 assert.equal(moved.assignment_version,'2');assert.equal(moved.overrides,'{}','implicit stale voice is cleared when changing application');
 const dealerId=old.run('mutate',{body:{action:'create_dealer',name:'other'},now:1000}).ok.dealer_id;
 const dealer={id:dealerId,name:'other',role:'dealer'} as const;
 await assert.rejects(service.application(dealer,String(next.app_id)),{kind:'not_found'});
 const scoped=await service.view(dealer);assert.equal(scoped.applications.length,0);assert.equal(scoped.devices.length,0);assert.equal(scoped.accounts.length,1);
 await service.mutate(root,{action:'delete_device_key',device_id:device.device_id});
 await assert.rejects(service.resolve(device.issued_sk),{kind:'unauthorized',message:'设备 SK 无效、过期或已撤销。'});
 await service.mutate(root,{action:'delete_application',app_id:next.app_id});
 await assert.rejects(service.application(root,String(next.app_id)),{kind:'not_found',message:'应用不存在或已删除。'});
 assert.deepEqual(await service.view(root),old.run('view').ok);
});

test('APP save commits before sync failure, skips unchanged/disabled and rejects active sync before mutation', {timeout:30000},async t=>{
 const temporary=temporaryPostgres(),pool=new pg.Pool(temporary.config),directory=mkdtempSync(join(tmpdir(),'xyuno-app-sync-'));
 t.after(async()=>{await pool.end();temporary.close();rmSync(directory,{recursive:true,force:true});});
 const old=await bootstrapLegacyPlatform(pool,directory,temporary.config),service=new ApplicationSkService(new PgApplicationSkRepository(pool),new AesDeviceSecrets(old.secret));
 let active=false,calls=0;
 const sync={withAdmission:<T>(work:()=>Promise<T>)=>work(),active:()=>active,start:async()=>{calls++;throw new ManagementFailure('unavailable','受控同步失败');}};
 const saved=await service.mutateAccess(root,{action:'create_application',name:'committed'},sync);
 assert.equal(saved.sync_error,'受控同步失败');assert.equal((await service.application(root,saved.app_id as string)).name,'committed');
 const unchanged=await service.mutateAccess(root,{action:'configure_application',app_id:saved.app_id,version:1},sync);assert.equal(unchanged.sync_skipped,'unchanged');assert.equal(calls,1);
 active=true;await assert.rejects(service.mutateAccess(root,{action:'configure_application',app_id:saved.app_id,version:1,name:'blocked'},sync),{kind:'conflict',message:'已有配置更新正在进行，请完成后再保存应用配置。'});
 active=false;const disabled=await service.mutateAccess(root,{action:'configure_application',app_id:saved.app_id,version:1,disabled:true},sync);assert.equal(disabled.sync_skipped,'disabled');assert.equal(calls,1);
});

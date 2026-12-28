import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {execFileSync} from 'node:child_process';import {fileURLToPath} from 'node:url';import pg from 'pg';
import {temporaryPostgres} from './helpers/postgres.js';import {bootstrapLegacyPlatform} from './helpers/legacy-platform.js';
import {ApplicationSkService} from '../src/business/application-sk.js';import {PgApplicationSkRepository} from '../src/data/application-sk-repository.js';import {AesDeviceSecrets} from '../src/infrastructure/device-secrets.js';
import {BusinessVoicesService} from '../src/business/business-voices.js';import {PgBusinessVoiceRepository} from '../src/data/business-voices-repository.js';import {VoicesService} from '../src/business/voices.js';import {PgVoicesRepository} from '../src/data/voices-repository.js';
import {ReentrantAdmissionLock} from '../src/infrastructure/admission-lock.js';import {businessRecording} from '../src/infrastructure/business-recording.js';import {NativeFileLock} from '../src/infrastructure/native-file-lock.js';
import type {BindingCloud,BusinessVoicePreview} from '../src/ports/business-voices.js';import type {ObjectValue,OperationRow} from '../src/ports/synchronization.js';import {ManagementFailure} from '../src/business/errors.js';
const root={id:'root',role:'superadmin',name:'root'} as const;
import {fixture} from './business-voices-fixture.js';
test('business voice actions use real PG/registry, isolate device replay, and match old Python read/fingerprint contracts',{timeout:30000},async t=>{
 const f=await fixture(t),request=await f.register(),id=request.operation_id;
 const status=await f.call({action:'status',id});assert.equal(status.status,'completed');assert.equal(f.registryCalls.length,1);
 assert.deepEqual(status,f.oracle({action:'status',id}).ok);assert.deepEqual(await f.call({action:'list'}),f.oracle({action:'list'}).ok);
 await f.call(request);assert.equal(f.registryCalls.length,1);await assert.rejects(f.call(request,f.other.issued_sk),{kind:'conflict',message:'音色操作编号已被使用。'});
 await assert.rejects(f.call({action:'status',id},f.other.issued_sk),{kind:'not_found'});
 const replay=f.oracle(request,f.device.issued_sk,'reserve','registration');assert.equal(replay.ok.old.id,id,'Python recognizes TS canonical fingerprint');
 const binding={action:'binding',voice_id:id,operation_id:randomUUID()};await f.call(binding);await f.service.close();
 const view=await f.call({action:'binding_status',voice_id:id});assert.equal(view.binding_status,'ready');assert.equal(view.available,true);
 assert.deepEqual(view,f.oracle({action:'binding_status',voice_id:id}).ok);assert.deepEqual(await f.call({action:'list'}),f.oracle({action:'list'}).ok);
 await f.call({action:'tts',voice_id:id,operation_id:randomUUID(),text:'专属朗读'});assert.equal(f.previewCalls[0]!.principalOverride.user,f.device.device_id);assert.equal(f.previewCalls[0]!.billingPurpose,'user');
 await f.call({action:'unbinding',voice_id:id,operation_id:randomUUID()});await f.service.close();assert.equal((await f.call({action:'binding_status',voice_id:id})).binding_status,'not_bound');
 const bad={action:'registration',operation_id:randomUUID(),data:'?',name:'x'};await assert.rejects(f.call(bad),{kind:'invalid',message:'无效录音数据。'});assert.equal((await f.pool.query('SELECT count(*) FROM platform.business_voice_jobs WHERE id=$1',[bad.operation_id])).rows[0].count,'0');
 await assert.rejects(f.call({action:'tts',voice_id:id,operation_id:randomUUID(),text:'😀'.repeat(1451)}),{kind:'invalid'});
 await f.call({action:'deletion',voice_id:id,operation_id:randomUUID()});await f.registry.idle();assert.equal(f.registryCalls.filter(p=>p.endsWith('/delete')).length,1);
});
test('private binding eager create/update/delete and uncertain reconciliation never blindly resend cloud writes',{timeout:30000},async t=>{
 const f=await fixture(t,false),registration=await f.register(),voiceId=registration.operation_id;
 const bind={action:'binding',voice_id:voiceId,operation_id:randomUUID()};f.setUncertain(true);await f.call(bind);await f.service.close();
 const status=await f.call({action:'status',id:bind.operation_id});assert.equal(status.status,'pending_reconcile');assert.equal(f.cloudCalls.length,1);
 await f.call(bind);assert.equal(f.cloudCalls.length,1);
 const admin=await f.service.bindings.adminView(root,bind.operation_id);assert.equal(admin.items[0]!.operations.length,1);
 const operation=admin.items[0]!.operations[0]!.id;
 await assert.rejects(f.service.bindings.reconcile(root,{job_id:bind.operation_id,children:{[operation]:'app_u_wrong'}}),{kind:'conflict'});
 const reconciled=await f.service.bindings.reconcile(root,{job_id:bind.operation_id,children:{[operation]:'app_u_private'}});assert.equal(reconciled.reconciled,true);assert.equal(f.cloudCalls.length,1);
 assert.deepEqual(await f.service.bindings.reconcile(root,{job_id:bind.operation_id}),reconciled);
 f.children.set('app_u_private',{ai_app_code:'app_u_private',llm_variable:{stale:true},timbre_code:'old'});
 f.setUncertain(false);await f.call({...bind,operation_id:randomUUID()});await f.service.close();assert.equal((await f.call({action:'binding_status',voice_id:voiceId})).binding_status,'ready');assert.equal(f.cloudCalls.at(-1)!.action,'update');
 f.setUncertain(true);const unbind={action:'unbinding',voice_id:voiceId,operation_id:randomUUID()},before=f.cloudCalls.length;await f.call(unbind);await f.service.close();assert.equal(f.cloudCalls.length,before+1);assert.equal(f.cloudCalls.at(-1)!.action,'delete');
 const realCatalog=f.cloud.listApps;f.cloud.listApps=async()=>({data:Array.from({length:20},(_,i)=>({ai_app_code:'app_u_duplicate_'+i}))});
 await assert.rejects(f.service.bindings.reconcile(root,{job_id:unbind.operation_id}),{kind:'upstream',message:'上游分页重复，不能确认子应用已删除。'});
 f.cloud.listApps=realCatalog;await f.service.bindings.reconcile(root,{job_id:unbind.operation_id});assert.equal((await f.pool.query('SELECT count(*) FROM platform.application_voice_routes')).rows[0].count,'0');assert.equal(f.cloudCalls.length,before+1);
 // Restart marks in-flight records unknown and never dispatches them again.
 await f.repo.transaction(async db=>{await db.updateJob(bind.operation_id,{state:'running'});await db.updateBindings({device:String(f.device.device_id)},{state:'pending',operation_id:bind.operation_id});});
 await f.repo.recover();assert.equal((await f.pool.query('SELECT state FROM platform.business_voice_jobs WHERE id=$1',[bind.operation_id])).rows[0].state,'pending_reconcile');assert.equal(f.cloudCalls.length,before+1);
});
test('binding preserves shared routes, refuses busy SN, and rejects stale device ownership after cloud dispatch',{timeout:30000},async t=>{
 const f=await fixture(t,false),registration=await f.register(),voiceId=registration.operation_id;
 const lock=NativeFileLock.tryAcquire(join(f.directory,'fixture-sn.lock'));assert(lock);
 const busy={action:'binding',voice_id:voiceId,operation_id:randomUUID()};
 try{await f.call(busy);await f.service.close();assert.equal((await f.call({action:'status',id:busy.operation_id})).status,'failed');assert.equal(f.cloudCalls.length,0);}finally{lock.release();}
 let release!:()=>void;f.gate(new Promise<void>(resolve=>release=resolve));
 const raced={action:'binding',voice_id:voiceId,operation_id:randomUUID()};await f.call(raced);
 const end=Date.now()+3000;while(!f.cloudCalls.length){if(Date.now()>end)throw Error('cloud dispatch timeout');await new Promise(r=>setTimeout(r,10));}
 try{await f.access.mutate(root,{action:'configure_device',device_id:f.device.device_id,assignment_version:1,name:'changed during dispatch'});}finally{release();}
 await f.service.close();assert.equal((await f.call({action:'status',id:raced.operation_id})).status,'failed');assert.equal((await f.pool.query('SELECT state FROM platform.business_voice_bindings')).rows[0].state,'failed');
 f.gate(undefined);await f.call({...raced,operation_id:randomUUID()});await f.service.close();
 await f.pool.query("UPDATE platform.application_releases SET config='{\"voice_codes\":[\"cosyvoice-v2-fixture\"]}' WHERE app_id=$1",[f.appId]);
 const before=f.cloudCalls.length;await f.call({action:'unbinding',voice_id:voiceId,operation_id:randomUUID()});await f.service.close();
 assert.equal(f.cloudCalls.length,before,'a public/released route must not be deleted by private unbinding');assert.equal((await f.pool.query('SELECT count(*) FROM platform.application_voice_routes')).rows[0].count,'1');
});
test('admin binding view returns the first 100 pending jobs and says when more exist',{timeout:30000},async t=>{
 const f=await fixture(t,false),insert=(from:number,to:number)=>f.pool.query(`INSERT INTO platform.business_voice_jobs(id,tenant_id,user_id,kind,voice_code,fingerprint,remote_id,state)
  SELECT 'job-'||lpad(n::text,4,'0'),'root','device','binding','voice','fp','remote','pending_reconcile' FROM generate_series($1::int,$2::int) n`,[from,to]);
 assert.deepEqual(await f.service.bindings.adminView(root),{items:[],has_more:false});
 await insert(1,100);
 const exact=await f.service.bindings.adminView(root);assert.equal(exact.items.length,100);assert.equal(exact.has_more,false);
 await insert(101,101);
 const more=await f.service.bindings.adminView(root);assert.equal(more.items.length,100);assert.equal(more.has_more,true);
 assert.deepEqual(more.items,exact.items,'the extra row is not returned');
 const single=await f.service.bindings.adminView(root,'job-0101');assert.equal(single.items.length,1);assert.equal(single.has_more,false);
});

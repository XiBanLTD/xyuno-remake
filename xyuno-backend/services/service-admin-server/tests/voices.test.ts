import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { temporaryPostgres } from './helpers/postgres.js';
import { voicesSchema } from './helpers/voices-schema.js';
import { VoicesService } from '../src/business/voices.js';
import { PgVoicesRepository } from '../src/data/voices-repository.js';
import { SqliteVoiceUpstreamReferences } from '../src/data/voice-upstream-references.js';
import { HttpResourceManager } from '../src/infrastructure/resource-manager.js';
import { OssVoiceUploads } from '../src/infrastructure/voice-uploads.js';
import { FfprobeVoiceAudioValidator } from '../src/infrastructure/voice-audio.js';
import { ManagementFailure } from '../src/business/errors.js';
import type { Principal } from '../src/ports/bootstrap.js';
import type { VoicesOptions } from '../src/ports/voices.js';

const root:Principal={id:'root',name:'root',role:'superadmin'},dealer:Principal={id:'dealer',name:'dealer',role:'dealer'},other:Principal={id:'other',name:'other',role:'dealer'};
const clean=(value:any):any=>Array.isArray(value)?value.map(clean):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).filter(([key])=>key!=='created_at').map(([key,v])=>[key,clean(v)])):value;
async function fixture(t:{after:(fn:()=>Promise<void>)=>void},extra:Partial<VoicesOptions>={},handler?:(body:any,path:string,res:http.ServerResponse)=>boolean|Promise<boolean>){
 const temp=temporaryPostgres(),pool=new pg.Pool(temp.config);await pool.query(voicesSchema);
 const {Database}=createRequire(import.meta.url)('bun:sqlite');const sqlite=new Database(':memory:');sqlite.exec('CREATE TABLE cloud_snapshots(kind text,data text);CREATE TABLE operations(app_code text,result text,status text);CREATE TABLE voice_preview_routes(code text,voice_code text,state text);');
 const calls:any[]=[];const upstream=http.createServer(async(req,res)=>{let raw='';for await(const part of req)raw+=part;const body=JSON.parse(raw);calls.push({path:req.url,body});assert(req.headers.signature);if(await handler?.(body,req.url!,res))return;const data=req.url!.endsWith('/delete')?true:'cosyvoice-v2-'+createHash('sha256').update(body.audio_file_url).digest('hex').slice(0,12);res.setHeader('Content-Type','application/json');res.end(JSON.stringify({success:true,code:'20000001',request_id:req.url!.endsWith('/delete')?'fixture-delete':'fixture-create',data}));});
 await new Promise<void>(resolve=>upstream.listen(0,'127.0.0.1',resolve));const manager=new HttpResourceManager('fixture-app','fixture-app-key','http://127.0.0.1:'+(upstream.address() as any).port,1000);
 const service=new VoicesService(new PgVoicesRepository(pool),{systemCodes:['system'],upstreamReferences:new SqliteVoiceUpstreamReferences(sqlite),manager,...extra});
 t.after(async()=>{await service.close();upstream.closeAllConnections();await new Promise<void>(resolve=>upstream.close(()=>resolve()));sqlite.close();await pool.end();temp.close();});return {pool,sqlite,service,calls};
}
const body=(url='https://audio.invalid/voice.wav')=>({operation_id:randomUUID(),name:' 中文声音 ',model:'cosyvoice-v2',audio_file_url:url});
test('voice registration/delete match original Python and persist PG state with real HTTP provider calls', {timeout:30000},async t=>{
 const f=await fixture(t),created=body(),code='cosyvoice-v2-'+createHash('sha256').update(created.audio_file_url).digest('hex').slice(0,12),deleted={operation_id:randomUUID(),voice_code:code,confirm:code};
 const cases=[{method:'create',actor:dealer,body:created},{method:'create',actor:dealer,body:created},{method:'create',actor:dealer,body:{...created,operation_id:randomUUID()}},{method:'create',actor:other,body:created},{method:'view',actor:other},{method:'view',actor:dealer},{method:'delete',actor:other,body:deleted},{method:'delete',actor:dealer,body:deleted},{method:'delete',actor:dealer,body:deleted},{method:'view',actor:dealer}];
 const expected=JSON.parse(execFileSync(process.env.XYUNO_TEST_PYTHON||'python3',['-B',fileURLToPath(new URL('./helpers/voices-oracle.py',import.meta.url))],{env:{...process.env,XYUNO_LEGACY_ROOT:process.env.XYUNO_LEGACY_ROOT||'/Users/markqin/xb-project/xyuno'},input:JSON.stringify(cases),encoding:'utf8'}));
 for(const [i,step] of cases.entries()){let outcome:any;try{let result=await (f.service[step.method as 'create'] as any).call(f.service,step.actor,step.body);await f.service.idle();if(step.method==='create')result=await f.service.view(step.actor,result.job.id);if(step.method==='delete')result=await f.service.deletion(step.actor,result.job.id);if(step.method==='view'&&'deletions_has_more' in result){assert.equal((result as any).deletions_has_more,false);delete (result as any).deletions_has_more;}/* 用户 2026-12-28 授权新增的字段（PG14），Python 没有，对照前去掉 */outcome={status:200,body:clean(result)};}catch(error){assert(error instanceof ManagementFailure);outcome={status:{invalid:400,forbidden:403,not_found:404,conflict:409}[error.kind as 'invalid'],message:error.message};}const snapshot=clean((await f.pool.query('SELECT * FROM platform.voice_registrations ORDER BY id')).rows),deletions=clean((await f.pool.query('SELECT * FROM platform.voice_deletions ORDER BY id')).rows);assert.deepEqual({outcome,snapshot,deletions},expected[i],'voice Python parity step '+i);}
 assert.equal(f.calls.filter(c=>c.path.endsWith('/create')).length,1);assert.equal(f.calls.filter(c=>c.path.endsWith('/delete')).length,1);
});
test('voice list says when more than 50 deletion records exist and still returns the latest 50', {timeout:30000},async t=>{
 const f=await fixture(t),insert=(from:number,to:number)=>f.pool.query(`INSERT INTO platform.voice_deletions(id,creator_id,registration_id,voice_code,state,created_at)
  SELECT 'del-'||lpad(n::text,3,'0'),$3,'reg','voice-'||n,'completed',to_char(to_timestamp(1700000000+n) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') FROM generate_series($1::int,$2::int) n`,[from,to,dealer.id]);
 await f.pool.query("INSERT INTO platform.voice_registrations(id,creator_id,name,model,fingerprint,state) VALUES('reg',$1,'名称','cosyvoice-v2','fp','completed')",[dealer.id]);
 assert.equal((await f.service.view(dealer) as any).deletions_has_more,false);
 await insert(1,50);
 const exact=await f.service.view(dealer) as any;assert.equal(exact.deletions.length,50);assert.equal(exact.deletions_has_more,false);
 await insert(51,51);
 const more=await f.service.view(dealer) as any;assert.equal(more.deletions.length,50);assert.equal(more.deletions_has_more,true);
 assert.equal(more.deletions[0].id,'del-051');assert.equal(more.deletions.at(-1).id,'del-002','the oldest record is the one left out');
 assert.equal((await f.service.view(other) as any).deletions_has_more,false,'other creators are not counted');
});
test('voice uncertain writes do not replay; durable recovery and exact reference guards preserve deletion', {timeout:30000},async t=>{
 const f=await fixture(t,{},async(_body,path,res)=>{if(path.endsWith('/create')){res.destroy();return true;}return false;});const input=body();const initial=await f.service.create(dealer,input);await f.service.idle();assert.equal((await f.service.view(dealer,initial.job!.id) as any).job.state,'uncertain');
 await assert.rejects(f.service.create(dealer,{...input,operation_id:randomUUID()}),{kind:'conflict'});assert.equal(f.calls.length,1);
 await f.pool.query("UPDATE platform.voice_registrations SET state='completed',voice_code='voice-code' WHERE id=$1",[input.operation_id]);
 const deletion={operation_id:randomUUID(),voice_code:'voice-code',confirm:'voice-code'};
 await f.pool.query("INSERT INTO platform.managed_apps VALUES('app',$1)",[JSON.stringify({voice_codes:['voice-code']})]);await assert.rejects(f.service.delete(dealer,deletion),{kind:'conflict'});await f.pool.query('DELETE FROM platform.managed_apps');
 f.sqlite.query('INSERT INTO operations VALUES(?,?,?)').run('app',JSON.stringify({code:'voice-code'}),'uncertain');await assert.rejects(f.service.delete(dealer,deletion),{kind:'conflict'});f.sqlite.exec('DELETE FROM operations');
 f.sqlite.query('INSERT INTO operations VALUES(?,?,?)').run('app',JSON.stringify({code:'voice-code-substring'}),'uncertain');await f.service.delete(dealer,deletion);await f.service.idle();assert.equal((await f.service.deletion(dealer,deletion.operation_id)).job.state,'completed');
 await f.pool.query("UPDATE platform.voice_registrations SET state='running'");await f.service.recover();assert.equal((await f.pool.query('SELECT state FROM platform.voice_registrations')).rows[0].state,'uncertain');assert.equal(f.calls.length,2);
});
test('voice upload adapter private ACL, cleanup retry, failed upload and ffprobe unavailable stay explicit', {timeout:30000},async t=>{
 let now=1000,deleteFailures=1,puts=0;const events:any[]=[];
 const uploads=new OssVoiceUploads({put:async(key,data,options)=>{puts++;events.push(options.headers);},signatureUrl:()=> 'https://audio.invalid/upload.wav',delete:async()=>{if(deleteFailures-->0)throw Error('fixture OSS unavailable');}});
 const f=await fixture(t,{uploads,audio:{validate:async()=>'.wav'},now:()=>now});const id=randomUUID();await f.service.createUploaded(dealer,{operation_id:id,name:'upload',model:'cosyvoice-v2',filename:'x.wav'},new Uint8Array([1,2]));await f.service.idle();let row=(await f.pool.query('SELECT * FROM platform.voice_uploads')).rows[0];assert.equal(row.cleanup_state,'retrying');assert.equal(row.cleanup_after,1060);assert.equal(row.attempts,'1');assert.equal(events[0]['x-oss-object-acl'],'private');assert.equal(puts,1);now=1060;await f.service.cleanupDue();assert.equal((await f.pool.query('SELECT cleanup_state FROM platform.voice_uploads')).rows[0].cleanup_state,'deleted');
 await assert.rejects(uploads.delete('../outside.wav'));await assert.rejects(new FfprobeVoiceAudioValidator('/nonexistent/fixture-ffprobe').validate(new Uint8Array([1]),'x.wav'),{kind:'unavailable'});
 const failed=await fixture(t,{uploads:{...uploads,urlTtl:3600,objectKey:(id,suffix)=>id+suffix,putAndSign:async()=>{throw Error('fixture PUT lost response');},delete:async()=>{}},audio:{validate:async()=>'.wav'},now:()=>1000});await failed.service.createUploaded(dealer,{operation_id:randomUUID(),name:'failure',model:'cosyvoice-v2',filename:'x.wav'},new Uint8Array([1]));await failed.service.idle();assert.equal(failed.calls.length,0);assert.equal((await failed.pool.query('SELECT state FROM platform.voice_registrations')).rows[0].state,'failed');assert.equal((await failed.pool.query('SELECT cleanup_after FROM platform.voice_uploads')).rows[0].cleanup_after,1300);
});
test('voice global four-running admission is PG serialized and private business voices never enter dealer catalog', {timeout:30000},async t=>{
 const pending:http.ServerResponse[]=[];const f=await fixture(t,{presets:{'cosyvoice-v2-private':'must not leak'}},async(_body,path,res)=>{if(path.endsWith('/create')){pending.push(res);return true;}return false;});
 try{
  await Promise.all(Array.from({length:4},(_,i)=>f.service.create(dealer,body('https://audio.invalid/'+i+'.wav'))));
  await assert.rejects(f.service.create(dealer,body('https://audio.invalid/overflow.wav')),{kind:'conflict'});
  assert.equal((await f.pool.query("SELECT count(*) FROM platform.voice_registrations WHERE state='running'")).rows[0].count,'4');
 }finally{
  // Every admitted job must have reached the controlled HTTP provider before release.
  const end=Date.now()+3000;while(pending.length<4&&Date.now()<end)await new Promise(resolve=>setTimeout(resolve,10));
  pending.forEach((response,i)=>response.end(JSON.stringify({success:true,code:'20000001',data:'cosyvoice-v2-concurrent-'+i})));
 }
 await f.service.idle();assert.equal(f.calls.length,4);
 await f.pool.query("INSERT INTO platform.voice_registrations(id,creator_id,name,model,fingerprint,state,voice_code) VALUES('private','root','private title','cosyvoice-v2','private','completed','cosyvoice-v2-private')");
 await f.pool.query("INSERT INTO platform.business_voice_jobs VALUES('job','private','registration')");
 const view=await f.service.view(dealer) as any;assert(!view.voices.some((v:any)=>v.code==='cosyvoice-v2-private'));assert(!view.jobs.some((v:any)=>v.id==='private'));
 await assert.rejects(f.service.view(dealer,'private'),{kind:'not_found'});
 assert((await f.service.view(root) as any).jobs.some((v:any)=>v.id==='private'));
});
test('voice deletion checks every platform/upstream reference before side effects', {timeout:30000},async t=>{
 const f=await fixture(t);const input=body();await f.service.create(dealer,input);await f.service.idle();const code=(await f.pool.query('SELECT voice_code FROM platform.voice_registrations')).rows[0].voice_code;
 const cases:[string,string,unknown[],string][]=[
  ['platform.managed_apps','INSERT INTO platform.managed_apps VALUES($1,$2)',['app',JSON.stringify({timbre_code:code})],'APP 默认'],
  ['platform.devices','INSERT INTO platform.devices VALUES($1,$2)',['device',JSON.stringify({timbre_code:code})],'设备默认'],
  ['platform.app_owners','INSERT INTO platform.app_owners VALUES($1,$2)',['app',JSON.stringify({timbre_code:code})],'已登记'],
  ['platform.business_voice_bindings','INSERT INTO platform.business_voice_bindings VALUES($1,$2,$3)',['binding',code,'pending_reconcile'],'专属绑定'],
  ['platform.application_voice_routes','INSERT INTO platform.application_voice_routes VALUES($1,$2)',['route',code],'配置子应用'],
  ['platform.voice_previews','INSERT INTO platform.voice_previews VALUES($1,$2,$3)',['preview',code,'running'],'正在试听'],
  ['platform.app_drafts','INSERT INTO platform.app_drafts VALUES($1,$2)',['draft',JSON.stringify({timbre_code:code})],'草稿'],
  ['platform.sync_jobs','INSERT INTO platform.sync_jobs VALUES($1,$2,$3)',['sync',JSON.stringify({action:'push',nested:{voice:code}}),'uncertain'],'应用同步'],
 ];
 const deletion=()=>({operation_id:randomUUID(),voice_code:code,confirm:code});
 for(const [table,query,values,message] of cases){await f.pool.query(query,values);await assert.rejects(f.service.delete(dealer,deletion()),error=>error instanceof ManagementFailure&&error.kind==='conflict'&&error.message.includes(message));await f.pool.query('DELETE FROM '+table);}
 const upstreamCases:[string,string,unknown[],string][]=[
  ['voice_preview_routes','INSERT INTO voice_preview_routes VALUES(?,?,?)',['preview',code,'ready'],'试听子应用仍绑定'],
  ['voice_preview_routes','INSERT INTO voice_preview_routes VALUES(?,?,?)',[null,'unrelated','uncertain'],'创建结果待核实'],
  ['cloud_snapshots','INSERT INTO cloud_snapshots VALUES(?,?)',['app',JSON.stringify({timbre_code:code,ai_app_code:'app'})],'上游应用快照'],
  ['operations','INSERT INTO operations VALUES(?,?,?)',['app',JSON.stringify({value:code}),'running'],'上游管理操作'],
 ];
 for(const [table,query,values,message] of upstreamCases){f.sqlite.query(query).run(...values);await assert.rejects(f.service.delete(dealer,deletion()),error=>error instanceof ManagementFailure&&error.message.includes(message));f.sqlite.exec('DELETE FROM '+table);}
 assert.equal(f.calls.filter(c=>c.path.endsWith('/delete')).length,0);assert.equal((await f.pool.query('SELECT count(*) FROM platform.voice_deletions')).rows[0].count,'0');
});
test('voice quality rejections and delete prepare/rejected/unknown states preserve exact messages without replay', {timeout:30000},async t=>{
 let mode='normal';const f=await fixture(t,{prepareDelete:async()=>{if(mode==='prepare')throw new ManagementFailure('conflict','fixture detach requires reconciliation');}},async(body,path,res)=>{
  if(path.endsWith('/create')&&body.audio_file_url.includes('/quality-')){res.statusCode=400;res.end(JSON.stringify({success:false,code:'rejected',request_id:'quality-id',err_msg:body.audio_file_url.includes('short')?'valid audio too short!':'silent audio error!'}));return true;}
  if(path.endsWith('/delete')&&mode!=='normal'){if(mode==='unknown'){res.destroy();return true;}res.statusCode=400;res.end(JSON.stringify({success:false,code:'rejected',request_id:'delete-id'}));return true;}return false;
 });
 for(const kind of ['short','silent']){const input=body('https://audio.invalid/quality-'+kind+'.wav');await f.service.create(dealer,input);await f.service.idle();const row=(await f.service.view(dealer,input.operation_id) as any).job;assert.equal(row.state,'failed');assert.equal(row.request_id,'quality-id');assert(row.message.includes(kind==='short'?'有效语音过短':'未检测到有效语音'));}
 const input=body();await f.service.create(dealer,input);await f.service.idle();const code=(await f.service.view(dealer,input.operation_id) as any).job.voice_code;
 for(const state of ['prepare','rejected','unknown']){mode=state;const request={operation_id:randomUUID(),voice_code:code,confirm:code};await f.service.delete(dealer,request);await f.service.idle();const result=(await f.service.deletion(dealer,request.operation_id)).job;assert.equal(result.state,state==='unknown'?'uncertain':'failed');assert.equal((await f.service.view(dealer,input.operation_id) as any).job.state,state==='unknown'?'delete_uncertain':'completed');const count=f.calls.length;await f.service.delete(dealer,request);await f.service.idle();assert.equal(f.calls.length,count);}
});

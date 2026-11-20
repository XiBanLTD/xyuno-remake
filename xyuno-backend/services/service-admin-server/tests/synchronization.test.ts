import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {randomUUID,createHmac} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import pg from 'pg';
import {temporaryPostgres} from './helpers/postgres.js';
import {bootstrapLegacyPlatform} from './helpers/legacy-platform.js';
import {SqliteSynchronizationJournal,type JournalDatabase} from '../src/data/synchronization-journal.js';
import {PgSynchronizationStore} from '../src/data/synchronization-store.js';
import {BusinessSyncStore} from '../src/business/synchronization/store.js';
import {PgSynchronizationAccess} from '../src/data/synchronization-access.js';
import {BusinessSynchronizationAccess} from '../src/business/synchronization/access.js';
import {HttpResourceManager} from '../src/infrastructure/resource-manager.js';
import {ReentrantAdmissionLock} from '../src/infrastructure/admission-lock.js';
import {SynchronizationResources,root} from '../src/business/synchronization/resources.js';
import {OperationsService} from '../src/business/synchronization/operations.js';
import {SynchronizationService} from '../src/business/synchronization/service.js';
import {pythonJson,UpstreamManagementError} from '../src/business/synchronization/values.js';
import {ManagementFailure} from '../src/business/errors.js';
const until=async(check:()=>Promise<boolean>)=>{const end=Date.now()+10000;while(!await check()){if(Date.now()>end)throw Error('condition timeout');await new Promise(r=>setTimeout(r,20));}};

test('synchronization: real PG + SQLite + signed HTTP preserve drafts, uncertain journal, recovery, provision and Python fingerprints', {timeout:60000},async t=>{
 const temporary=temporaryPostgres(),pool=new pg.Pool(temporary.config),directory=mkdtempSync(join(tmpdir(),'xyuno-sync-test-'));
 const {Database}=createRequire(import.meta.url)('bun:sqlite') as {Database:new(path:string)=>JournalDatabase};
 const sqlite=new Database(join(directory,'journal.sqlite'));const journal=new SqliteSynchronizationJournal(sqlite,'test');await journal.initialize();
 let sync:SynchronizationService|undefined;
 t.after(async()=>{await sync?.close();sqlite.close();await pool.end();temporary.close();rmSync(directory,{recursive:true,force:true});});
 const old=await bootstrapLegacyPlatform(pool,directory,temporary.config);
 await pool.query(`CREATE TABLE IF NOT EXISTS platform.app_drafts(namespace TEXT NOT NULL,sn TEXT NOT NULL,code TEXT NOT NULL,revision BIGINT NOT NULL,fields TEXT NOT NULL,actor_id TEXT NOT NULL,state TEXT NOT NULL,message TEXT NOT NULL DEFAULT '',PRIMARY KEY(namespace,sn,code));CREATE TABLE IF NOT EXISTS platform.sync_jobs(id TEXT PRIMARY KEY,actor_id TEXT NOT NULL,target TEXT NOT NULL,state TEXT NOT NULL,message TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),finished_at TEXT);`);
 const calls:{path:string;body:any}[]=[],apps=new Map<string,Record<string,unknown>>([['app_t_parent',{ai_app_code:'app_t_parent',name:'parent',timbre_code:'preset',llm_variable:{retained:'original'}}],['app_u_existing',{ai_app_code:'app_u_existing',name:'existing',timbre_code:'preset',llm_variable:{}}]]);
 let loseNextCreate=false,mismatch=false;const server=http.createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);calls.push({path:req.url!,body});
  const expected=createHmac('sha256','test-enterprise-key').update(pythonJson({app_id:'test-app',data:body,timestamp:req.headers.timestamp,unique_id:req.headers.unique_id},true,false,true)).digest('base64');
  if(req.headers.signature!==expected){res.writeHead(401);res.end('{}');return;}
  let data:unknown;
  if(req.url==='/sn/query/info/get')data=body.sn_list.map((sn:string)=>({sn,status:'activated',biz_status:'available',app_key:'license-test',sku_code:'sku'}));
  else if(req.url==='/app/management/getBySn')data=[...apps.values()].slice((body.page_index-1)*20,body.page_index*20);
  else if(req.url==='/app/management/get')data={...apps.get(body.ai_app_code),...(mismatch&&body.ai_app_code==='app_u_existing'?{prologue:'mismatched'}:{})};
  else if(req.url==='/app/management/create'){if(loseNextCreate){loseNextCreate=false;req.socket.destroy();return;}const code='app_u_'+randomUUID().replaceAll('-','');data={...body,ai_app_code:code};apps.set(code,data as Record<string,unknown>);}
  else if(req.url==='/app/management/update'){data={...apps.get(body.ai_app_code),...body};apps.set(body.ai_app_code,data as Record<string,unknown>);}
  else if(req.url==='/app/management/delete'){apps.delete(body.ai_app_code);data={};}
  else if(req.url==='/app/memory/delete')data={};
  else{res.writeHead(404);res.end('{}');return;}
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify({success:true,code:'20000001',request_id:'upstream-fixture',data}));
 });server.listen(0,'127.0.0.1');await once(server,'listening');t.after(async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));});
 const manager=new HttpResourceManager('test-app','test-enterprise-key','http://127.0.0.1:'+(server.address() as any).port);
 const store=new BusinessSyncStore(new PgSynchronizationStore(pool,'test')),access=new BusinessSynchronizationAccess(new PgSynchronizationAccess(pool)),admission=new ReentrantAdmissionLock();
 const resources=new SynchronizationResources(manager,journal,access,{pairs:[{sn:'SN_A',license:'license-test'}],sku:'sku',appCode:'app_t_parent',customVariable:'prompt',clean:x=>x});
 const operations=new OperationsService(resources,store,new ReentrantAdmissionLock(),admission,()=>sync!.active());sync=new SynchronizationService(resources,store,admission,operations);
 await sync.recover();
 const body={sn:'SN_A',app_code:'app_u_existing',fields:{prologue:'草稿中文'},revision:0};
 const saved=await sync.saveDraft(body,root);assert.equal(saved.draft!.revision,1);
 const oldFlow=JSON.parse(execFileSync(old.python,['-B','-c',`import sys,json,time\nsys.path.insert(0,sys.argv[1]);sys.path.insert(0,sys.argv[1]+'/apps')\nfrom webui.test_server import ConsoleTests\nfrom webui.access import ROOT\nf=ConsoleTests();f.setUp()\ntry:\n c=f.console;c.by_sn={'SN_A':{'sn':'SN_A','license':f.manager.secret}};f.manager.status='activated'\n body=json.load(sys.stdin);saved=c.save_draft(body,ROOT)\n job=c.start_sync({'action':'push','sn':body['sn'],'app_code':body['app_code'],'revision':1},ROOT)\n for n in range(500):\n  row=c.sync_status(ROOT,job['job']['id'])['job']\n  if row['state']!='running':break\n  time.sleep(.01)\n print(json.dumps({'saved':saved,'state':row['state'],'message':row['message'],'draft':c.storage.draft(body['sn'],body['app_code']),'writes':len(f.manager.writes)},ensure_ascii=False))\nfinally:f.doCleanups()`, '/Users/markqin/xb-project/xyuno'],{input:JSON.stringify(body),encoding:'utf8'}));
 assert.deepEqual(saved,oldFlow.saved);
 assert.equal((await pool.query("SELECT count(*)::int AS n FROM platform.access_audit WHERE action='save_app_draft'")).rows[0].n,1);
 await assert.rejects(sync.saveDraft(body,root),(e:unknown)=>e instanceof ManagementFailure&&e.kind==='conflict');
 const pushed=await sync.start({action:'push',sn:'SN_A',app_code:'app_u_existing',revision:1},root);await until(async()=>!(await sync!.status(root,pushed.job.id)).job?.state.includes('running'));
 assert.equal((await sync.status(root,pushed.job.id)).job!.state,'completed');assert.equal((await store.draft('SN_A','app_u_existing'))!.state,'synced');
 assert.equal((await sync.status(root,pushed.job.id)).job!.state,oldFlow.state);assert.equal((await sync.status(root,pushed.job.id)).job!.message,oldFlow.message);assert.deepEqual(await store.draft('SN_A','app_u_existing'),oldFlow.draft);assert.equal(calls.filter(c=>c.path==='/app/management/update').length,oldFlow.writes);
 await sync.saveDraft({...body,revision:1,fields:{prologue:'uncertain-readback'}},root);mismatch=true;const unknown=await sync.start({action:'push',sn:'SN_A',app_code:'app_u_existing',revision:2},root);await until(async()=>!sync!.active());assert.equal((await sync.status(root,unknown.job.id)).job!.state,'uncertain');assert.equal((await store.draft('SN_A','app_u_existing'))!.state,'uncertain');await assert.rejects(sync.saveDraft({...body,revision:2},root));mismatch=false;
 // Unknown write must preserve one side effect attempt and replay its journal.
 await pool.query('DELETE FROM platform.app_drafts');sqlite.query('DELETE FROM operations').run();
 const op={operation_id:randomUUID(),action:'create',sn:'SN_A',app_code:'app_t_parent',fields:{prologue:'missing-created-resource'}};
 loseNextCreate=true;const before=calls.length,uncertain=await operations.mutate(op,root);assert.equal(uncertain.status,'uncertain');
 const replay=await operations.mutate(op,root);assert.equal(replay.replayed,true);assert.equal(calls.slice(before).filter(x=>x.path==='/app/management/create').length,1);
 await assert.rejects(operations.mutate({...op,fields:{prologue:'changed'}},root));await assert.rejects(operations.mutate({...op,operation_id:randomUUID()},root));
 const expected=execFileSync(old.python,['-B','-c',"import json,hashlib,sys;print(hashlib.sha256(json.dumps(json.load(sys.stdin),sort_keys=True,ensure_ascii=False).encode()).hexdigest())"],{input:JSON.stringify({...op,actor_id:'root'}),encoding:'utf8'}).trim();assert.equal((await journal.operation(op.operation_id))!.fingerprint,expected);
 await assert.rejects(operations.reconcile({operation_id:op.operation_id,fields:op.fields,confirm:op.operation_id},root));
 sqlite.query("UPDATE operations SET created_at='2020-01-01T00:00:00Z' WHERE id=?").run(op.operation_id);
 // Missing field cannot establish absence; add explicit nonmatching values first.
 delete apps.get('app_u_existing')!.prologue;
 await assert.rejects(operations.reconcile({operation_id:op.operation_id,fields:op.fields,confirm:op.operation_id},root));for(const app of apps.values())app.prologue='not-the-created-content';
 const proof=await operations.reconcile({operation_id:op.operation_id,fields:op.fields,confirm:op.operation_id},root);assert.equal(proof.status,'uncertain');assert.equal(proof.reconciliation.checks,2);assert.equal((await journal.operation(op.operation_id))!.status,'uncertain');assert.equal((await operations.reconcile({operation_id:op.operation_id,fields:op.fields,confirm:op.operation_id},root)).replayed,true);
 const clear=await operations.mutate({operation_id:randomUUID(),action:'clear_memory',sn:'SN_A',app_code:'app_u_existing',confirm:'app_u_existing'},root);assert.equal(clear.status,'completed');
 // Provision creates only missing routes, persists zero-version mapping before verification,
 // and publishes exactly the verified version. Repeat reuses the existing child.
 const created=old.run('mutate',{body:{action:'create_application',name:'synchronized app',config:{instructions:'instruction',timbre_code:'preset'}}}).ok;
 const provision=await sync.start({action:'provision',app_id:created.app_id},root);await until(async()=>!sync!.active());const state=(await sync.status(root,provision.job.id)).job;assert.equal(state!.state,'completed',JSON.stringify(state));
 const count=calls.filter(x=>x.path==='/app/management/create').length;const again=await sync.start({action:'provision',app_id:created.app_id},root);await until(async()=>!sync!.active());assert.equal((await sync.status(root,again.job.id)).job!.state,'completed');assert.equal(calls.filter(x=>x.path==='/app/management/create').length,count);assert.equal((await pool.query('SELECT version FROM platform.application_releases WHERE app_id=$1',[created.app_id])).rows[0].version,'1');
 const newApp=await access.application(root,created.app_id),oldApp=old.run('application',{id:created.app_id}).ok;assert.deepEqual(newApp.configurations,oldApp.configurations);
 const pull=await sync.start({action:'pull'},root);await until(async()=>!sync!.active());assert.equal((await sync.status(root,pull.job.id)).job!.state,'completed');assert.equal((await journal.get('catalog','all'))!.data.complete,true);
 // Recovery retains uncertain writes and makes read-only interrupted jobs failed.
 await store.createJob('recover-push','root',pythonJson({action:'push'}));await store.createJob('recover-pull','root',pythonJson({action:'pull'}));await journal.reserve({id:randomUUID(),action:'update',sn:'SN_B',app_code:'app_u_x',fingerprint:'test',actor_id:'root',status:'running'});await sync.recover();assert.equal((await store.job(root,'recover-push'))!.state,'uncertain');assert.equal((await store.job(root,'recover-pull'))!.state,'failed');assert.equal(await journal.running('SN_B'),false);
});

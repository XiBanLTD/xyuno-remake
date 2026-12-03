import test from 'node:test';
import assert from 'node:assert/strict';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {PgProvenanceStore} from '../../src/data/content-provenance/repository.js';
import {embedContentProvenance,readContentProvenance} from '../../src/infrastructure/content-provenance.js';
import {applyMigrations} from '../../src/data/migrations/runner.js';
import {componentMigrations} from '../../src/data/migrations/manifest.js';
import {createContentProvenance} from '../../src/runtime/content-provenance.js';
import {PgJobsRepository} from '../../src/data/repositories/jobs.js';
import {generationProvenance} from '../../src/business/content-provenance/record.js';
import {ContentProvenance} from '../../src/business/content-provenance/service.js';

test('generated labelled artifacts and historical TXT persist exact bytes with stable identity and tenant scope',async t=>{
 const pg=await localCaseDatabase(),db=new Database(pg.config,'output_assets');t.after(async()=>{await db.close();await pg.close();});await db.migrate();
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('a','tenant-a','up-a')");
 const store=new PgProvenanceStore(db,'历史快照'),service=new ContentProvenance(store,{producer_name:'producer',content_producer:'producer',algorithm_name:'algorithm'},{embed:(c,m,v)=>embedContentProvenance(c,m,v).payload,read:(c,m)=>{const r=readContentProvenance(c,m);return {metadata:r.metadata,contentHash:r.originalHash};}});
 const root={id:'root',role:'superadmin'},tenant={id:'admin',role:'admin',tenant_id:'tenant-a'},content='原文 <answer>内容</answer>\r\n🙂';
 await service.retainCompletion({id:'a',tenant_id:'tenant-a'},'new','model',content);
 await db.query("INSERT INTO generation_jobs(id,account_id,request_id,kind,fingerprint,input,status) VALUES('api:a:new','a','new','turn','new','{\"text\":\"用户原始关键词\"}','completed')");
 const current=(await service.list(tenant,{})).items[0];
 assert.equal(current.produce_id,current.metadata!.ProduceID);assert.ok(current.attachment_id);assert.ok(current.registered_at);assert.ok(current.attachment_bytes!>Buffer.byteLength(content));
 const file=await service.attachment(tenant,current.id);assert.equal(file.mime_type,'application/json');assert.match(file.file_name,/\.aigc\.json$/);const parsed=readContentProvenance(Buffer.from(file.content_base64,'base64'),file.mime_type);assert.equal(parsed.originalPayload.toString(),content);assert.deepEqual(parsed.metadata,current.metadata);
 assert.equal((await service.attachment(tenant,current.id)).content_base64,file.content_base64);assert.equal((await service.artifact(tenant,current.id)).content_base64,file.content_base64);
 const verification=await service.inspect(tenant,file);assert.equal(verification.status,'matched');const snapshot=verification.matches[0];assert.equal(snapshot.content_name,current.content_name);assert.equal(snapshot.input_summary,'用户原始关键词');assert.equal(snapshot.algorithm_name,'algorithm');assert.equal(snapshot.model,'model');assert.equal(snapshot.explicit_label_status,'unknown');assert.equal(snapshot.implicit_label_status,'recorded');assert.equal(snapshot.attachment_id,current.attachment_id);assert.equal((await service.inspect({...tenant,tenant_id:'other'},file)).matches.length,0);assert.equal((await service.inspect(tenant,file)).artifact_hash_matches,true);
 assert.equal(Buffer.from((await service.original(tenant,current.id)).content_base64,'base64').toString(),content);
 await assert.rejects(service.attachment({...tenant,tenant_id:'tenant-other'},current.id),{code:'attachment_not_found'});
 assert.equal((await service.list(tenant,{attachment_status:'linked',attachment_id:current.attachment_id!.slice(0,16)})).total,1);
 await db.query("INSERT INTO generation_jobs(id,account_id,request_id,kind,fingerprint,input,status,created_at) VALUES('historical','a','historical','turn','x','{}','completed','2026-01-01T00:00:00Z')");
 await db.query("INSERT INTO generation_steps(job_id,name,request_id,request,result) VALUES('historical','answer','historical','{}',jsonb_build_object('text',$1::text))",[content]);
 const before=(await service.list(tenant,{task_id:'historical'})).items[0];assert.equal(before.attachment_id,null,'GET must not implicitly register history');assert.equal(before.metadata,null);
 const register=()=>db.transaction(async c=>(await c.query('SELECT register_content_output($1,$2,$3,$4,$5,$6,$7,NULL) id',[before.id,before.tenant_id,before.account_id,before.job_id,before.step_name,before.content,before.created_at])).rows[0].id);
 const [one,two]=await Promise.all([register(),register()]);assert.equal(one,two);assert.match(one,/^[a-f0-9-]{36}$/);
 const registered=await service.detail(tenant,before.id);assert.equal(registered.produce_id,one);assert.equal(registered.metadata,null);assert.equal(registered.configuration_status,'historical_unmarked');assert.equal(new Date(registered.created_at).toISOString(),'2026-01-01T00:00:00.000Z');assert.ok(new Date(registered.registered_at!).getTime()>new Date(registered.created_at).getTime());
 assert.equal((await service.list(tenant,{produce_id:one})).total,1);assert.equal((await service.list(tenant,{produce_id:before.id})).total,0);
 assert.equal((await service.attachment(tenant,before.id)).content_base64,Buffer.from(content).toString('base64'));
 const registrationTime=registered.registered_at;await register();assert.equal(new Date((await service.detail(tenant,before.id)).registered_at!).getTime(),new Date(registrationTime!).getTime());
 await assert.rejects(db.query('SELECT register_content_output($1,$2,$3,$4,$5,$6,$7,NULL)',[before.id,before.tenant_id,before.account_id,before.job_id,before.step_name,'changed',before.created_at]),/content_output_identity_conflict/);
 await db.query("UPDATE generation_steps SET result=jsonb_build_object('text','changed') WHERE job_id='historical'");
 assert.equal((await service.detail(root,before.id)).attachment_id,null);await assert.rejects(service.attachment(root,before.id),{code:'attachment_not_found'});
 assert.equal((await db.query('SELECT count(*) count FROM content_output_assets')).rows[0].count,'2');
});


test('job step atomically persists labelled artifact; missing configuration and invalid metadata never pretend success',async t=>{
 const pg=await localCaseDatabase(),db=new Database(pg.config,'output_chain');t.after(async()=>{await db.close();await pg.close();});await db.migrate();await db.migrate();
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('a','tenant-a','up-a')");
 const config={producer_name:'主体',content_producer:'producer',algorithm_name:'algorithm'},store=new PgProvenanceStore(db);
 const service=new ContentProvenance(store,config,{embed:(c,m,v)=>embedContentProvenance(c,m,v).payload,read:(c,m)=>{const r=readContentProvenance(c,m);return {metadata:r.metadata,contentHash:r.originalHash};}});
 const actor={id:'admin',role:'admin',tenant_id:'tenant-a'};
 for(const id of ['job-labelled','job-invalid']){
  await db.query("INSERT INTO generation_jobs(id,account_id,request_id,kind,fingerprint,input,status,lease_owner) VALUES($1,'a',$1,'turn','x','{}','running','worker')",[id]);
  await db.query("INSERT INTO generation_steps(job_id,name,request_id,request) VALUES($1,'answer',$1,'{}')",[id]);
 }
 const repo=new PgJobsRepository(db),content='真实步骤输出\r\n🙂',provenance=generationProvenance(content,'job-labelled','answer','model',config);
 await repo.saveStep(['job-labelled','answer',JSON.stringify({text:content,provenance}),'worker']);
 const stored=await service.attachment(actor,provenance.id),download=await service.artifact(actor,provenance.id);
 assert.equal(stored.content_base64,download.content_base64);assert.equal((await service.inspect(actor,{file_name:download.file_name,mime_type:download.mime_type,content_base64:download.content_base64})).artifact_hash_matches,true);
 const bytes=Buffer.from(stored.content_base64,'base64');assert.equal(readContentProvenance(bytes,stored.mime_type).originalPayload.toString(),content);
 await repo.saveStep(['job-labelled','answer',JSON.stringify({text:content,provenance}),'worker']);
 assert.equal((await service.attachment(actor,provenance.id)).content_base64,stored.content_base64);
 await assert.rejects(service.attachment({...actor,tenant_id:'tenant-b'},provenance.id),{code:'attachment_not_found'});
 const invalid=generationProvenance('bad','job-invalid','answer','model',config);invalid.metadata.ContentProducer='bad\nsubject';
 await assert.rejects(repo.saveStep(['job-invalid','answer',JSON.stringify({text:'bad',provenance:invalid}),'worker']),(error:unknown)=>error instanceof Error&&error.cause instanceof Error&&error.cause.message==='invalid_content_provenance_metadata');
 assert.equal((await db.query("SELECT result FROM generation_steps WHERE job_id='job-invalid'")).rows[0].result,null);
 assert.equal((await db.query("SELECT count(*) FROM content_provenance_records WHERE job_id='job-invalid'")).rows[0].count,'0');
 const missing=new ContentProvenance(store,{producer_name:'',content_producer:'',algorithm_name:''},{embed:()=>{throw Error('must not embed unconfigured generation')},read:()=>({metadata:null,contentHash:null})});
 await missing.retainCompletion({id:'a',tenant_id:'tenant-a'},'missing','model','未配置主体的原文');
 const missingRow=(await service.list(actor,{})).items.find(r=>r.configuration_status==='missing_producer_configuration')!;
 await assert.rejects(service.attachment(actor,missingRow.id),{code:'producer_not_configured'});await assert.rejects(service.artifact(actor,missingRow.id),{code:'producer_not_configured'});
 assert.equal(Buffer.from((await service.original(actor,missingRow.id)).content_base64,'base64').toString(),'未配置主体的原文');
});


test('version 12 upgrade labels genuine retained output without changing original evidence or historical bytes',async t=>{
 const pg=await localCaseDatabase(),db=new Database(pg.config,'output_upgrade');t.after(async()=>{await db.close();await pg.close();});
 await db.query('CREATE SCHEMA output_upgrade');
 await db.transaction(c=>applyMigrations(c,db.schema,componentMigrations('core',db.schema).filter(m=>m.version<=12)));
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('a','tenant-a','up-a')");
 const service=createContentProvenance(db),actor={id:'admin',role:'admin',tenant_id:'tenant-a'},content='旧成品的真实生成内容\r\n🙂';
 await service.retainCompletion({id:'a',tenant_id:'tenant-a'},'before-upgrade','model',content);
 await db.query("SELECT register_content_output('history-test','tenant-a','a','historic-job','answer','真实历史原文','2026-01-01',NULL)");
 const before=(await db.query("SELECT * FROM content_output_assets WHERE job_id<>'historic-job'")).rows[0];
 assert.equal(before.content_bytes.toString(),content);assert.equal(before.mime_type,'text/plain; charset=utf-8');
 await db.migrate();await db.migrate();
 const after=(await db.query("SELECT * FROM content_output_assets WHERE record_id=$1",[before.record_id])).rows[0];
 for(const key of ['record_id','produce_id','attachment_id','content_hash'])assert.equal(after[key],before[key]);
 assert.equal(new Date(after.original_created_at).getTime(),new Date(before.original_created_at).getTime());assert.equal(new Date(after.registered_at).getTime(),new Date(before.registered_at).getTime());
 const file=await service.artifact(actor,before.record_id);assert.deepEqual(Buffer.from(file.content_base64,'base64'),after.content_bytes);assert.equal((await service.inspect(actor,{file_name:file.file_name,mime_type:file.mime_type,content_base64:file.content_base64})).artifact_hash_matches,true);
 const history=(await db.query("SELECT * FROM content_output_assets WHERE job_id='historic-job'")).rows[0];assert.equal(history.content_bytes.toString(),'真实历史原文');assert.equal(history.mime_type,'text/plain; charset=utf-8');
});

import test from 'node:test';
import pg from 'pg';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {temporaryPostgres} from '../helpers/postgres.mjs';
import {Database} from '../../src/data/database.js';
import {PgJobsRepository} from '../../src/data/repositories/jobs.js';
import {generationProvenance} from '../../src/business/content-provenance/record.js';
import {createContentProvenance} from '../../src/runtime/content-provenance.js';

test('real step retention, migration idempotency, tenant scope and artifact verification',{timeout:30000},async()=>{
 const socket=process.env.XINYUZHOU_TEST_EXISTING_SOCKET;
 let temporary;
 if(socket){
  assert.match(socket,/^\/private\/tmp\/xyuno-admin-pg-[a-zA-Z0-9]+$/);
  const database='provenance_test_'+randomUUID().replaceAll('-','');
  const admin=new pg.Client({host:socket,user:'postgres',database:'postgres'});await admin.connect();
  await admin.query(`CREATE DATABASE "${database}"`);
  temporary={config:{host:socket,user:'postgres',database},async close(){await admin.query(`DROP DATABASE "${database}"`);await admin.end();}};
 }else temporary=temporaryPostgres();
 const db=new Database(temporary.config,'provenance_test');
 try{
 await db.migrate();await db.migrate();
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('user-a','tenant-a','up-a'),('user-b','tenant-b','up-b')");
 await db.query(`INSERT INTO generation_jobs(id,account_id,request_id,kind,fingerprint,input,status,lease_owner) VALUES('job-a','user-a','request-a','turn','fp','{}','running','worker')`);
 await db.query(`INSERT INTO generation_steps(job_id,name,request_id,request) VALUES('job-a','answer','model-request','{"model":"test-model"}')`);
 const config={producer_name:'测试主体',content_producer:'TEST-PRODUCER',algorithm_name:'测试算法'};
 const content='AI生成内容测试\n你好 👋';const provenance=generationProvenance(content,'job-a','answer','test-model',config);
 const repository=new PgJobsRepository(db),values=['job-a','answer',JSON.stringify({text:content,provenance}),'worker'];
 assert.equal((await repository.saveStep(values)).rows.length,1);await repository.saveStep(values);
 assert.equal((await db.query('SELECT count(*) FROM content_provenance_records')).rows[0].count,'1');
 const service=createContentProvenance(db),actor={id:'a',role:'admin',tenant_id:'tenant-a'},other={id:'b',role:'admin',tenant_id:'tenant-b'};
 const rows=await service.list(actor,{});assert.equal(rows.total,1);assert.equal(rows.items[0].metadata.ProduceID,provenance.id);
 assert.equal((await service.list(other,{})).total,0);
 await assert.rejects(()=>service.detail(other,provenance.id),e=>e.code==='record_not_found');
 const artifact=await service.artifact(actor,provenance.id);
 const input={file_name:artifact.file_name,mime_type:artifact.mime_type,content_base64:artifact.content_base64};
 assert.equal((await service.inspect(actor,input)).status,'matched');assert.equal((await service.inspect(actor,input)).artifact_hash_matches,true);
 const spaced=Buffer.from(JSON.stringify(JSON.parse(Buffer.from(input.content_base64,'base64').toString()),null,2)).toString('base64');const spacedResult=await service.inspect(actor,{...input,content_base64:spaced});assert.equal(spacedResult.content_matches,true);assert.equal(spacedResult.artifact_hash_matches,false);assert.equal((await service.inspect(other,input)).status,'unmatched');
 const envelope=JSON.parse(Buffer.from(input.content_base64,'base64').toString());envelope.AIGC.ContentProducer='FORGED';
 assert.equal((await service.inspect(actor,{...input,content_base64:Buffer.from(JSON.stringify(envelope)).toString('base64')})).status,'unmatched');
 envelope.content='tampered';await assert.rejects(()=>service.inspect(actor,{...input,content_base64:Buffer.from(JSON.stringify(envelope)).toString('base64')}),e=>e.code==='invalid_provenance_file');
 await service.retainCompletion({id:'user-a',tenant_id:'tenant-a'},'sync-request','test-model','同步输出');await service.retainCompletion({id:'user-a',tenant_id:'tenant-a'},'sync-request','test-model','同步输出');assert.equal((await service.list(actor,{})).total,2);
 const snapshot=service.completionRecord({id:'user-a',tenant_id:'tenant-a'},'recovered-request','test-model','补偿原文\r\n🙂');snapshot.created_at='2026-12-01T01:02:03.000Z';
 const {PgProvenanceStore}=await import('../../src/data/content-provenance/repository.js');const retainedStore=new PgProvenanceStore(db);
 await retainedStore.retainSynchronous(snapshot);await retainedStore.retainSynchronous(snapshot);
 assert.equal(new Date((await service.detail(actor,snapshot.id)).created_at).toISOString(),snapshot.created_at);
 await assert.rejects(retainedStore.retainSynchronous({...snapshot,content:'different',content_hash:'0'.repeat(64)}),{code:'provenance_identity_conflict'});
 assert.equal((await service.detail(actor,snapshot.id)).content,snapshot.content);
 await db.query("UPDATE generation_jobs SET lease_owner='new-worker'");assert.equal((await repository.saveStep(values)).rows.length,0);
 assert.throws(()=>service.list({id:'x',role:'user'},{}),e=>e.code==='permission_denied');
 }finally{await db.close();await temporary.close();}
});

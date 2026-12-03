import test from 'node:test';
import assert from 'node:assert/strict';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {historicalSupplementSnapshot,supplementHistoricalContent} from '../../src/data/content-provenance/supplements.js';
import {PgProvenanceStore} from '../../src/data/content-provenance/repository.js';
import {ContentProvenance} from '../../src/business/content-provenance/service.js';

test('historical supplements preserve original evidence, identity, time, tenant isolation and missing metadata verification',async t=>{
 const pg=await localCaseDatabase(),db=new Database(pg.config,'supplement_test');
 t.after(async()=>{await db.close();await pg.close();});await db.migrate();await db.migrate();
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('a','tenant-a','up-a'),('b','tenant-b','up-b')");
 for(const [id,account,status] of [['one','a','completed'],['two','b','completed'],['failed','a','failed']]){
  await db.query("INSERT INTO generation_jobs(id,account_id,request_id,kind,fingerprint,input,status,created_at) VALUES($1,$2,$1,'turn',$1,'{}',$3,'2026-10-20T12:00:00+08:00')",[id,account,status]);
  await db.query("INSERT INTO generation_steps(job_id,name,request_id,request,result) VALUES($1,'answer',$1,'{\"model\":\"qwen3.7-plus\"}',jsonb_build_object('text',$2::text))",[id,'真实模型输出\r\n🙂 '+id]);
 }
 const sourceBefore=await db.transaction(historicalSupplementSnapshot,{readOnlySnapshot:true});assert.equal(sourceBefore.candidates,2);
 const declaration={producer_name:'南京芯伴智能科技有限公司',content_producer:'南京芯伴智能科技有限公司',algorithm_name:'芯宇宙智能内容生成算法',actor:'maintenance-script:user-authorized',source:'本地历史 · 用户授权补录',basis:'当前用户确认声明；非原始文件元数据'};
 assert.equal((await db.transaction(c=>supplementHistoricalContent(c,declaration))).inserted,2);
 const retained=(await db.query('SELECT * FROM content_provenance_supplements ORDER BY history_id')).rows;
 assert.equal((await db.transaction(c=>supplementHistoricalContent(c,{...declaration,algorithm_name:'changed',actor:'other'}))).inserted,0);
 assert.deepEqual((await db.query('SELECT * FROM content_provenance_supplements ORDER BY history_id')).rows,retained,'Retry must preserve original registration snapshots');
 assert.deepEqual(await db.transaction(historicalSupplementSnapshot,{readOnlySnapshot:true}),sourceBefore);
 assert.equal((await db.query('SELECT count(*) FROM content_provenance_records')).rows[0].count,'0');
 const root={id:'root',role:'superadmin'},tenant={id:'admin',role:'admin',tenant_id:'tenant-a'};
 const service=new ContentProvenance(new PgProvenanceStore(db,'真实历史快照'),declaration,{embed:()=>{throw Error('Historical artifacts forbidden');},read:()=>({metadata:null,contentHash:null})});
 const listed=await service.list(tenant,{});assert.equal(listed.total,1);const record=listed.items[0];
 assert.equal(record.metadata,null);assert.equal(record.configuration_status,'historical_unmarked');assert.equal(record.implicit_label_status,'missing');
 assert.equal(record.supplemental_status,'recorded');assert.match(record.supplemental_metadata!.ProduceID,/^supplement_[a-f0-9]{32}$/);
 assert.notEqual(record.supplemental_metadata!.ProduceID,record.id);assert.equal(record.supplemental_metadata!.ReservedCode1,record.content_hash);
 assert.equal(record.supplemental_metadata!.ContentPropagator,declaration.content_producer);assert.equal(record.supplemental_model,'qwen3.7-plus');
 assert.equal(record.supplemental_algorithm_name,declaration.algorithm_name);assert.equal(record.supplemented_by,declaration.actor);
 assert.ok(new Date(record.supplemented_at!).getTime()>new Date(record.created_at).getTime());
 await assert.rejects(service.artifact(root,record.id),{code:'historical_content_unmarked'});
 await assert.rejects(service.detail({...tenant,tenant_id:'tenant-b'},record.id),{code:'record_not_found'});
 const original=await service.original(root,record.id);
 const inspected=await service.inspect(tenant,original);
 assert.equal(inspected.status,'missing_metadata');assert.equal(inspected.metadata,null);assert.equal(inspected.artifact_hash_matches,false);assert.equal(inspected.historical_content_match,true);
 await db.query("UPDATE generation_steps SET result=jsonb_build_object('text','changed') WHERE job_id='one' AND name='answer'");
 const changed=await service.detail(root,record.id);assert.equal(changed.supplemental_status,'content_changed');assert.equal(changed.supplemental_metadata,null);
 await assert.rejects(db.transaction(c=>supplementHistoricalContent(c,declaration)),/source changed/);
 assert.deepEqual((await db.query('SELECT * FROM content_provenance_supplements ORDER BY history_id')).rows,retained,'Changed original must not overwrite declarations');
 await db.query("UPDATE accounts SET tenant_id='tenant-new' WHERE id='a'");
 const transferred=await service.detail({id:'new',role:'admin',tenant_id:'tenant-new'},record.id);
 assert.equal(transferred.supplemental_metadata,null);assert.equal(transferred.supplemental_status,null);assert.equal(transferred.supplemented_by,null);assert.equal(transferred.supplemental_source,null);assert.equal(transferred.supplemental_algorithm_name,null);
});

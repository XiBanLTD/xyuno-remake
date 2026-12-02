import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {randomUUID} from 'node:crypto';
import {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {ContentVerifications} from '../../src/business/content-provenance/verifications.js';
import {PgVerificationStore} from '../../src/data/content-provenance/verifications.js';
import {createContentProvenance} from '../../src/runtime/content-provenance.js';
import {generationProvenance} from '../../src/business/content-provenance/record.js';
import {embedContentProvenance} from '../../src/infrastructure/content-provenance.js';
import sharp from 'sharp';

test('business verification history: real codec, repeated files, retry identity, invalid files, errors and authorization',{timeout:30000},async()=>{
 const socket=process.env.XINYUZHOU_TEST_EXISTING_SOCKET;assert.match(socket,/^\/private\/tmp\/xyuno-admin-pg-[a-zA-Z0-9]+$/);
 const name='verification_test_'+randomUUID().replaceAll('-',''),admin=new pg.Client({host:socket,user:'postgres',database:'postgres'});await admin.connect();await admin.query(`CREATE DATABASE "${name}"`);
 const db=new Database({host:socket,user:'postgres',database:name},'webapp2');
 try{await db.migrate();await migrateCaseSchema(db);await migrateCaseSchema(db);
 const core=createContentProvenance(db);let unavailable=false,calls=0;
 const service=new ContentVerifications(new PgVerificationStore(db),async(a,b)=>{calls++;if(unavailable)throw new Error('offline');return core.inspect(a,b);});
 const a={id:'actor-a',role:'admin',tenant_id:'tenant-a'},b={id:'actor-b',role:'admin',tenant_id:'tenant-b'},root={id:'root',role:'superadmin',tenant_id:null};
 const text='测试内容',p=generationProvenance(text,'test-job','answer','test-model',{producer_name:'测试主体',content_producer:'TEST',algorithm_name:'测试'});
 const content_base64=embedContentProvenance(Buffer.from(text),'text/plain',p.metadata).payload.toString('base64');
 const input={file_name:'测试.json',mime_type:'application/json',content_base64,request_id:randomUUID()};
 const first=await service.inspect(a,input);assert.equal(first.status,'unmatched');assert.equal(first.actor_id,a.id);assert.equal(first.tenant_id,a.tenant_id);assert.equal(first.metadata.ProduceID,p.id);
 const retry=await service.inspect(a,input);assert.equal(retry.id,first.id);assert.equal(calls,1);
 await assert.rejects(()=>service.inspect(a,{...input,file_name:'changed.json'}),e=>e.code==='idempotency_conflict');
 const second=await service.inspect(a,{...input,request_id:randomUUID()});assert.notEqual(second.id,first.id);assert.equal((await service.list(a,{})).total,2);
 assert.equal((await service.list(a,{q:input.request_id})).total,1);assert.equal((await service.list(b,{})).total,0);await assert.rejects(()=>service.detail(b,first.id),e=>e.code==='verification_not_found');
 const bad=await service.inspect(a,{...input,request_id:randomUUID(),content_base64:Buffer.from('{broken').toString('base64')});assert.equal(bad.status,'invalid_file');assert.equal((await service.detail(a,bad.id)).error_code,'invalid_provenance_file');
 const png=await sharp({create:{width:2,height:2,channels:3,background:'#fff'}}).png().toBuffer();const missing=await service.inspect(a,{...input,request_id:randomUUID(),mime_type:'image/png',content_base64:png.toString('base64')});assert.equal(missing.status,'missing_metadata');
 const unknown={...input,request_id:randomUUID()};unavailable=true;await assert.rejects(()=>service.inspect(a,unknown),e=>e.code==='verification_service_unavailable');let record=(await service.list(a,{q:unknown.request_id})).items[0];assert.equal(record.status,'system_error');unavailable=false;const recovered=await service.inspect(a,unknown);assert.equal(recovered.id,record.id);assert.equal(recovered.status,'unmatched');
 const global=await service.inspect(root,{...input,request_id:randomUUID()});assert.equal(global.tenant_id,null);assert.equal((await service.list(a,{})).items.some(r=>r.id===global.id),false);await assert.rejects(()=>service.inspect({...root,role:'admin',tenant_id:'tenant-a'},{...input,request_id:global.request_id}),e=>e.code==='idempotency_conflict');
 const concurrent={...input,request_id:randomUUID()};const parallel=await Promise.all([service.inspect(a,concurrent),service.inspect(a,concurrent)]);assert.equal(parallel[0].id,parallel[1].id);assert.equal((await service.list(a,{q:concurrent.request_id})).total,1);
 const interrupted={...input,request_id:randomUUID()};unavailable=true;await assert.rejects(()=>service.inspect(a,interrupted));const waiting=(await service.list(a,{q:interrupted.request_id})).items[0];await db.query("UPDATE business_archive.content_verifications SET status='processing' WHERE id=$1",[waiting.id]);unavailable=false;const resumed=await service.inspect(a,interrupted);assert.equal(resumed.id,waiting.id);assert.equal(resumed.status,'unmatched');
 assert.deepEqual((await service.detail(a,first.id)).metadata,first.metadata);
 const columns=(await db.query("SELECT column_name FROM information_schema.columns WHERE table_schema='business_archive' AND table_name='content_verifications'")).rows.map(r=>r.column_name);assert.equal(columns.includes('content_base64'),false);
 }finally{await db.close();await admin.query(`DROP DATABASE "${name}"`);await admin.end();}
});

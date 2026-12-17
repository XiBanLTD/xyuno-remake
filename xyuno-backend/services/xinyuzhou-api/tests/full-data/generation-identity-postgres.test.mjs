import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {userInfo} from 'node:os';
import {Database} from '../../src/data/database.js';
import {PgGenerationStore} from '../../src/data/repositories/generation-reviews.js';
import {GenerationReviews} from '../../src/business/product/generation-reviews.js';

// Explicit opt-in; always creates and removes a fresh database, never uses a running business DB.
test('generation identity persists across independent PostgreSQL pools', {skip:process.env.GENERATION_IDENTITY_PG!=='1'}, async()=>{
 const config={host:'127.0.0.1',user:process.env.PGUSER || userInfo().username,database:'postgres'};
 const admin=new pg.Client(config); await admin.connect();
 const name=`generation_identity_${process.pid}_${Date.now()}`;
 let a,b,c;
 try {
  await admin.query(`CREATE DATABASE "${name}"`);
  a=new Database({...config,database:name},'identity_test'); b=new Database({...config,database:name},'identity_test');
  await a.query(`CREATE SCHEMA identity_test;
   CREATE TABLE accounts(id text PRIMARY KEY,tenant_id text NOT NULL,product_status text NOT NULL);
   INSERT INTO accounts VALUES('a','t','active');
   CREATE TABLE case_archive_settings(singleton boolean PRIMARY KEY,enabled boolean);
   INSERT INTO case_archive_settings VALUES(true,true);
   CREATE TABLE assets(id text PRIMARY KEY,account_id text,status text,object_key text);
   CREATE TABLE asset_references(asset_id text);
   CREATE TABLE case_archive_assets(review_id text,asset_id text);
   CREATE TABLE generation_reviews(id text PRIMARY KEY,account_id text REFERENCES accounts(id),source_id text,source_version bigint,
    input_text text,input_images text[],generated_text text,generated_images text[],generated_audio text[] NOT NULL DEFAULT '{}',
    status text DEFAULT 'pending',decided_at timestamptz,
    UNIQUE(account_id,source_id,source_version));`);
  c=new Database({...config,database:name},'identity_test');
  const services=[a,b,c].map(db=>new GenerationReviews(new PgGenerationStore(db)));
  const {default:express}=await import('express');
  const {generationIngress}=await import('../../src/api/cases/generation.js');
  const tokenA='a'.repeat(32),tokenB='b'.repeat(32),tokenC='c'.repeat(32);
  let credentials={t:{nodeA:tokenA,nodeB:tokenB},other:{nodeC:tokenC}};
  const app=express();
  generationIngress(async()=>credentials,[],(tenant,body)=>services[0].submit(tenant,body),async()=>null,
   (tenant,ids)=>services[2].lookup(tenant,ids))(app);
  const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
  const call=async(token,path,body)=>{
   const r=await fetch(`http://127.0.0.1:${server.address().port}/internal/v1/generation-reviews${path}`,{
    method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify(body)});
   return {status:r.status,body:await r.json()};
  };
  try {
   const submitted=await call(tokenA,'',{tenant_id:'t',account_id:'a',source_id:'http',source_version:1,generated_text:'sample'});
   assert.equal(submitted.status,200);
   const ids=[submitted.body.data.id,'gen_'+'0'.repeat(64)];
   assert.equal((await call(tokenB,'/lookup',{ids})).body.data.items.length,1);
   const duplicate=await call(tokenB,'/lookup',{ids:[ids[0],ids[1],ids[0]]});
   assert.deepEqual(duplicate.body.data.items.map(row=>row.id),[ids[0]]);
   assert.equal((await call(tokenB,'/lookup',{ids:[]})).status,400);
   assert.equal((await call(tokenB,'/lookup',{ids:Array(101).fill(ids[0])})).status,400);
   assert.equal((await call(tokenB,'/lookup',{ids:Array(100).fill(ids[0])})).body.data.items.length,1);
   assert.deepEqual((await call(tokenC,'/lookup',{ids})).body.data,
    {items:[],errors:ids.toSorted().map(id=>({id,code:'not_found'}))});
   credentials={t:{nodeA:tokenA},other:{nodeC:tokenC}};
   assert.equal((await call(tokenB,'/lookup',{ids})).status,401);
   assert.equal((await call(tokenA,'/lookup',{ids})).status,200);
   await a.query('DELETE FROM generation_reviews');
  } finally {await new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
  const body={tenant_id:'t',account_id:'a',source_id:'synthetic',source_version:7,generated_text:'synthetic sample'};
  const results=await Promise.all(Array.from({length:32},(_,i)=>services[i%2].submit('t',body)));
  assert.equal(new Set(results.map(r=>r.id)).size,1);
  assert.equal((await a.query('SELECT count(*)::int n FROM generation_reviews')).rows[0].n,1);
  await assert.rejects(services[1].submit('t',{...body,generated_text:'changed'}),e=>e.code==='idempotency_conflict');
  const next=await services[1].submit('t',{...body,source_version:8});
  assert.notEqual(next.id,results[0].id);
  assert.equal((await a.query('SELECT status FROM generation_reviews WHERE id=$1',[results[0].id])).rows[0].status,'cancelled');
  await assert.rejects(services[0].submit('t',{...body,source_version:6}),e=>e.code==='case_superseded');
  const found=await services[1].lookup('t',[results[0].id,next.id]);assert.equal(found.items.length,2);
  assert.equal(found.items.find(r=>r.id===next.id).snapshot_digest,next.snapshot_digest);
  assert.deepEqual(await services[0].lookup('other',[next.id]),{items:[],errors:[{id:next.id,code:'not_found'}]});
 } finally {
  await Promise.all([a?.close(),b?.close(),c?.close()]);
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);await admin.end();
 }
});

test('publication resubmission uses persisted PostgreSQL mutation identity', {skip:process.env.GENERATION_IDENTITY_PG!=='1'}, async()=>{
 const {runMutation}=await import('../../src/business/idempotency/mutation.js');
 const {PgIdempotencyRepository}=await import('../../src/data/repositories/idempotency.js');
 const {PgOperationsRepository}=await import('../../src/data/repositories/product-operations.js');
 const {ProductOperations}=await import('../../src/business/product/operations.js');
 const {getTableConfig}=await import('drizzle-orm/pg-core');
 const tables=await import('../../src/data/schema/tables.js');
 const config={host:'127.0.0.1',user:process.env.PGUSER || userInfo().username,database:'postgres'};
 const admin=new pg.Client(config);await admin.connect();
 const name=`publication_identity_${process.pid}_${Date.now()}`;let a,b;
 try {
  await admin.query(`CREATE DATABASE "${name}"`);
  a=new Database({...config,database:name},'identity_test');b=new Database({...config,database:name},'identity_test');
  await a.query('CREATE SCHEMA identity_test');
  // Minimal synthetic tables use actual ORM column types; no running business data or triggers.
  for(const table of [tables.idempotency,tables.sharedWorks,tables.productReviews,tables.assetReferences]){
   const c=getTableConfig(table);await a.query(`CREATE TABLE "${c.name}" (${c.columns.map(col=>`"${col.name}" ${col.getSQLType()}`).join(',')})`);
  }
  await a.query(`ALTER TABLE idempotency ADD PRIMARY KEY(account_id,key);
   ALTER TABLE product_reviews ADD PRIMARY KEY(id);
   ALTER TABLE product_reviews ALTER status SET DEFAULT 'pending';
   ALTER TABLE product_reviews ALTER reason SET DEFAULT '';
   INSERT INTO shared_works(id,account_id,source_work_id,visibility) VALUES('pub','a','work','private')`);
  const operations=new ProductOperations();
  const input={publication_id:'pub',work_id:'work',source_revision:7,requested_visibility:'public',snapshot:{kind:'character',name:'synthetic',content:{identity:'sample'}}};
  const submit=(db,key,body=input)=>runMutation({run:fn=>db.transaction(client=>fn({idempotency:new PgIdempotencyRepository(client),perform:()=>operations.submitPublication({repository:new PgOperationsRepository(client),core:{enforce:async()=>{}}},{id:'a'},body)}))},'a',key,{method:'PATCH',path:'/publications/pub',body});
  const rows=await Promise.all(Array.from({length:24},(_,i)=>submit(i%2?a:b,'same-request')));
  assert.equal(new Set(rows.map(r=>r.review_id)).size,1);
  assert.equal((await a.query('SELECT count(*)::int n FROM product_reviews')).rows[0].n,1);
  await assert.rejects(submit(b,'same-request',{...input,source_revision:8}),e=>e.code==='idempotency_conflict');
  const {CaseService,digest}=await import('../../src/business/cases/service.js');
  const saved=(await a.query('SELECT * FROM product_reviews WHERE id=$1',[rows[0].review_id])).rows[0];
  assert.deepEqual(saved.snapshot,input.snapshot);assert.equal(saved.source_revision,7);
  const archived={domain:'review',case_id:'pub',attempt_id:saved.id,tenant_id:'t',evidence:{snapshot:saved.snapshot,source_revision:saved.source_revision}};
  const cases=new CaseService({history:async()=>[archived],decisions:async()=>[]},async()=>({}));
  const archive=await cases.archive('review','pub',{actor:{id:'admin',role:'admin',tenant_id:'t'},query:{}});
  assert.equal(archive.items[0].attempt_id,saved.id);
  assert.equal(archive.items[0].snapshot_digest,digest(input.snapshot));
  assert.equal(digest({content:input.snapshot.content,name:'synthetic',kind:'character'}),archive.items[0].snapshot_digest);
  const next=await submit(b,'new-request');assert.notEqual(next.review_id,rows[0].review_id);
  assert.equal((await a.query("SELECT count(*)::int n FROM product_reviews WHERE status='pending'")).rows[0].n,1);
  assert.equal((await a.query('SELECT status FROM product_reviews WHERE id=$1',[rows[0].review_id])).rows[0].status,'cancelled');
 } finally {await Promise.all([a?.close(),b?.close()]);await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);await admin.end();}
});

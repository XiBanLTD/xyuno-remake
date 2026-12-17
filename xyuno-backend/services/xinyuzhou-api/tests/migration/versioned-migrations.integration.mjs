import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {Database} from '../../src/data/database.js';
import {applyMigrations,migrateComponent,withMigrationLock,assertMigrations} from '../../src/data/migrations/runner.js';
import {components,componentMigrations} from '../../src/data/migrations/manifest.js';
import {migratedTable} from '../../scripts/migrated-table.mjs';
import {readCatalog,catalogDifferences} from '../../src/data/migrations/catalog.js';
import {temporaryPostgres} from '../helpers/postgres.mjs';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {localPilotDatabase} from '../helpers/local-pilot-database.mjs';
const frozen=JSON.parse(readFileSync(new URL('../../backend/migrations/0001-catalog.json',import.meta.url),'utf8'));
const read=path=>readFileSync(new URL('../../backend/'+path,import.meta.url),'utf8');
async function install(db,{email=true,billing='billing'}={}){
 return withMigrationLock(db,async checkOwnership=>{
  await checkOwnership();await db.migrate();
  if(email){await checkOwnership();await db.transaction(c=>migrateComponent(c,'email',db.schema));}
  await checkOwnership();await db.transaction(async c=>{await c.query(`CREATE SCHEMA IF NOT EXISTS "${billing}"`);await migrateComponent(c,'billing',billing)});
  await checkOwnership();await db.transaction(c=>migrateComponent(c,'product',db.schema));
  await checkOwnership();await db.transaction(c=>migrateComponent(c,'sessions',db.schema));
  await checkOwnership();await db.transaction(c=>migrateComponent(c,'control',db.schema));
 });
}
async function oldInstall(db,billing){
 await db.query(`CREATE SCHEMA "${db.schema}"`);
 for(const [component,path] of [['core','db/schema.sql'],['email','auth/email-schema.sql'],['billing','billing/002_billing.sql'],['product','product/schema.sql'],['sessions','migrations/0001-browser-sessions.sql']])await db.transaction(c=>c.query(component==='billing'?read(path).replace(/\bbilling(?=\.|;)/g,billing):read(path)));
 await db.transaction(async c=>{for(const sql of componentMigrations('control',db.schema)[0].statements)await c.query(sql)});
}
const migration=(version,sql)=>({component:'test_increment',version,checksum:createHash('sha256').update(sql).digest('hex'),statements:[sql]});
test('versioned migrations preserve legacy catalog, adoption and component transactions',async t=>{
 const temporary=process.env.XYUNO_CASE_TEST_LOOPBACK==='1'?await localCaseDatabase():process.env.XYUNO_PILOT_LOCAL_PG==='1'?await localPilotDatabase():temporaryPostgres();const databases=[];const db=name=>{const d=new Database(temporary.config,name);databases.push(d);return d};
 try{
  await t.test('empty database installs complete catalog; repeated runs preserve journal and trigger OIDs',async()=>{
   const d=db('fresh');await install(d,{billing:'bill_fresh'});await assertMigrations(d,{email:true,billing:'bill_fresh'});
   const client=await d.connect();try{
    const actual=await readCatalog(client,'fresh');const expected={tables:frozen.tables.filter(x=>x.schema==='inventory'),functions:frozen.functions.filter(x=>x.schema==='inventory'),sequences:frozen.sequences.filter(x=>x.schema==='inventory')};
    expected.tables=expected.tables.map(migratedTable);
    assert.deepEqual(catalogDifferences(expected,actual,'inventory','fresh'),[]);
   }finally{client.release()}
   const before=(await d.query('SELECT * FROM __xyuno_migrations ORDER BY component,version')).rows;
   const trigger=(await d.query("SELECT oid FROM pg_trigger WHERE tgname='billing_entries_immutable' AND tgrelid='bill_fresh.entries'::regclass")).rows;
   await install(d,{billing:'bill_fresh'});
   assert.deepEqual((await d.query('SELECT * FROM __xyuno_migrations ORDER BY component,version')).rows,before);
   assert.deepEqual((await d.query("SELECT oid FROM pg_trigger WHERE tgname='billing_entries_immutable' AND tgrelid='bill_fresh.entries'::regclass")).rows,trigger);
  });
  await t.test('billing version 1 upgrades without model sync and preserves prior reservations and replay',async()=>{
   const d=db('billing_upgrade');await d.query('CREATE SCHEMA billing_upgrade; CREATE SCHEMA bill_upgrade');
   const versions=componentMigrations('billing','bill_upgrade');
   await d.transaction(c=>applyMigrations(c,'bill_upgrade',versions.slice(0,1)));
   await d.query("INSERT INTO bill_upgrade.prices(model,mode) VALUES('explicit-free','free')");
   const reserve=async(id,model)=>(await d.query("SELECT bill_upgrade.reserve('t','u',$1,$1,$2,1) value",[id,model])).rows[0].value;
   const old=await reserve('before','explicit-free');assert.equal(old.ok,true);
   const price=(await d.query("SELECT to_jsonb(p) p FROM bill_upgrade.prices p")).rows;
   await d.transaction(c=>applyMigrations(c,'bill_upgrade',versions));
   await d.transaction(c=>applyMigrations(c,'bill_upgrade',versions));
   assert.deepEqual((await d.query("SELECT to_jsonb(p) p FROM bill_upgrade.prices p")).rows,price);
   // Legacy executions have no verified model version to backfill.
   assert.deepEqual((await reserve('before','explicit-free')).execution,{...old.execution,model_version:null});
   assert.equal((await reserve('before','explicit-free')).replay,true);
   assert.equal((await reserve('after','unmanaged')).execution.price.mode,'free');
   assert.equal((await d.query("SELECT to_regclass('billing_upgrade.client_model_snapshots') relation")).rows[0].relation,null);
   assert.equal((await d.query("SELECT count(*)::int n FROM bill_upgrade.__xyuno_migrations WHERE component='billing'")).rows[0].n,versions.length);
  });
  await t.test('existing complete legacy database is adopted without rerunning DDL or backfills',async()=>{
   const d=db('adopted');await oldInstall(d,'bill_adopted');
   await d.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('a','t','u'); INSERT INTO shared_works(id,account_id,kind,name,content,visibility,heat_seed,published_at) VALUES('w','a','character','keep','{}','public',42,NULL)");
   await d.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,registration_source) VALUES ('invited','t','invited','invitation'),('social','t','social','xiaohongshu')");
   const before=(await d.query("SELECT oid,conname FROM pg_constraint WHERE conrelid='adopted.product_event_receipts'::regclass ORDER BY conname")).rows;
   await install(d,{billing:'bill_adopted'});await assertMigrations(d,{email:true,billing:'bill_adopted'});
   assert.deepEqual((await d.query('SELECT id,COALESCE(m.is_beta,false) AS is_beta FROM accounts a LEFT JOIN account_management m ON m.account_id=a.id ORDER BY id')).rows,[{id:'a',is_beta:false},{id:'invited',is_beta:false},{id:'social',is_beta:false}]);
   assert.deepEqual((await d.query('SELECT heat_seed,published_at FROM shared_works')).rows,[{heat_seed:42,published_at:null}]);
   assert.deepEqual((await d.query("SELECT oid,conname FROM pg_constraint WHERE conrelid='adopted.product_event_receipts'::regclass ORDER BY conname")).rows,before);
   assert.equal((await d.query("SELECT count(*)::int n FROM __xyuno_migrations WHERE mode='adopted'")).rows[0].n,5);
  });
  await t.test('content projections upgrade an installed v6 in resumable batches',async()=>{
   const d=db('size_upgrade');await d.migrate();
   const versions=componentMigrations('product',d.schema);
   await d.transaction(c=>applyMigrations(c,d.schema,versions.slice(0,6)));
   const prior=(await d.query("SELECT checksum FROM __xyuno_migrations WHERE component='product' AND version=6")).rows[0].checksum;
   assert.equal(prior,'592e73c1c2bf5988f637d594c00590c3a6969e96643bdc7eb08f6e08bbffaff2');
   await d.query(`INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('a','t','u');
    INSERT INTO conversations(id,account_id,title,kind,work_snapshot) VALUES('c','a','T','story','{}');
    INSERT INTO conversation_memories(id,conversation_id,text,enabled) VALUES('m','c','记忆',false);
    INSERT INTO conversation_states(conversation_id,data,invalidated) VALUES('c','{}',true);
    INSERT INTO conversation_shares(id,account_id,conversation_id,title,messages,active) VALUES('s','a','c','T','[]',false)`);
   const dimensions=async()=>(await d.query("SELECT dimension FROM content_measurements WHERE category IN ('conversation_memories','conversation_states','conversation_shares') ORDER BY category")).rows.map(r=>r.dimension);
   assert.deepEqual(await dimensions(),['','','']);
   await d.transaction(c=>applyMigrations(c,d.schema,versions));
   const pending=async()=>(await d.query('SELECT category FROM content_measurement_backfills WHERE NOT ready ORDER BY category')).rows.map(r=>r.category);
   assert.deepEqual(await pending(),['conversation_memories','conversation_shares','conversation_states']);
   for(let i=0;i<6;i++) await d.query('SELECT * FROM backfill_content_measurements(1)');
   assert.deepEqual(await pending(),[]);
   assert.deepEqual(await dimensions(),['disabled','inactive','invalidated']);
   await d.query('UPDATE conversation_memories SET enabled=true; UPDATE conversation_states SET invalidated=false; UPDATE conversation_shares SET active=true');
   assert.deepEqual(await dimensions(),['enabled','active','valid']);
   assert.equal((await d.query("SELECT checksum FROM __xyuno_migrations WHERE component='product' AND version=6")).rows[0].checksum,prior);
  });
  await t.test('partial or structurally drifted old databases are rejected, never repaired',async()=>{
   const d=db('drifted');await oldInstall(d,'bill_drifted');await d.query('ALTER TABLE accounts ALTER COLUMN preferences DROP NOT NULL');
   await assert.rejects(()=>install(d,{billing:'bill_drifted'}),/Cannot adopt core baseline.*accounts columns differ/);
   assert.equal((await d.query("SELECT to_regclass('drifted.__xyuno_migrations') relation")).rows[0].relation,null);
   const p=db('partial');await p.query('CREATE SCHEMA partial; CREATE TABLE partial.accounts(id text PRIMARY KEY)');await assert.rejects(()=>p.migrate(),/Cannot adopt core baseline/);
  });
  await t.test('existing disabled legacy trigger is rejected despite matching trigger text',async()=>{
   const d=db('disabled_trigger');await oldInstall(d,'bill_disabled_trigger');await d.query('ALTER TABLE shared_works DISABLE TRIGGER shared_works_catalog_card');
   await assert.rejects(()=>install(d,{billing:'bill_disabled_trigger'}),/trigger shared_works_catalog_card is not normally enabled/);
   assert.equal((await d.query("SELECT to_regclass('disabled_trigger.__xyuno_migrations') relation")).rows[0].relation,null);
  });
  await t.test('optional email can be enabled later; two business schemas share a billing history',async()=>{
   const a=db('optional');await install(a,{email:false,billing:'bill_shared'});await assertMigrations(a,{billing:'bill_shared'});await assert.rejects(()=>assertMigrations(a,{email:true,billing:'bill_shared'}),/Missing migration email/);
   const before=(await a.query('SELECT * FROM bill_shared.__xyuno_migrations')).rows;
   await install(a,{email:true,billing:'bill_shared'});const b=db('other');await install(b,{email:false,billing:'bill_shared'});await assertMigrations(b,{billing:'bill_shared'});
   assert.deepEqual((await a.query('SELECT * FROM bill_shared.__xyuno_migrations')).rows,before);
  });
  await t.test('same-schema billing adoption preserves function and FK definitions',async()=>{
   const d=db('combined');await oldInstall(d,'combined');await install(d,{billing:'combined'});await assertMigrations(d,{email:true,billing:'combined'});
   assert.equal((await d.query('SELECT count(*)::int n FROM __xyuno_migrations')).rows[0].n,components.reduce((n,c)=>n+componentMigrations(c,d.schema).length,0));
  });
  await t.test('concurrent complete migrations do not exhaust the component pool; readiness only checks',async()=>{
   const d=db('parallel');await Promise.all(Array.from({length:6},()=>install(d,{billing:'bill_parallel'})));
   assert.equal((await d.query('SELECT count(*)::int n FROM __xyuno_migrations')).rows[0].n,components.filter(c=>c!=='billing').reduce((n,c)=>n+componentMigrations(c,d.schema).length,0));
   const empty=db('uninitialized');await assert.rejects(()=>assertMigrations(empty,{billing:'bill_parallel'}),/no migration history/);
   assert.equal((await empty.query("SELECT to_regclass('uninitialized.accounts') relation")).rows[0].relation,null);
   await d.query("UPDATE __xyuno_migrations SET checksum='changed' WHERE component='core'");await assert.rejects(()=>assertMigrations(d,{billing:'bill_parallel'}),/checksum mismatch/);
  });
  await t.test('genuine additive increments are atomic, checksum guarded and execute once under concurrency',async()=>{
   const d=db('increment');await d.migrate();const one=migration(1,'CREATE TABLE increment_probe(id text PRIMARY KEY); INSERT INTO increment_probe VALUES(\'one\')');
   const results=await Promise.all(Array.from({length:8},()=>d.transaction(c=>applyMigrations(c,d.schema,[one]))));
   assert.equal(results.filter(r=>r[0].mode==='installed').length,1);assert.equal((await d.query('SELECT count(*)::int n FROM increment_probe')).rows[0].n,1);
   const broken=migration(2,'ALTER TABLE increment_probe ADD COLUMN value integer; SELECT 1/0');
   await assert.rejects(()=>d.transaction(c=>applyMigrations(c,d.schema,[one,broken])),/division by zero/);
   assert.equal((await d.query("SELECT count(*)::int n FROM information_schema.columns WHERE table_schema='increment' AND table_name='increment_probe' AND column_name='value'")).rows[0].n,0);
   assert.equal((await d.query("SELECT count(*)::int n FROM __xyuno_migrations WHERE component='test_increment'")).rows[0].n,1);
   const two=migration(2,'ALTER TABLE increment_probe ADD COLUMN value integer');await d.transaction(c=>applyMigrations(c,d.schema,[one,two]));
   await assert.rejects(()=>d.transaction(c=>applyMigrations(c,d.schema,[{...one,checksum:'tampered'},two])),/checksum mismatch/);
   await assert.rejects(()=>d.transaction(c=>applyMigrations(c,d.schema,[one])),/Unknown migration version/);
  });
  await t.test('lost coordinator stops before the next component and closes its dedicated connection',async()=>{
   const d=db('lost_owner');await assert.rejects(()=>withMigrationLock(d,async checkOwnership=>{
    await checkOwnership();await d.migrate();
    await d.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name=$1",['xyuno-migration:lost_owner']);
    await checkOwnership();
    await d.query('CREATE TABLE should_not_run(id text)');
   }),/Migration coordination connection lost/);
   assert.equal((await d.query("SELECT to_regclass('lost_owner.should_not_run') relation")).rows[0].relation,null);
   assert.equal((await d.query("SELECT count(*)::int n FROM __xyuno_migrations WHERE component='core'")).rows[0].n,componentMigrations('core',d.schema).length);
   assert.equal((await d.query("SELECT count(*)::int n FROM pg_stat_activity WHERE application_name=$1",['xyuno-migration:lost_owner'])).rows[0].n,0);
  });
  await t.test('later component failure does not roll back an earlier committed component',async()=>{
   const d=db('boundaries');await withMigrationLock(d,async()=>{await d.migrate();await assert.rejects(()=>d.transaction(c=>applyMigrations(c,d.schema,[{...migration(1,'CREATE TABLE temporary_failure(id text); SELECT 1/0'),component:'test_failure'}])),/division by zero/)});
   assert.equal((await d.query("SELECT count(*)::int n FROM __xyuno_migrations WHERE component='core'")).rows[0].n,componentMigrations('core',d.schema).length);
   assert.equal((await d.query("SELECT to_regclass('boundaries.temporary_failure') relation")).rows[0].relation,null);
  });
 }finally{await Promise.all(databases.map(d=>d.close()));await temporary.close()}
});

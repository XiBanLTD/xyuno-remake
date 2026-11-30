import test from 'node:test';
import assert from 'node:assert/strict';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {PgTaxonomyRepository} from '../../src/data/taxonomy/repository.js';
import {migrateBusinessCases} from '../../src/runtime/business-case-migration.js';
import {initializeV0Archive} from '../../src/data/cases/v0-source.js';
test('explicit Business/v0 provision supplies readonly checksum journal and runtime grants without DDL',async()=>{
 for(const mode of ['business','v0']){
  const isolated=await localCaseDatabase(),owner=new Database(isolated.config,'public');let runtime:Database|undefined;
  try{
   const identity={targetId:'isolated-v0',origin:'http://127.0.0.1:1',management:'http://127.0.0.1:2'};
   if(mode==='business')await migrateBusinessCases(isolated.config as never);else await initializeV0Archive(owner,identity);
   await owner.query('CREATE ROLE taxonomy_test_runtime LOGIN; REVOKE CREATE ON SCHEMA public FROM PUBLIC; GRANT USAGE ON SCHEMA business_taxonomy TO taxonomy_test_runtime; GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA business_taxonomy TO taxonomy_test_runtime; REVOKE INSERT,UPDATE,DELETE ON business_taxonomy.migrations FROM taxonomy_test_runtime; GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA business_taxonomy TO taxonomy_test_runtime');
   runtime=new Database({...isolated.config,user:'taxonomy_test_runtime'},'public');const repository=new PgTaxonomyRepository(runtime);
   await repository.assertReady();
   assert.equal((await repository.transaction(false,store=>store.list())).length,29);
   await assert.rejects(runtime.query('CREATE TABLE forbidden(id text)'),/permission denied/);
   await assert.rejects(runtime.query('UPDATE business_taxonomy.migrations SET checksum=checksum'),/permission denied/);
   await owner.query('REVOKE UPDATE ON business_taxonomy.product_taxonomy FROM taxonomy_test_runtime');
   await assert.rejects(repository.assertReady(),/permissions are incomplete/);
   await owner.query('GRANT UPDATE ON business_taxonomy.product_taxonomy TO taxonomy_test_runtime');
   await owner.query('REVOKE INSERT ON business_taxonomy.product_taxonomy_audit FROM taxonomy_test_runtime');
   await assert.rejects(repository.assertReady(),/permissions are incomplete/);
   await owner.query("UPDATE business_taxonomy.migrations SET checksum='invalid'");
   await assert.rejects(repository.assertReady(),/missing or incompatible/);
   if(mode==='v0'){
    await owner.query('DROP SCHEMA business_taxonomy CASCADE');
    await assert.rejects(initializeV0Archive(owner,{...identity,targetId:'other-target'}),/identity mismatch/);
    assert.equal((await owner.query("SELECT to_regnamespace('business_taxonomy') AS schema")).rows[0].schema,null);
   }
  }finally{await runtime?.close();await owner.query('DROP OWNED BY taxonomy_test_runtime').catch(()=>{});await owner.query('DROP ROLE IF EXISTS taxonomy_test_runtime');await owner.close();await isolated.close();}
 }
});

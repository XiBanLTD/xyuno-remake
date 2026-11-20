/** Prepare or clean up an explicitly marked disposable full-data seed. No TCP destinations. */
import {execFileSync} from 'node:child_process';
import {writeFileSync,readFileSync,existsSync,rmSync,mkdirSync,realpathSync} from 'node:fs';
import {resolve,join} from 'node:path';
import pg from 'pg';
import assert from 'node:assert/strict';
import {temporaryPostgres} from '../tests/helpers/postgres.mjs';
import {upgradeLocalCopy,localCopyMarker,localCopyPurpose,validateLocalCopyDirectory} from './local-copy-upgrade.ts';
import {Database} from '../src/data/database.ts';
import {migrateComponent,withMigrationLock,assertMigrations} from '../src/data/migrations/runner.ts';
const directory=resolve(process.argv[3]||'');assert(directory.endsWith('/.runtime/local-db-upgrade-20261117'));
const descriptor=join(directory,'endpoint-seed.json'),bin=process.env.XINYUZHOU_TEST_PG_BIN!;
assert(bin,'Explicit PostgreSQL binary directory required');
if(process.argv[2]==='cleanup'){
 const seed=JSON.parse(readFileSync(descriptor,'utf8'));assert.equal(seed.purpose,'xyuno-endpoint-data-seed-20261117');
 const root=validateLocalCopyDirectory(seed.socketDirectory);assert.equal(realpathSync(seed.dataDirectory),realpathSync(join(root,'data')));
 execFileSync(join(bin,'pg_ctl'),['-D',seed.dataDirectory,'-w','-m','fast','stop'],{stdio:['ignore','ignore','pipe']});
 rmSync(root,{recursive:true});rmSync(descriptor);console.log('private seed stopped and removed');
}else if(process.argv[2]==='prepare'){
 assert(!existsSync(descriptor),'Existing seed descriptor must be checked/cleaned, not overwritten');
 const archive=join(directory,'source.dump');assert(existsSync(archive));const temp=temporaryPostgres();let db:Database|undefined;
 try{
  console.log('restoring full local-data seed');
  execFileSync(join(bin,'pg_restore'),['-h',temp.config.host,'-p','5432','-U','postgres','-d','postgres','--no-owner','--no-acl','--exit-on-error',archive],{stdio:['ignore','ignore','pipe'],maxBuffer:1048576});
  writeFileSync(join(temp.config.host,localCopyMarker),JSON.stringify({purpose:localCopyPurpose,dataDirectory:join(temp.config.host,'data')}),{mode:0o600});
  await upgradeLocalCopy(temp.config.host);db=new Database(temp.config,'webapp2');
  await withMigrationLock(db,async guard=>{for(const component of ['core','email','billing','product','sessions','control'] as const){await guard();await db!.transaction(c=>migrateComponent(c,component,component==='billing'?'billing':'webapp2'));}});
  await assertMigrations(db,{email:true,billing:'billing'});await db.close();db=undefined;
  const admin=new pg.Client({...temp.config,database:'template1'});await admin.connect();
  try{await admin.query('ALTER DATABASE postgres WITH ALLOW_CONNECTIONS false');}finally{await admin.end()}
  writeFileSync(descriptor,JSON.stringify({purpose:'xyuno-endpoint-data-seed-20261117',socketDirectory:temp.config.host,dataDirectory:join(temp.config.host,'data'),database:'postgres',source:'xyuno_server_20261117'},null,2)+'\n',{mode:0o600});
  console.log('isolated seed ready; application connections to seed disabled');
 }catch(error){if(db)await db.close();temp.close();throw error}
}else throw Error('Usage: bun scripts/full-data-seed.ts prepare|cleanup <ignored local-copy directory>');

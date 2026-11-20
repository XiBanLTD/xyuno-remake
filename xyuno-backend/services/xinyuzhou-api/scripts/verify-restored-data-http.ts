/** Full local data acceptance on a new disposable Unix-socket cluster only. */
import {execFileSync} from 'node:child_process';
import {writeFileSync,mkdirSync,statSync} from 'node:fs';
import {resolve,join} from 'node:path';
import assert from 'node:assert/strict';
import {temporaryPostgres} from '../tests/helpers/postgres.mjs';
import {upgradeLocalCopy,localCopyMarker,localCopyPurpose} from './local-copy-upgrade.ts';
import {Database} from '../src/data/database.ts';
import {migrateComponent,withMigrationLock,assertMigrations} from '../src/data/migrations/runner.ts';
const directory=resolve(process.argv[2]||'');assert(directory.includes('/.runtime/local-db-upgrade-20261117'));
const archive=join(directory,'source.dump');assert(statSync(archive).isFile());
const out=resolve('../../docs/records/local-copy-upgrade-20261117');mkdirSync(out,{recursive:true});
// Verify the test module before spending time restoring the full archive.
const {checkRestoredDataHttp}=await import('./check-restored-data-http.ts');
const temporary=temporaryPostgres();let db:Database|undefined;
try{
 console.log('full-data restore:start');
 execFileSync(join(process.env.XINYUZHOU_TEST_PG_BIN!,'pg_restore'),['-h',temporary.config.host,'-p','5432','-U','postgres','-d','postgres','--no-owner','--no-acl','--exit-on-error',archive],{stdio:['ignore','ignore','pipe'],maxBuffer:1048576});
 writeFileSync(join(temporary.config.host,localCopyMarker),JSON.stringify({purpose:localCopyPurpose,dataDirectory:join(temporary.config.host,'data')}),{mode:0o600});
 await upgradeLocalCopy(temporary.config.host);
 db=new Database(temporary.config,'webapp2');
 await withMigrationLock(db,async guard=>{for(const component of ['core','email','billing','product','sessions','control'] as const){await guard();await db!.transaction(c=>migrateComponent(c,component,component==='billing'?'billing':'webapp2'));}});
 await assertMigrations(db,{email:true,billing:'billing'});
 console.log('full-data restored and upgraded; HTTP checks:start');
 const report=await checkRestoredDataHttp(temporary.config);
 writeFileSync(join(out,'real-data-http.json'),JSON.stringify(report,null,2)+'\n');
 assert.equal(report.modelCalls,0,'No inference execution');
 assert.equal(report.storageCalls,0,'No real storage IO');
 assert.equal(report.blockedExternalRequests,0,'No attempted external HTTP');
 assert.equal(report.failed,0,'All restored-data HTTP cases must pass');
 assert.equal(report.orm.failed,0,'All restored-data ORM samples must match pg');
 console.log('real-data HTTP acceptance complete');
}finally{if(db)await db.close();temporary.close()}

/** Explicit local-copy acceptance only. Never accepts a database address. */
import pg from 'pg';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,realpathSync,mkdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve,join} from 'node:path';
import {temporaryPostgres} from '../tests/helpers/postgres.mjs';
import {readCatalog,catalogDifferences} from '../src/data/migrations/catalog.ts';
import {Database} from '../src/data/database.ts';
import {migrateComponent,withMigrationLock,assertMigrations} from '../src/data/migrations/runner.ts';
import {upgradeLocalCopy} from './local-copy-upgrade.ts';
const directory=resolve(process.argv[2]||'');
assert(directory.includes('/.runtime/local-db-upgrade-20261117'),'Use the explicit ignored local-copy work directory');
const archive=join(directory,'source.dump');assert.equal((await import('node:fs')).statSync(archive).isFile(),true);
const out=resolve('../../docs/records/local-copy-upgrade-20261117');mkdirSync(out,{recursive:true});
const baseline=JSON.parse(readFileSync('backend/migrations/0001-catalog.json','utf8'));
const temporary=temporaryPostgres();const client=new pg.Client(temporary.config);let db:Database|undefined;
const bin=process.env.XINYUZHOU_TEST_PG_BIN!;
const q=(s:string)=>'"'+s.replaceAll('"','""')+'"';
const save=(name:string,value:unknown)=>writeFileSync(join(out,name),JSON.stringify(value,null,2)+'\n');
async function snapshot(tables:any[]){
 await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 try {
 const result:any={tables:[],sequences:[],objects:[]};
 for(const table of tables){
  const projection=table.columns.map((c:any)=>q(c.name)).join(',');const hash=createHash('sha256');let count=0;
  await client.query(`DECLARE data_hash NO SCROLL CURSOR FOR SELECT md5(row_to_json(r)::text) AS hash FROM (SELECT ${projection} FROM ${q(table.schema)}.${q(table.name)}) r ORDER BY 1`);
  while(true){const rows=(await client.query('FETCH 2000 FROM data_hash')).rows;if(!rows.length)break;for(const row of rows){hash.update(row.hash+'\n');count++;}}
  await client.query('CLOSE data_hash');result.tables.push({schema:table.schema,table:table.name,rows:count,sha256OfSortedRowHashes:hash.digest('hex')});
 }
 const sequences=(await client.query("SELECT schemaname,sequencename FROM pg_sequences WHERE schemaname IN ('webapp2','billing') ORDER BY 1,2")).rows;
 for(const s of sequences)result.sequences.push({...s,...(await client.query(`SELECT last_value::text,is_called FROM ${q(s.schemaname)}.${q(s.sequencename)}`)).rows[0]});
 result.objects=(await client.query("SELECT n.nspname AS schema,c.relname AS name,c.oid::text,c.relfilenode::text FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('webapp2','billing') AND c.relkind IN ('r','i','S') ORDER BY 1,2")).rows;
 result.triggers=(await client.query("SELECT n.nspname AS schema,c.relname AS table,t.tgname AS name,t.oid::text FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('webapp2','billing') AND NOT t.tgisinternal ORDER BY 1,2,3")).rows;
 return result;
 }finally{await client.query('ROLLBACK')}
}
try{
 console.log('restore:start');
 execFileSync(join(bin,'pg_restore'),['-h',temporary.config.host,'-p','5432','-U','postgres','-d','postgres','--no-owner','--no-acl','--exit-on-error',archive],{stdio:['ignore','ignore','pipe'],maxBuffer:1048576});
 await client.connect();await client.query('SET search_path=webapp2,public');
 console.log('restore:complete; original-data-hashes:start');
 const original=[...(await readCatalog(client,'webapp2')).tables,...(await readCatalog(client,'billing')).tables];
 const before=await snapshot(original);save('before-data-summary.json',before);console.log('original-data-hashes:complete');
 // Marker and invocation are set to the bridge's explicit disposable-cluster contract.
 writeFileSync(join(temporary.config.host,'.xyuno-local-copy-20261117.json'),JSON.stringify({purpose:'xyuno-local-copy-20261117',dataDirectory:join(temporary.config.host,'data')}),{mode:0o600});
 save('bridge-result.json',await upgradeLocalCopy(temporary.config.host));
 const repeated=await upgradeLocalCopy(temporary.config.host);save('bridge-repeat.json',repeated);
 console.log('bridge:complete');
 db=new Database(temporary.config,'webapp2');
 await withMigrationLock(db,async guard=>{for(const component of ['core','email','billing','product','sessions','control'] as const){await guard();await db!.transaction(c=>migrateComponent(c,component,component==='billing'?'billing':'webapp2'));}});
 await assertMigrations(db,{email:true,billing:'billing'});
 const after=await snapshot(original);save('after-data-summary.json',after);
 assert.deepEqual(after.tables,before.tables,'Original column values and row counts must stay unchanged');assert.deepEqual(after.sequences,before.sequences,'Sequence positions unchanged');
 for(const obj of before.objects)assert.deepEqual(after.objects.find((x:any)=>x.schema===obj.schema&&x.name===obj.name),obj,'Existing relation identity/storage unchanged');
 for(const obj of before.triggers)assert.deepEqual(after.triggers.find((x:any)=>x.schema===obj.schema&&x.table===obj.table&&x.name===obj.name),obj,'Existing trigger OID unchanged');
 const diffs:any={};for(const [source,target] of [['inventory','webapp2'],['billing','billing']]){await client.query('SET search_path=webapp2,public');const expected=Object.fromEntries(['tables','functions','sequences'].map(k=>[k,baseline[k].filter((x:any)=>x.schema===source)]));diffs[target]=catalogDifferences(expected as any,await readCatalog(client,target),source,target);assert.deepEqual(diffs[target],[])}
 save('verification.json',{databaseTarget:'fresh private Unix-socket PostgreSQL only',source:'local xyuno_server_20261117 archive; no source writes',catalogDifferences:diffs,originalTables:before.tables.length,originalRows:before.tables.reduce((n:number,t:any)=>n+t.rows,0),originalColumnDataUnchanged:true,originalRelationStorageUnchanged:true,originalTriggerOidsUnchanged:true,sequencePositionsUnchanged:true,journal:(await client.query('SELECT component,version,mode FROM webapp2.__xyuno_migrations UNION ALL SELECT component,version,mode FROM billing.__xyuno_migrations ORDER BY component')).rows});
 execFileSync(join(bin,'pg_dump'),['-h',temporary.config.host,'-p','5432','-U','postgres','-d','postgres','-Fc','--schema-only','--no-owner','--no-acl','--schema=webapp2','--schema=billing','-f',join(directory,'upgraded-schema.dump')],{stdio:['ignore','ignore','pipe']});
 console.log('verification:passed; schema-only archive ready');
}finally{if(db)await db.close();await client.end().catch(()=>{});temporary.close()}

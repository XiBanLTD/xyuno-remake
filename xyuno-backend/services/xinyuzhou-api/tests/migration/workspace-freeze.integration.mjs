import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Database} from '../../src/data/database.js';
import {legacyWorkspaceSource} from '../../src/runtime/legacy-workspace.js';
import {importWorkspace} from '../../src/runtime/workspace.js';
import {exportWorkspace} from '../../src/business/workspace/export.js';
import {PgWorkspaceRepository} from '../../src/data/repositories/workspace.js';
import {temporaryPostgres} from '../helpers/postgres.mjs';

test('SQLite freeze commits independently of PostgreSQL import and survives a later rollback',async t=>{
 const directory=mkdtempSync(join(tmpdir(),'workspace-freeze-')),file=join(directory,'legacy.sqlite'),sqlite=new DatabaseSync(file),postgres=temporaryPostgres(),db=new Database(postgres.config,'workspace_freeze');let source;
 t.after(async()=>{source?.close();sqlite.close();await db.close();postgres.close();rmSync(directory,{recursive:true,force:true});});
 sqlite.exec('CREATE TABLE workspaces(owner_hash TEXT PRIMARY KEY,state TEXT,revision INTEGER)');
 const token='e'.repeat(64),malformed='f'.repeat(64),absent='0'.repeat(64),state={version:2,roles:[{id:'frozen-role',name:'冻结角色',identity:'不可丢失'}]};
 sqlite.prepare('INSERT INTO workspaces VALUES(?,?,?)').run(token,JSON.stringify(state),8);sqlite.prepare('INSERT INTO workspaces VALUES(?,?,?)').run(malformed,'{broken',9);
 source=legacyWorkspaceSource({legacyDatabase:file});await db.migrate();await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('a','tenant','a')");
 await assert.rejects(db.transaction(async client=>{const snapshot=source.read(token);assert.deepEqual(snapshot,{state,revision:8});await importWorkspace(client,{id:'a',tokenHash:token},snapshot);throw Error('PG completion failed');}),/PG completion failed/);
 assert(sqlite.prepare('SELECT 1 FROM migrated_workspaces WHERE owner_hash=?').get(token));
 assert.equal(sqlite.prepare('SELECT state FROM workspaces WHERE owner_hash=?').get(token).state,JSON.stringify(state));
 for(const table of ['personal_works','migration_snapshots','migration_imports'])assert.equal((await db.query(`SELECT count(*)::int n FROM ${table}`)).rows[0].n,0);
 const report=await db.transaction(client=>importWorkspace(client,{id:'a',tokenHash:token},source.read(token)));assert.equal(report.counts.works,1);assert.equal(report.source_revision,8);
 assert.deepEqual(await db.transaction(client=>importWorkspace(client,{id:'a',tokenHash:token},source.read(token))),report);
 assert.throws(()=>source.read(malformed),SyntaxError);assert.equal(sqlite.prepare('SELECT 1 FROM migrated_workspaces WHERE owner_hash=?').get(malformed),undefined);
 assert.equal(source.read(absent),null);assert(sqlite.prepare('SELECT 1 FROM migrated_workspaces WHERE owner_hash=?').get(absent));
 assert.throws(()=>source.read('invalid'),/Invalid workspace owner digest/);
});

test('workspace export keeps one repeatable-read snapshot across concurrent edits and rollback',async t=>{
 const postgres=temporaryPostgres(),db=new Database(postgres.config,'workspace_snapshot');t.after(async()=>{await db.close();postgres.close();});await db.migrate();await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('a','tenant','a')");
 const report=await db.transaction(client=>importWorkspace(client,{id:'a',tokenHash:'a'.repeat(64)},{state:{version:2,roles:[{id:'r',name:'原角色'}],sessions:[{id:'s',contentId:'r',title:'原会话',messages:[{id:'m',role:'user',text:'原消息'}]}]}}));
 const conv=report.mapping.sessions.s,work=report.mapping.roles.r;
 const exported=await exportWorkspace({transaction:run=>db.transaction(async client=>{const repository=new PgWorkspaceRepository(client),readWorks=repository.exportWorks.bind(repository);repository.exportWorks=async values=>{await db.transaction(async writer=>{await writer.query("UPDATE personal_works SET name='新角色' WHERE id=$1",[work]);await writer.query("UPDATE conversations SET title='新会话' WHERE id=$1",[conv]);await writer.query('UPDATE messages SET active=false WHERE conversation_id=$1',[conv]);});return readWorks(values);};return run(repository);})},'a');
 assert.equal(exported.works[0].name,'原角色');assert.equal(exported.conversations[0].title,'原会话');assert.equal(exported.conversations[0].recent_messages[0].content,'原消息');
 assert.equal((await db.query('SELECT name FROM personal_works WHERE id=$1',[work])).rows[0].name,'新角色');assert.equal((await db.query('SELECT count(*)::int n FROM messages WHERE conversation_id=$1 AND active',[conv])).rows[0].n,0);
});

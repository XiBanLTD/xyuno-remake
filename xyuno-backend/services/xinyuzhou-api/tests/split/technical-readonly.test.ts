import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {migrateComponent} from '../../src/data/migrations/runner.js';
import {createReadonlyTechnicalServer} from '../../src/runtime/technical-readonly.js';

test('technical read composition enforces management authorization, readonly HTTP and PostgreSQL without recovery',async t=>{
 const pg=await localCaseDatabase(),db=new Database(pg.config,'webapp2');
 t.after(async()=>{await db.close();await pg.close();});
 await db.migrate();await db.query('CREATE SCHEMA billing');await db.transaction(c=>migrateComponent(c,'billing','billing'));
 const dir=mkdtempSync(join(tmpdir(),'technical-readonly-')),file=join(dir,'token');
 writeFileSync(file,'a'.repeat(64),{mode:0o600});t.after(()=>rmSync(dir,{recursive:true}));
 const auth=http.createServer((req,res)=>{if(req.headers.authorization==='Bearer validroot'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({principal:{id:'root',role:'superadmin'}}));}else if(req.headers.authorization==='Bearer validadmin'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({principal:{id:'dealer',role:'admin'}}));}else{res.writeHead(401);res.end('{}');}});
 await new Promise<void>(r=>auth.listen(0,'127.0.0.1',r));t.after(()=>new Promise<void>(r=>auth.close(()=>r())));
 const runtime=createReadonlyTechnicalServer({postgres:pg.config,schema:'webapp2',credentialFile:file,management:'http://127.0.0.1:'+(auth.address() as any).port});
 await runtime.ready;await new Promise<void>(r=>runtime.server.listen(0,'127.0.0.1',r));t.after(()=>runtime.close());
 const origin='http://127.0.0.1:'+(runtime.server.address() as any).port;
 for(const path of ['providers','models','procurement','supplier-costs?day=2026-12-03']){
  const response=await fetch(origin+'/admin/v1/'+path,{headers:{Authorization:'Bearer validroot'}});assert.equal(response.status,200,path);const data=await response.json();assert.equal(data.source_scope.readonly,true);assert.equal(data.source_scope.recovery_enabled,false);
 }
 for(const token of ['', 'invalidtoken','validadmin']){const response=await fetch(origin+'/admin/v1/providers',{headers:token?{Authorization:'Bearer '+token}:{}});assert.equal(response.status,token==='validadmin'?403:401);}
 for(const method of ['POST','PATCH','DELETE']){const response=await fetch(origin+'/admin/v1/providers',{method,headers:{Authorization:'Bearer validroot','Content-Type':'application/json'},body:'{}'});assert.equal(response.status,405);}
 await assert.rejects(runtime.database.query('CREATE TABLE forbidden_write(id int)'),(error:any)=>error.code==='25006');
 assert.equal((await db.query("SELECT to_regclass('webapp2.forbidden_write') AS t")).rows[0].t,null);
});

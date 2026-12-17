import {test,expect} from 'bun:test';
import pg from 'pg';
import {randomUUID} from 'node:crypto';
import {applyMigrations,migrateComponent} from '../../src/data/migrations/runner.js';
import {componentMigrations} from '../../src/data/migrations/manifest.js';
test('formal billing v3 upgrade preserves history and old tickets without backfill',async()=>{
 const admin=new pg.Client({host:'127.0.0.1',port:5432,database:'postgres'});await admin.connect();
 const name='version_upgrade_'+randomUUID().replaceAll('-','');let db:pg.Client|undefined,created=false;
 try{
 await admin.query('CREATE DATABASE '+name+' TEMPLATE template0');created=true;
 db=new pg.Client({host:'127.0.0.1',port:5432,database:name});await db.connect();const c=db;
 await c.query('CREATE SCHEMA billing');await c.query('BEGIN');await applyMigrations(c,'billing',componentMigrations('billing','billing').slice(0,3));await c.query('COMMIT');
 await c.query("SELECT billing.adjust('t','u','credit',1000,'test')");
 await c.query("INSERT INTO billing.prices(model,mode,unit_price,max_charge) VALUES('m','per_success',37,50),('local','per_success',11,20)");
 const reserve=async(id:string,m='m')=>(await c.query("SELECT billing.reserve('t','u',$1,$1,$2,1) v",[id,m])).rows[0].v;
 const finish=async(id:string)=>(await c.query("SELECT billing.finish('t','u',$1,'success',NULL,NULL,NULL,'test') v",[id])).rows[0].v;
 expect((await reserve('history')).ok).toBe(true);expect((await finish('history')).ok).toBe(true);
 await c.query("INSERT INTO billing.model_price_bindings SELECT 't','n','m','price:m:'||revision,now()+interval '1 hour' FROM billing.prices WHERE model='m'");
 await c.query("INSERT INTO billing.model_request_price_bindings(tenant_id,user_id,request_id,node_id,model,pricing_ref) SELECT 't','u',id,'n','m',pricing_ref FROM billing.model_price_bindings CROSS JOIN (VALUES('reserved'),('ticket')) v(id)");
 expect((await reserve('reserved')).ok).toBe(true);
 const before=(await c.query('SELECT request_id,to_jsonb(e) data FROM billing.executions e ORDER BY request_id')).rows;
 await c.query('BEGIN');expect((await migrateComponent(c,'billing','billing')).find(m=>m.version===4)?.mode).toBe('installed');await c.query('COMMIT');
 expect((await c.query("SELECT request_id,to_jsonb(e)-'model_version' data FROM billing.executions e ORDER BY request_id")).rows).toEqual(before);
 expect((await c.query('SELECT model_version FROM billing.executions UNION ALL SELECT model_version FROM billing.model_request_price_bindings')).rows.every(r=>r.model_version===null)).toBe(true);
 await c.query('BEGIN');expect((await migrateComponent(c,'billing','billing')).every(m=>m.mode==='already-applied')).toBe(true);await c.query('COMMIT');
 expect((await reserve('history')).replay).toBe(true);
 expect((await finish('reserved')).ok).toBe(true);expect((await finish('reserved')).ok).toBe(true);
 for(const [id,m] of [['ticket','m'],['local','local']]){const result=await reserve(id!,m);expect(result.ok).toBe(true);expect(result.execution.model_version).toBe(null);expect((await finish(id!)).ok).toBe(true);}
 expect((await c.query('SELECT balance,held FROM billing.wallets')).rows).toEqual([{balance:'878',held:'0'}]);
 }finally{if(db)await db.end();try{if(created)await admin.query('DROP DATABASE '+name)}finally{await admin.end()}}
});

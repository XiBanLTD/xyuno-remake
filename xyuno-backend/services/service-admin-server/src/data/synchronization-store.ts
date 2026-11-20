import {parsePythonJson} from '../business/synchronization/values.js';
import {sql} from 'drizzle-orm';
import {drizzle,type NodePgDatabase} from 'drizzle-orm/node-postgres';
import type {Pool} from 'pg';
import type {SyncStoreRepository,DraftRows,ObjectValue} from '../ports/synchronization.js';
import type {Principal} from '../ports/bootstrap.js';
export class PgSynchronizationStore implements SyncStoreRepository {
 private orm;constructor(private pool:Pool,private ns:string){this.orm=drizzle({client:pool});}
 async transaction<T>(action:(rows:DraftRows)=>Promise<T>){const c=await this.pool.connect();try{await c.query('BEGIN');const d=drizzle({client:c});await d.execute(sql`SELECT pg_advisory_xact_lock(761489302)`);const rows:DraftRows={
 voice:async code=>(await d.execute(sql`SELECT state FROM platform.voice_registrations WHERE voice_code=${code}`)).rows[0],
 draft:async(sn,code)=>{const r=(await d.execute(sql`SELECT revision,state FROM platform.app_drafts WHERE namespace=${this.ns} AND sn=${sn} AND code=${code}`)).rows[0];return r??null;},
 writeDraft:async(sn,code,fields,actor,revision)=>{await d.execute(sql`INSERT INTO platform.app_drafts(namespace,sn,code,revision,fields,actor_id,state,message) VALUES(${this.ns},${sn},${code},${revision},${fields},${actor},'pending','已保存到本地，尚未同步上游。') ON CONFLICT(namespace,sn,code) DO UPDATE SET revision=excluded.revision,fields=excluded.fields,actor_id=excluded.actor_id,state='pending',message=excluded.message`);},
 audit:async(actor,code,sn)=>{await d.execute(sql`INSERT INTO platform.access_audit(actor_id,action,target) VALUES(${actor},'save_app_draft',${code+' · '+sn})`);}
 };const result=await action(rows);await c.query('COMMIT');return result;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}
 async draft(sn:string,code:string):Promise<ObjectValue|null>{const r=(await this.orm.execute(sql`SELECT revision,fields,state,message FROM platform.app_drafts WHERE namespace=${this.ns} AND sn=${sn} AND code=${code}`)).rows[0];return r?{...r,revision:BigInt(String(r.revision))>BigInt(Number.MAX_SAFE_INTEGER)?BigInt(String(r.revision)):Number(r.revision),fields:parsePythonJson(String(r.fields))}:null;}
 async claimChanged(sn:string,code:string,revision:number|bigint){const r=await this.orm.execute(sql`UPDATE platform.app_drafts SET state='syncing',message='正在同步上游' WHERE namespace=${this.ns} AND sn=${sn} AND code=${code} AND revision=${revision} AND state IN ('pending','failed')`);return !!r.rowCount;}
 async finishDraft(sn:string,code:string,revision:number|bigint,state:string,message:string){await this.orm.execute(sql`UPDATE platform.app_drafts SET state=${state},message=${message} WHERE namespace=${this.ns} AND sn=${sn} AND code=${code} AND revision=${revision}`);}
 async deleteDraft(sn:string,code:string){await this.orm.execute(sql`DELETE FROM platform.app_drafts WHERE namespace=${this.ns} AND sn=${sn} AND code=${code}`);}
 async createJob(id:string,actor:string,target:string){await this.orm.execute(sql`INSERT INTO platform.sync_jobs(id,actor_id,target,state) VALUES(${id},${actor},${target},'running')`);}
 async job(actor:Principal,id?:string){const r=(await this.orm.execute(sql`SELECT * FROM platform.sync_jobs WHERE ${id?sql`id=${id}`:sql`1=1`} AND ${actor.role==='superadmin'?sql`1=1`:sql`actor_id=${actor.id}`} ORDER BY id DESC LIMIT 1`)).rows[0];return r??null;}
 async uncertain(target:string){return !!(await this.orm.execute(sql`SELECT 1 FROM platform.sync_jobs WHERE target=${target} AND state='uncertain'`)).rows[0];}
 async progress(id:string,message:string){await this.orm.execute(sql`UPDATE platform.sync_jobs SET message=${message} WHERE id=${id}`);}
 async finishJob(id:string,state:string,message:string){await this.orm.execute(sql`UPDATE platform.sync_jobs SET state=${state},message=${message},finished_at=to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') WHERE id=${id}`);}
 async recover(){await this.orm.execute(sql`UPDATE platform.sync_jobs SET state=CASE WHEN target::jsonb->>'action' IN ('push','provision') THEN 'uncertain' ELSE 'failed' END,message='服务重启，同步已中断，请核实状态。' WHERE state='running'`);await this.orm.execute(sql`UPDATE platform.app_drafts SET state='uncertain',message='服务重启，写入结果待核实，禁止自动重试。' WHERE state='syncing'`);}
}

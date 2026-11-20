import {sql} from 'drizzle-orm';
import {drizzle,type NodePgDatabase} from 'drizzle-orm/node-postgres';
import type {Pool} from 'pg';
import type {PreviewRepository,PreviewRows,PreviewRouteRepository} from '../ports/voice-preview.js';
import type {ObjectValue} from '../ports/synchronization.js';
import type {JournalDatabase} from './synchronization-journal.js';
import {ManagementFailure} from '../business/errors.js';
class Rows implements PreviewRows {
 constructor(protected readonly db:NodePgDatabase,protected readonly schema:string){}
 async recoverRunning(){await this.db.execute(sql`UPDATE platform.voice_previews SET state='failed',message='服务重启，试听已结束，请重新试听。' WHERE state='running'`);}
 async runningAtRestart(){return(await this.db.execute(sql`SELECT id,creator_id,device_id FROM platform.voice_previews WHERE state='running'`)).rows;}
 async hasBilling(){return !!(await this.db.execute(sql`SELECT to_regclass(${this.schema+'.executions'}) AS table_name`)).rows[0]?.table_name;}
 async expired(now:number){return(await this.db.execute(sql`SELECT id FROM platform.voice_previews WHERE state<>'running' AND expires_at>=0 AND expires_at<=${now}`)).rows.map(r=>String(r.id));}
 async job(id:string){return(await this.db.execute(sql`SELECT * FROM platform.voice_previews WHERE id=${id}`)).rows[0] as ObjectValue|undefined;}
 async voice(code:string){return(await this.db.execute(sql`SELECT state FROM platform.voice_registrations WHERE voice_code=${code}`)).rows[0] as ObjectValue|undefined;}
 async running(){return(await this.db.execute(sql`SELECT * FROM platform.voice_previews WHERE state='running'`)).rows;}
 async chats(tenant:string,user?:string){return(await this.db.execute(sql`SELECT user_id FROM public.gw_requests WHERE tenant_id=${tenant} AND status='running' ${user===undefined?sql``:sql`AND user_id=${user}`}`)).rows;}
 async insert(row:{id:string;actor:string;voice:string;key:string|null;device:string|null}){await this.db.execute(sql`INSERT INTO platform.voice_previews(id,creator_id,voice_code,key_id,device_id,state,created_at) VALUES(${row.id},${row.actor},${row.voice},${row.key},${row.device},'running',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'))`);}
 async complete(id:string,text:string,requestId:string|null,expires:number){await this.db.execute(sql`UPDATE platform.voice_previews SET state='completed',text=${text},request_id=${requestId},expires_at=${expires} WHERE id=${id}`);}
 async failed(id:string,message:string,requestId:string|null){await this.db.execute(sql`UPDATE platform.voice_previews SET state='failed',message=${message},request_id=${requestId} WHERE id=${id}`);}
 async billing(action:'reserve'|'finish'|'reconcile',args:unknown[]){const row=(await this.db.execute(sql`SELECT ${sql.identifier(this.schema)}.${sql.identifier(action)}(${sql.join(args.map(x=>sql`${x}`),sql`,`)}) AS value`)).rows[0];return row?.value as ObjectValue;}
}
export class PgPreviewRepository extends Rows implements PreviewRepository {
 constructor(private readonly pool:Pool,schema='billing'){if(!/^[a-z][a-z0-9_]{0,62}$/.test(schema))throw new ManagementFailure('unavailable','计费配置无效，未发起试听。');super(drizzle({client:pool}),schema);}
 async initialize(){await this.db.execute(sql`CREATE TABLE IF NOT EXISTS platform.voice_previews(id TEXT PRIMARY KEY,creator_id TEXT NOT NULL,voice_code TEXT NOT NULL,key_id TEXT,device_id TEXT,state TEXT NOT NULL,text TEXT NOT NULL DEFAULT '',request_id TEXT,message TEXT NOT NULL DEFAULT '',expires_at DOUBLE PRECISION NOT NULL DEFAULT 0)`);await this.db.execute(sql`CREATE INDEX IF NOT EXISTS voice_previews_active ON platform.voice_previews(state,creator_id,device_id)`);await this.db.execute(sql`ALTER TABLE platform.voice_previews ADD COLUMN IF NOT EXISTS created_at TEXT NOT NULL DEFAULT ''`);}
 async transaction<T>(dealer:string|null,action:(rows:PreviewRows)=>Promise<T>){const c=await this.pool.connect();try{await c.query('BEGIN');const d=drizzle({client:c});if(dealer!==null){await d.execute(sql`SELECT pg_advisory_xact_lock(761489302)`);await d.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'dealer:'+dealer},0))`);}const value=await action(new Rows(d,this.schema));await c.query('COMMIT');return value;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}
 async candidates(dealer:string,now:number){return(await this.db.execute(sql`SELECT k.id FROM platform.device_keys k JOIN platform.devices d ON d.id=k.device_id WHERE d.dealer_id=${dealer} AND k.revoked=0 AND k.expires_at>${Math.floor(now)} ORDER BY k.id`)).rows.map(r=>String(r.id));}
 async recoverRunning(){await this.db.execute(sql`UPDATE platform.voice_previews SET state='failed',message='服务重启，试听已结束，请重新试听。' WHERE state='running'`);}
 async runningAtRestart(){return(await this.db.execute(sql`SELECT id,creator_id,device_id FROM platform.voice_previews WHERE state='running'`)).rows;}
 async hasBilling(){return !!(await this.db.execute(sql`SELECT to_regclass(${this.schema+'.executions'}) AS table_name`)).rows[0]?.table_name;}
 async expired(now:number){return(await this.db.execute(sql`SELECT id FROM platform.voice_previews WHERE state<>'running' AND expires_at>=0 AND expires_at<=${now}`)).rows.map(r=>String(r.id));}
 async markCleaned(id:string){await this.db.execute(sql`UPDATE platform.voice_previews SET expires_at=-1 WHERE id=${id}`);}
}
export class SqlitePreviewRoutes implements PreviewRouteRepository {
 constructor(private readonly db:JournalDatabase){}
 async initialize(){this.db.exec("CREATE TABLE IF NOT EXISTS voice_preview_routes(sn TEXT PRIMARY KEY,code TEXT,state TEXT NOT NULL,voice_code TEXT)");const cols=this.db.query('PRAGMA table_info(voice_preview_routes)').all() as ObjectValue[];if(!cols.some(x=>x.name==='prompt_mode'))this.db.exec("ALTER TABLE voice_preview_routes ADD COLUMN prompt_mode TEXT NOT NULL DEFAULT 'preview'");}
 async recover(){this.db.query("UPDATE voice_preview_routes SET state='uncertain' WHERE state IN ('creating','updating')").run();}
 async all(){return this.db.query('SELECT * FROM voice_preview_routes').all() as ObjectValue[];}
 async get(sn:string){return this.db.query('SELECT * FROM voice_preview_routes WHERE sn=?').get(sn) as ObjectValue|null;}
 async state(sn:string,state:string){this.db.query('UPDATE voice_preview_routes SET state=? WHERE sn=?').run(state,sn);}
 async stateVoice(sn:string,state:string,voice:string){this.db.query('UPDATE voice_preview_routes SET state=?,voice_code=? WHERE sn=?').run(state,voice,sn);}
 async creating(sn:string){this.db.query("INSERT OR REPLACE INTO voice_preview_routes(sn,state) VALUES(?,'creating')").run(sn);}
 async ready(sn:string,code:string,voice:string,mode:string){this.db.query("UPDATE voice_preview_routes SET code=?,state='ready',voice_code=?,prompt_mode=? WHERE sn=?").run(code,voice,mode,sn);}
 async remove(sn:string){this.db.query('DELETE FROM voice_preview_routes WHERE sn=?').run(sn);}
}

import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool, PoolClient } from 'pg';
import type { VoiceSession, VoicesRepository, VoiceRow } from '../ports/voices.js';
import type { Principal } from '../ports/bootstrap.js';

export class PgVoicesRepository implements VoicesRepository {
 constructor(private readonly pool:Pool){}
 async initialize(){await this.pool.query(`CREATE TABLE IF NOT EXISTS platform.voice_deletions (
  id TEXT PRIMARY KEY, creator_id TEXT NOT NULL REFERENCES platform.accounts(id),
  registration_id TEXT NOT NULL REFERENCES platform.voice_registrations(id), voice_code TEXT NOT NULL,
  state TEXT NOT NULL, request_id TEXT, message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'));
 CREATE TABLE IF NOT EXISTS platform.voice_uploads (
  job_id TEXT PRIMARY KEY REFERENCES platform.voice_registrations(id), object_key TEXT NOT NULL,
  cleanup_state TEXT NOT NULL DEFAULT 'pending', cleanup_after DOUBLE PRECISION NOT NULL,
  attempts BIGINT NOT NULL DEFAULT 0);`);}
 async read<T>(run:(session:VoiceSession)=>Promise<T>){const client=await this.pool.connect();try{return await run(this.session(client));}finally{client.release();}}
 async transaction<T>(run:(session:VoiceSession)=>Promise<T>,locked=true){const client=await this.pool.connect();try{await client.query('BEGIN');if(locked)await client.query('SELECT pg_advisory_xact_lock(761489302)');const result=await run(this.session(client));await client.query('COMMIT');return result;}catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}}
 private session(client:PoolClient):VoiceSession {
  const orm=drizzle({client});
  const rows=async(q:ReturnType<typeof sql>)=>(await orm.execute(q)).rows as VoiceRow[];
  const first=async(q:ReturnType<typeof sql>)=>(await rows(q))[0];
  const has=async(table:string)=>Boolean((await first(sql`SELECT to_regclass(${'platform.'+table}) AS name`))?.name);
  const scope=(actor:Principal)=>actor.role==='superadmin'?sql`TRUE`:sql`creator_id=${actor.id}`;
  const update=async(table:string,idField:string,id:string,values:VoiceRow,allowed:string[])=>{
   const entries=Object.entries(values);if(!entries.length)return;
   if(entries.some(([key])=>!allowed.includes(key)))throw Error('Unsupported voice update field');
   await orm.execute(sql`UPDATE ${sql.identifier('platform')}.${sql.identifier(table)} SET ${sql.join(entries.map(([key,value])=>sql`${sql.identifier(key)}=${value}`),sql`, `)} WHERE ${sql.identifier(idField)}=${id}`);
  };
  return {
   registration:id=>first(sql`SELECT * FROM platform.voice_registrations WHERE id=${id}`),
   registrationByCode:code=>first(sql`SELECT * FROM platform.voice_registrations WHERE voice_code=${code}`),
   previous:fingerprint=>first(sql`SELECT * FROM platform.voice_registrations WHERE fingerprint=${fingerprint} AND state IN ('running','completed','uncertain') ORDER BY created_at DESC LIMIT 1`),
   runningCount:async()=>Number((await first(sql`SELECT count(*) AS n FROM platform.voice_registrations WHERE state='running'`))!.n),
   registrations:actor=>rows(sql`SELECT * FROM platform.voice_registrations WHERE ${scope(actor)} ORDER BY created_at DESC`),
   catalog:async actor=>{
    const privateGuard=actor.role!=='superadmin'&&await has('business_voice_jobs')?sql`AND (creator_id<>'root' OR id NOT IN (SELECT remote_id FROM platform.business_voice_jobs WHERE kind='registration'))`:sql``;
    return rows(sql`SELECT voice_code,name,model,creator_id FROM platform.voice_registrations WHERE state='completed' ${privateGuard} ${actor.role==='superadmin'?sql``:sql`AND creator_id IN ('root',${actor.id})`}`);
   },
   blockedPresets:async codes=>{if(!codes.length)return [];const list=sql.join(codes.map(code=>sql`${code}`),sql`, `);const blocked=await rows(sql`SELECT voice_code FROM platform.voice_registrations WHERE voice_code IN (${list}) AND state<>'completed'`);if(await has('business_voice_jobs'))blocked.push(...await rows(sql`SELECT v.voice_code FROM platform.voice_registrations v JOIN platform.business_voice_jobs j ON j.remote_id=v.id AND j.kind='registration' WHERE v.voice_code IN (${list})`));return blocked.map(row=>row.voice_code);},
   insertRegistration:async r=>{await orm.execute(sql`INSERT INTO platform.voice_registrations(id,creator_id,name,model,fingerprint,state) VALUES(${r.id},${r.creator_id},${r.name},${r.model},${r.fingerprint},'running')`);},
   updateRegistration:(id,v)=>update('voice_registrations','id',id,v,['state','voice_code','request_id','message']),
   upload:id=>first(sql`SELECT * FROM platform.voice_uploads WHERE job_id=${id}`),
   insertUpload:async(id,key,after)=>{await orm.execute(sql`INSERT INTO platform.voice_uploads(job_id,object_key,cleanup_after) VALUES(${id},${key},${after})`);},
   updateUpload:(id,v)=>update('voice_uploads','job_id',id,v,['cleanup_state','cleanup_after','attempts']),
   cleanupDue:(now,id)=>rows(sql`SELECT u.* FROM platform.voice_uploads u JOIN platform.voice_registrations v ON v.id=u.job_id WHERE u.cleanup_state<>'deleted' AND u.cleanup_after<=${now} AND v.state<>'running' ${id===undefined?sql``:sql`AND u.job_id=${id}`} LIMIT 20`),
   deletion:id=>first(sql`SELECT * FROM platform.voice_deletions WHERE id=${id}`),
   deletions:(actor,limit=50)=>rows(sql`SELECT * FROM platform.voice_deletions WHERE ${scope(actor)} ORDER BY created_at DESC,id DESC LIMIT ${limit}`),
   insertDeletion:async r=>{await orm.execute(sql`INSERT INTO platform.voice_deletions(id,creator_id,registration_id,voice_code,state) VALUES(${r.id},${r.creator_id},${r.registration_id},${r.voice_code},'running')`);},
   updateDeletion:(id,v)=>update('voice_deletions','id',id,v,['state','request_id','message']),
   references:async code=>({
    apps:(await rows(sql`SELECT config FROM platform.managed_apps`)).map(r=>r.config),
    devices:(await rows(sql`SELECT overrides FROM platform.devices`)).map(r=>r.overrides),
    owners:(await rows(sql`SELECT config FROM platform.app_owners`)).map(r=>r.config),
    bindings:await has('business_voice_bindings')&&Boolean(await first(sql`SELECT 1 FROM platform.business_voice_bindings WHERE voice_code=${code} AND state<>'unbound' LIMIT 1`)),
    routes:await has('application_voice_routes')&&Boolean(await first(sql`SELECT 1 FROM platform.application_voice_routes WHERE voice_code=${code} LIMIT 1`)),
    previews:await has('voice_previews')&&Boolean(await first(sql`SELECT 1 FROM platform.voice_previews WHERE voice_code=${code} AND state='running' LIMIT 1`)),
    drafts:await has('app_drafts')?(await rows(sql`SELECT fields FROM platform.app_drafts`)).map(r=>r.fields):[],
    sync:await has('sync_jobs')?(await rows(sql`SELECT target FROM platform.sync_jobs WHERE state IN ('running','uncertain') AND target::jsonb->>'action' IN ('push','provision')`)).map(r=>r.target):[],
   }),
   recover:async()=>{await orm.execute(sql`UPDATE platform.voice_registrations SET state='uncertain',message='服务重启，注册结果待核实，勿重复提交。' WHERE state='running'`);await orm.execute(sql`UPDATE platform.voice_registrations SET state='delete_uncertain',message='删除结果待核实，勿重复删除或重新绑定。' WHERE state='deleting'`);await orm.execute(sql`UPDATE platform.voice_deletions SET state='uncertain',message='服务重启，删除结果待核实，勿重复提交。' WHERE state='running'`);},
  };
 }
}

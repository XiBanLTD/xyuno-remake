import {sql,and,type SQL} from 'drizzle-orm';
import {drizzle} from 'drizzle-orm/node-postgres';
import type {Pool} from 'pg';
import type {BusinessVoiceRepository,BusinessVoiceStore} from '../ports/business-voices.js';
// Only data-level membership matching is used here; no external calls or workflows.
const normalize=(row:Record<string,unknown>)=>Object.fromEntries(Object.entries(row).map(([k,v])=>[k,['config_version','assignment_version','version','disabled'].includes(k)&&typeof v==='string'?Number(v):v]));
const where=(query:Record<string,unknown>,bindings=false)=>{
 const names:Record<string,string>={device:'device_id',voice:'voice_code',app:'app_id',operation:'operation_id',sn:'sn',code:'code'};
 const conditions:SQL[]=[];
 for(const [key,value] of Object.entries(query)){if(value===undefined)continue;if(names[key])conditions.push(sql`${sql.identifier(names[key]!)}=${value}`);else if(key==='active'||key==='notUnbound'){if(value)conditions.push(sql`state<>'unbound'`);}else if(key==='states'){const states=value as string[];conditions.push(sql`state IN (${sql.join(states.map(v=>sql`${v}`),sql`,`)})`);}}
 return and(...conditions)??sql`true`;
};
export class PgBusinessVoiceRepository implements BusinessVoiceRepository {
 constructor(private readonly pool:Pool){}
 read<T>(fn:(s:BusinessVoiceStore)=>Promise<T>){return this.transaction(fn,false);}
 async transaction<T>(fn:(s:BusinessVoiceStore)=>Promise<T>,locked=false):Promise<T>{
  const client=await this.pool.connect(),db=drizzle({client});
  const rows=async(query:SQL)=>(await db.execute(query)).rows.map(normalize) as Record<string,any>[],one=async(query:SQL)=>(await rows(query))[0],run=async(query:SQL)=>{await db.execute(query);};
  const update=(table:string,condition:SQL,values:Record<string,unknown>)=>run(sql`UPDATE ${sql.identifier('platform')}.${sql.identifier(table)} SET ${sql.join(Object.entries(values).map(([key,value])=>sql`${sql.identifier(key)}=${value}`),sql`, `)} WHERE ${condition}`);
  try{await client.query('BEGIN');if(locked)await run(sql`SELECT pg_advisory_xact_lock(761489302)`);
   const result=await fn({
    job:id=>one(sql`SELECT * FROM platform.business_voice_jobs WHERE id=${id}`),
    insertJob:r=>run(sql`INSERT INTO platform.business_voice_jobs(id,tenant_id,user_id,kind,voice_code,fingerprint,remote_id) VALUES(${r.id},${r.tenant_id},${r.user_id},${r.kind},${r.voice_code},${r.fingerprint},${r.remote_id})`),
    updateJob:(id,v)=>update('business_voice_jobs',sql`id=${id}`,v),
    registrations:(tenant,user)=>rows(sql`SELECT j.id,v.name,v.model,v.voice_code,v.state FROM platform.business_voice_jobs j LEFT JOIN platform.voice_registrations v ON v.id=j.remote_id WHERE j.tenant_id=${tenant} AND j.user_id=${user} AND j.kind='registration' ORDER BY j.id`),
    registration:id=>one(sql`SELECT * FROM platform.voice_registrations WHERE id=${id}`),
    registrationName:async(code,tenant,user)=>(await one(sql`SELECT v.name FROM platform.voice_registrations v WHERE v.voice_code=${code} AND v.state='completed' AND ((v.creator_id IN ('root',${tenant}) AND NOT EXISTS(SELECT 1 FROM platform.business_voice_jobs j WHERE j.remote_id=v.id AND j.kind='registration')) OR EXISTS(SELECT 1 FROM platform.business_voice_jobs j WHERE j.remote_id=v.id AND j.kind='registration' AND j.tenant_id=${tenant} AND j.user_id=${user}))`))?.name,
    speechGrants:p=>rows(sql`SELECT b.voice_code,v.name FROM platform.business_voice_bindings b JOIN platform.voice_registrations v ON v.id=b.registration_id AND v.voice_code=b.voice_code WHERE b.device_id=${p.user} AND b.app_id=${p.binding.application_id} AND b.state='ready' AND v.state='completed' AND b.config_version=${p.binding.config_version} AND b.assignment_version=${p.binding.assignment_version}`),
    bindings:q=>rows(sql`SELECT * FROM platform.business_voice_bindings WHERE ${where(q,true)}`),
    adminJobs:(id,limit=100)=>rows(sql`SELECT * FROM platform.business_voice_jobs WHERE kind IN ('binding','unbinding') AND ${id?sql`id=${id}`:sql`state='pending_reconcile'`} ORDER BY id LIMIT ${limit}`),
    pendingBinding:async(device,voice)=>!!await one(sql`SELECT 1 FROM platform.business_voice_bindings WHERE device_id=${device} AND voice_code=${voice} AND state IN ('pending','unbinding','pending_reconcile')`),
    upsertBinding:r=>run(sql`INSERT INTO platform.business_voice_bindings(device_id,app_id,voice_code,registration_id,state,config_version,assignment_version,operation_id) VALUES(${r.device_id},${r.app_id},${r.voice_code},${r.registration_id},'pending',${r.config_version},${r.assignment_version},${r.operation_id}) ON CONFLICT(device_id,app_id,voice_code) DO UPDATE SET registration_id=excluded.registration_id,state='pending',config_version=excluded.config_version,assignment_version=excluded.assignment_version,operation_id=excluded.operation_id,message=''`),
    updateBindings:(q,v)=>update('business_voice_bindings',where(q,true),v),
    device:id=>one(sql`SELECT app_id,assignment_version,disabled FROM platform.devices WHERE id=${id}`),app:id=>one(sql`SELECT version,disabled,config FROM platform.managed_apps WHERE id=${id}`),
    shared:async(app,voice,operation)=>{
     const configs=await rows(sql`SELECT config FROM platform.managed_apps WHERE id=${app} UNION ALL SELECT config FROM platform.application_releases WHERE app_id=${app}`);
     if(configs.some(r=>{const c=JSON.parse(r.config);return [c.timbre_code,...(c.voice_codes??[])].filter(Boolean).includes(voice);}))return true;
     return !!await one(sql`SELECT 1 FROM platform.business_voice_bindings WHERE app_id=${app} AND voice_code=${voice} AND state<>'unbound' AND operation_id<>${operation}`);
    },
    routes:q=>rows(sql`SELECT * FROM platform.application_voice_routes WHERE ${where(q)}`),removeRoutes:q=>run(sql`DELETE FROM platform.application_voice_routes WHERE ${where(q)}`),
    publicRoute:async(sn,code)=>!!await one(sql`SELECT 1 FROM platform.application_routes WHERE sn=${sn} AND code=${code}`),
    audit:(actor,action,target)=>run(sql`INSERT INTO platform.access_audit(actor_id,action,target) VALUES(${actor},${action},${target})`),
    recoverJobs:()=>run(sql`UPDATE platform.business_voice_jobs SET state='pending_reconcile' WHERE kind IN ('binding','unbinding') AND state IN ('pending','running')`),
   });await client.query('COMMIT');return result;
  }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
 }
 async migrate(){await this.pool.query(`CREATE TABLE IF NOT EXISTS platform.business_voice_jobs(id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,user_id TEXT NOT NULL,kind TEXT NOT NULL,voice_code TEXT NOT NULL DEFAULT '',fingerprint TEXT NOT NULL,remote_id TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'pending',result TEXT NOT NULL DEFAULT '{}');CREATE INDEX IF NOT EXISTS business_voice_owner ON platform.business_voice_jobs(tenant_id,user_id,kind);ALTER TABLE platform.business_voice_jobs ADD COLUMN IF NOT EXISTS result TEXT NOT NULL DEFAULT '{}'`);}
 async recover(){await this.transaction(async db=>{
  await db.updateBindings({states:['pending','unbinding']},{state:'pending_reconcile',message:'服务重启，绑定结果待核实。'});
  // Recovery update spans all binding jobs, never resubmits upstream work.
  await db.recoverJobs();
 });}
}

import {sql} from 'drizzle-orm';
import {drizzle} from 'drizzle-orm/node-postgres';
import type {Pool} from 'pg';
import type {ApplicationSkRepository,AccessCollection,AccessFilter,AccessPage,AppRow,DeviceRow,PlanRow} from '../ports/application-sk.js';
const numericFields=new Set(['disabled','deleted_at','version','expires_at','request_quota','assignment_version','legacy','max_apps','max_devices','concurrency','concurrency_max','concurrency_editable','revoked','synced_version']);
const normalize=(row:any)=>row&&Object.fromEntries(Object.entries(row).map(([key,value])=>[key,numericFields.has(key)&&typeof value==='string'?Number(value):value]));
const planRow=(p:any)=>({...p,concurrency:p.owner_role==='superadmin'?0:p.concurrency,concurrency_max:p.owner_role==='superadmin'?0:p.concurrency_max,concurrency_editable:p.owner_role==='superadmin'?false:!!p.concurrency_editable}) as PlanRow;
/** Group rows by an owner column; `strip` drops that column from the grouped rows (when the single-id statement did not select it). Rows stay in statement order within each group. */
const groupBy=(list:any[],owner:string,strip:boolean)=>{const groups=new Map<string,any[]>();for(const row of list){let key:string,kept=row;if(strip){const {[owner]:value,...rest}=row;key=value;kept=rest;}else key=row[owner];const group=groups.get(key);if(group)group.push(kept);else groups.set(key,[kept]);}return groups;};
const list=(ids:string[])=>sql`${sql.param(ids)}::text[]`;
/** Narrowing of the opt-in access listing. Values are bound parameters; the searched column names are constants of this file. */
const narrowed=(filter:AccessFilter|undefined,search:string[])=>{
 if(!filter)return sql``;
 const parts=[];
 if(filter.q!==undefined)parts.push(sql` AND (${sql.join(search.map(column=>sql`strpos(lower(${sql.raw(column)}),lower(${filter.q}))>0`),sql` OR `)})`);
 if(filter.disabled!==undefined)parts.push(sql` AND (disabled<>0)=${filter.disabled}::boolean`);
 if(filter.role!==undefined)parts.push(sql` AND role=${filter.role}`);
 if(filter.dealerId!==undefined)parts.push(sql` AND dealer_id=${filter.dealerId}`);
 if(filter.appId!==undefined)parts.push(sql` AND app_id=${filter.appId}`);
 if(filter.ids!==undefined)parts.push(sql` AND id=ANY(${list(filter.ids)})`);
 return sql.join(parts,sql``);
};
/** Keyset page by id for the opt-in access listing; no page leaves the statement (and its physical row order) untouched. */
const paged=(page:AccessPage|undefined,search:string[])=>page?sql`${narrowed(page.filter,search)}${page.after===null?sql``:sql` AND id>${page.after}`} ORDER BY id LIMIT ${page.limit}`:sql``;
const appSearch=['name','id','dealer_id'],deviceSearch=['name','id','app_id'],accountSearch=['name','id'];
const appsWhere=(dealer?:string)=>sql`deleted_at=0${dealer===undefined?sql``:sql` AND dealer_id=${dealer}`}`;
const devicesWhere=(dealer?:string)=>sql`${dealer===undefined?sql``:sql`dealer_id=${dealer} AND `}id NOT IN (SELECT device_id FROM platform.device_deletions)`;
const accountsWhere=(dealer?:string)=>sql`role IN ('dealer','superadmin')${dealer===undefined?sql``:sql` AND id=${dealer}`}`;
export class PgApplicationSkRepository implements ApplicationSkRepository {
 constructor(private readonly pool:Pool){}
 read<T>(work:(store:import('../ports/application-sk.js').ApplicationSkStore)=>Promise<T>){return this.transaction<T>(work,false);}
 async transaction<T>(work:Parameters<ApplicationSkRepository['transaction']>[0],serialize=true):Promise<T>{const client=await this.pool.connect(),db=drizzle({client});const rows=async(q:ReturnType<typeof sql>)=>(await db.execute(q)).rows.map(normalize);const one=async(q:ReturnType<typeof sql>)=>(await rows(q))[0] as any;const run=async(q:ReturnType<typeof sql>)=>{await db.execute(q);};try{await client.query('BEGIN');if(serialize)await run(sql`SELECT pg_advisory_xact_lock(761489302)`);const result=await work({
 app:async id=>await one(sql`SELECT * FROM platform.managed_apps WHERE id=${id??null}`) as AppRow|undefined,
 device:async id=>await one(sql`SELECT d.*,EXISTS(SELECT 1 FROM platform.device_deletions x WHERE x.device_id=d.id) AS deleted FROM platform.devices d WHERE d.id=${id??null}`) as DeviceRow|undefined,
 plan:async id=>{const p=await one(sql`SELECT p.*,a.disabled,a.role AS owner_role FROM platform.dealer_plans p JOIN platform.accounts a ON a.id=p.dealer_id WHERE dealer_id=${id??null}`);return p?planRow(p):undefined;},
 appCount:async id=>Number((await one(sql`SELECT count(*) AS n FROM platform.managed_apps WHERE dealer_id=${id} AND deleted_at=0`)).n),
 deviceCount:async id=>Number((await one(sql`SELECT count(*) AS n FROM platform.devices d WHERE app_id=${id} AND NOT EXISTS(SELECT 1 FROM platform.device_deletions x WHERE x.device_id=d.id)`)).n),
 voice:code=>one(sql`SELECT EXISTS(SELECT 1 FROM platform.business_voice_bindings WHERE voice_code=${code} AND state IN ('unbinding','pending_reconcile')) AS pending,(SELECT creator_id FROM platform.voice_registrations WHERE voice_code=${code}) AS creator_id,(SELECT state FROM platform.voice_registrations WHERE voice_code=${code}) AS state`),
 pending:async id=>!!await one(sql`SELECT 1 FROM platform.sync_jobs WHERE state IN ('running','uncertain') AND target::jsonb->>'app_id'=${id} LIMIT 1`),
 insertApp:r=>run(sql`INSERT INTO platform.managed_apps(id,dealer_id,name,config) VALUES(${r.id},${r.dealer_id},${r.name},${r.config})`),
 updateApp:r=>run(sql`UPDATE platform.managed_apps SET name=${r.name},config=${r.config},disabled=${r.disabled},deleted_at=${r.deleted_at},version=${r.version} WHERE id=${r.id}`),
 insertDevice:r=>run(sql`INSERT INTO platform.devices(id,dealer_id,app_id,name,expires_at) VALUES(${r.id},${r.dealer_id},${r.app_id},${r.name},0)`),
 updateDevice:r=>run(sql`UPDATE platform.devices SET app_id=${r.app_id},name=${r.name},overrides=${r.overrides},disabled=${r.disabled},expires_at=${r.expires_at},request_quota=${r.request_quota},concurrency=1,assignment_version=${r.assignment_version} WHERE id=${r.id}`),
 deleteDevice:async(id,now)=>{await run(sql`INSERT INTO platform.device_deletions VALUES(${id},${now})`);await run(sql`UPDATE platform.device_keys SET revoked=1 WHERE device_id=${id}`);await run(sql`UPDATE platform.devices SET disabled=1,assignment_version=assignment_version+1 WHERE id=${id}`);},
 key:id=>one(sql`SELECT k.id,k.digest,s.ciphertext FROM platform.device_keys k LEFT JOIN platform.device_key_secrets s ON s.key_id=k.id WHERE k.device_id=${id} AND k.revoked=0 ORDER BY k.id DESC LIMIT 1`),
 issue:async(id,k,expiry)=>{await run(sql`UPDATE platform.device_keys SET revoked=1 WHERE device_id=${id}`);await run(sql`INSERT INTO platform.device_keys(id,device_id,digest,expires_at) VALUES(${k.keyId},${id},${k.digest},${expiry})`);await run(sql`INSERT INTO platform.device_key_secrets VALUES(${k.keyId},${Buffer.from(k.ciphertext)}) ON CONFLICT DO NOTHING`);},
 audit:(actor,action,target)=>run(sql`INSERT INTO platform.access_audit(actor_id,action,target) VALUES(${actor},${action},${target})`),
 listApps:(dealer,page)=>rows(sql`SELECT * FROM platform.managed_apps WHERE ${appsWhere(dealer)}${paged(page,appSearch)}`),
 listDevices:(dealer,page)=>rows(sql`SELECT * FROM platform.devices WHERE ${devicesWhere(dealer)}${paged(page,deviceSearch)}`),
 listAccounts:(dealer,page)=>rows(sql`SELECT * FROM platform.accounts WHERE ${accountsWhere(dealer)}${paged(page,accountSearch)}`),
 countAccess:async(collection:AccessCollection,dealer,filter)=>Number((await one(collection==='applications'?sql`SELECT count(*) AS n FROM platform.managed_apps WHERE ${appsWhere(dealer)}${narrowed(filter,appSearch)}`:collection==='devices'?sql`SELECT count(*) AS n FROM platform.devices WHERE ${devicesWhere(dealer)}${narrowed(filter,deviceSearch)}`:sql`SELECT count(*) AS n FROM platform.accounts WHERE ${accountsWhere(dealer)}${narrowed(filter,accountSearch)}`)).n),
 routesByApp:async(apps,voice)=>!apps.length?new Map():voice?groupBy(await rows(sql`SELECT app_id,voice_code,sn,code,synced_version FROM platform.application_voice_routes WHERE app_id=ANY(${list(apps)})`),'app_id',true):groupBy(await rows(sql`SELECT * FROM platform.application_routes WHERE app_id=ANY(${list(apps)})`),'app_id',false),
 deviceCounts:async apps=>new Map(!apps.length?[]:(await rows(sql`SELECT app_id,count(*) AS n FROM platform.devices d WHERE app_id=ANY(${list(apps)}) AND NOT EXISTS(SELECT 1 FROM platform.device_deletions x WHERE x.device_id=d.id) GROUP BY app_id`)).map(row=>[row.app_id as string,Number(row.n)])),
 plans:async ids=>{const plans=new Map<string,PlanRow>();if(ids.length)for(const p of await rows(sql`SELECT p.*,a.disabled,a.role AS owner_role FROM platform.dealer_plans p JOIN platform.accounts a ON a.id=p.dealer_id WHERE dealer_id=ANY(${list(ids)})`))if(!plans.has(p.dealer_id))plans.set(p.dealer_id,planRow(p));return plans;},
 keysByOwner:async(ids,device)=>!ids.length?new Map():device?groupBy(await rows(sql`SELECT device_id AS owner_id,id,expires_at,revoked FROM platform.device_keys WHERE device_id=ANY(${list(ids)})`),'owner_id',true):groupBy(await rows(sql`SELECT account_id AS owner_id,id,expires_at,revoked FROM platform.access_keys WHERE account_id=ANY(${list(ids)})`),'owner_id',true),
 resolveKey:(value,byDigest)=>byDigest?one(sql`SELECT * FROM platform.device_keys WHERE digest=${value??null}`):one(sql`SELECT * FROM platform.device_keys WHERE id=${value??null}`),
 hasSecret:async id=>!!await one(sql`SELECT 1 FROM platform.device_key_secrets WHERE key_id=${id}`),
 storeSecret:(id,ciphertext)=>run(sql`INSERT INTO platform.device_key_secrets VALUES(${id},${Buffer.from(ciphertext)}) ON CONFLICT DO NOTHING`),
 release:id=>one(sql`SELECT config,version FROM platform.application_releases WHERE app_id=${id}`),
 privateVoices:async(device,app,version,assignment)=>(await rows(sql`SELECT b.voice_code FROM platform.business_voice_bindings b JOIN platform.voice_registrations v ON v.id=b.registration_id AND v.voice_code=b.voice_code WHERE b.device_id=${device} AND b.app_id=${app} AND b.state='ready' AND v.state='completed' AND b.config_version=${version} AND b.assignment_version=${assignment}`)).map(row=>row.voice_code as string),
 routes:(id,voice)=>voice?rows(sql`SELECT voice_code,sn,code,synced_version FROM platform.application_voice_routes WHERE app_id=${id}`):rows(sql`SELECT * FROM platform.application_routes WHERE app_id=${id}`)
 });await client.query('COMMIT');return result as T;}catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}}
}

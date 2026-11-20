import {sql} from 'drizzle-orm';
import {drizzle,type NodePgDatabase} from 'drizzle-orm/node-postgres';
import type {Pool} from 'pg';
import type {SynchronizationAccessRows,SynchronizationAccessRepository,ObjectValue} from '../ports/synchronization.js';
class AccessRows implements SynchronizationAccessRows {
 constructor(private readonly d:NodePgDatabase){}
 private async rows(q:ReturnType<typeof sql>):Promise<ObjectValue[]>{return (await this.d.execute(q)).rows;}
 async owners(creator?:string){return this.rows(sql`SELECT * FROM platform.app_owners WHERE ${creator===undefined?sql`1=1`:sql`creator_id=${creator}`}`);}
 async owner(sn:string,code:string){return(await this.rows(sql`SELECT creator_id FROM platform.app_owners WHERE code=${code} AND sn=${sn}`))[0];}
 async insertOwner(actor:string,sn:string,code:string){await this.d.execute(sql`INSERT INTO platform.app_owners(code,sn,creator_id) VALUES(${code},${sn},${actor}) ON CONFLICT DO NOTHING`);}
 async deleteOwner(sn:string,code:string){await this.d.execute(sql`DELETE FROM platform.app_owners WHERE sn=${sn} AND code=${code}`);}
 async app(id:unknown){return(await this.rows(sql`SELECT * FROM platform.managed_apps WHERE id=${id??null}`))[0];}
 async account(id:string){return(await this.rows(sql`SELECT * FROM platform.accounts WHERE id=${id}`))[0];}
 async plan(id:string){return(await this.rows(sql`SELECT p.*,a.disabled FROM platform.dealer_plans p JOIN platform.accounts a ON a.id=p.dealer_id WHERE dealer_id=${id}`))[0];}
 async routes(id:string){return(await this.rows(sql`SELECT sn,code,synced_version FROM platform.application_routes WHERE app_id=${id}`)).map(row=>({...row,synced_version:Number(row.synced_version)}));}
 async voiceRoutes(id:string){return(await this.rows(sql`SELECT voice_code,sn,code,synced_version FROM platform.application_voice_routes WHERE app_id=${id}`)).map(row=>({...row,synced_version:Number(row.synced_version)}));}
 async writeRoute(id:string,sn:string,code:string,version:number){await this.d.execute(sql`INSERT INTO platform.application_routes(app_id,sn,code,synced_version) VALUES(${id},${sn},${code},${version}) ON CONFLICT(app_id,sn) DO UPDATE SET code=excluded.code,synced_version=excluded.synced_version`);}
 async removeConflictingVoiceRoutes(id:string,voice:string,sn:string,code:string){await this.d.execute(sql`DELETE FROM platform.application_voice_routes WHERE sn=${sn} AND code=${code} AND (app_id<>${id} OR voice_code<>${voice})`);}
 async writeVoiceRoute(id:string,voice:string,sn:string,code:string,version:number){await this.d.execute(sql`INSERT INTO platform.application_voice_routes(app_id,voice_code,sn,code,synced_version) VALUES(${id},${voice},${sn},${code},${version}) ON CONFLICT(app_id,voice_code,sn) DO UPDATE SET code=excluded.code,synced_version=excluded.synced_version`);}
 async unpublishOtherSns(id:string,sns:string[]){for(const table of ['application_routes','application_voice_routes'])await this.d.execute(sql`UPDATE platform.${sql.identifier(table)} SET synced_version=0 WHERE app_id=${id} AND sn NOT IN (${sql.join(sns.map(sn=>sql`${sn}`),sql`,`)})`);}
 async writeRelease(id:string,version:number,config:string){await this.d.execute(sql`INSERT INTO platform.application_releases(app_id,version,config) VALUES(${id},${version},${config}) ON CONFLICT(app_id) DO UPDATE SET version=excluded.version,config=excluded.config`);}
}
export class PgSynchronizationAccess extends AccessRows implements SynchronizationAccessRepository {
 constructor(private readonly pool:Pool){super(drizzle({client:pool}));}
 async transaction<T>(lock:boolean,action:(rows:SynchronizationAccessRows)=>Promise<T>){const c=await this.pool.connect();try{await c.query('BEGIN');const d=drizzle({client:c});if(lock)await d.execute(sql`SELECT pg_advisory_xact_lock(761489302)`);const value=await action(new AccessRows(d));await c.query('COMMIT');return value;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}
}

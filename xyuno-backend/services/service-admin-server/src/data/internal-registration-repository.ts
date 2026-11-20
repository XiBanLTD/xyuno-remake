import {sql} from 'drizzle-orm';
import {drizzle} from 'drizzle-orm/node-postgres';
import type {Pool} from 'pg';
import type {InternalRegistrationRepository,RegistrationStore,RegistrationApp,RegistrationDevice,RegistrationKey} from '../ports/internal-registration.js';
export class PgInternalRegistrationRepository implements InternalRegistrationRepository {
 constructor(private readonly pool:Pool){}
 async transaction<T>(work:(store:RegistrationStore)=>Promise<T>):Promise<T>{
  const client=await this.pool.connect();const db=drizzle({client});
  const one=async<T>(query:ReturnType<typeof sql>)=>(await db.execute(query)).rows[0] as T|undefined;
  try{await client.query('BEGIN');await db.execute(sql`SELECT pg_advisory_xact_lock(761489302)`);
   const result=await work({
    app:id=>one<RegistrationApp>(sql`SELECT id,dealer_id,disabled::integer,deleted_at::integer FROM platform.managed_apps WHERE id=${id}`),
    plan:id=>one(sql`SELECT a.disabled::integer,p.expires_at::float8 FROM platform.dealer_plans p JOIN platform.accounts a ON a.id=p.dealer_id WHERE p.dealer_id=${id}`),
    existing:subject=>one(sql`SELECT app_id,device_id FROM platform.web_registrations WHERE subject=${subject}`),
    device:id=>one<RegistrationDevice>(sql`SELECT d.id,d.app_id,d.disabled::integer,d.expires_at::float8,EXISTS(SELECT 1 FROM platform.device_deletions x WHERE x.device_id=d.id) AS deleted FROM platform.devices d WHERE d.id=${id}`),
    key:id=>one<RegistrationKey>(sql`SELECT k.id,k.digest,s.ciphertext,k.expires_at::float8 FROM platform.device_keys k LEFT JOIN platform.device_key_secrets s ON s.key_id=k.id WHERE k.device_id=${id} AND k.revoked=0 ORDER BY k.id DESC LIMIT 1`),
    createDevice:async(id,dealer,app,name)=>{await db.execute(sql`INSERT INTO platform.devices(id,dealer_id,app_id,name,expires_at) VALUES(${id},${dealer},${app},${name},0)`);},
    createKey:async(device,key)=>{await db.execute(sql`UPDATE platform.device_keys SET revoked=1 WHERE device_id=${device}`);await db.execute(sql`INSERT INTO platform.device_keys(id,device_id,digest,expires_at) VALUES(${key.id},${device},${key.digest},${key.expires_at})`);await db.execute(sql`INSERT INTO platform.device_key_secrets VALUES(${key.id},${Buffer.from(key.ciphertext!)}) ON CONFLICT DO NOTHING`);},
    register:async(subject,app,device)=>{await db.execute(sql`INSERT INTO platform.web_registrations VALUES(${subject},${app},${device})`);},
    audit:async(device)=>{await db.execute(sql`INSERT INTO platform.access_audit(actor_id,action,target) VALUES('root','register_web_account',${device})`);}
   });await client.query('COMMIT');return result;
  }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
 }
}

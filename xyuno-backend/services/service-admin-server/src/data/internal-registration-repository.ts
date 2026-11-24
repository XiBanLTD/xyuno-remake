import {sql} from 'drizzle-orm';
import {drizzle} from 'drizzle-orm/node-postgres';
import type {Pool} from 'pg';
import type {AccountSkReceipt,InternalRegistrationRepository,RegistrationStore,RegistrationApp,RegistrationDevice,RegistrationKey} from '../ports/internal-registration.js';
export class PgInternalRegistrationRepository implements InternalRegistrationRepository {
 constructor(private readonly pool:Pool){}
 async initializeRotations(){
  await this.pool.query(`CREATE TABLE IF NOT EXISTS platform.web_registration_sk_rotations(
   subject text NOT NULL REFERENCES platform.web_registrations(subject),operation_id text NOT NULL,
   app_id text NOT NULL,tenant_id text NOT NULL,device_id text NOT NULL,
   old_key_id text NOT NULL,new_key_id text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
   PRIMARY KEY(subject,operation_id))`);
  await this.pool.query(`CREATE TABLE IF NOT EXISTS platform.customer_account_sk_operations(
   account_id text NOT NULL,tenant_id text NOT NULL,operation_id uuid NOT NULL,actor_id text NOT NULL,
   action text NOT NULL CHECK(action IN ('issue','reset')),subject text,app_id text NOT NULL,device_id text NOT NULL,
   old_key_id text,new_key_id text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
   PRIMARY KEY(account_id,tenant_id,operation_id))`);
 }
 async transaction<T>(work:(store:RegistrationStore)=>Promise<T>):Promise<T>{
  const client=await this.pool.connect();const db=drizzle({client});
  const one=async<T>(query:ReturnType<typeof sql>)=>(await db.execute(query)).rows[0] as T|undefined;
  try{await client.query('BEGIN');await db.execute(sql`SELECT pg_advisory_xact_lock(761489302)`);
   const result=await work({
    applications:async tenant=>(await db.execute<{id:string;name:string}>(sql`SELECT id,name FROM platform.managed_apps
      WHERE dealer_id=${tenant} AND disabled=0 AND deleted_at=0 ORDER BY name,id`)).rows,
    accountSkReceipt:(account,tenant,operation)=>one<AccountSkReceipt>(sql`SELECT account_id,tenant_id,operation_id,actor_id,action,subject,app_id,device_id,old_key_id,new_key_id
      FROM platform.customer_account_sk_operations WHERE account_id=${account} AND tenant_id=${tenant} AND operation_id=${operation}::uuid`),
    accountSkIssue:async(account,tenant)=>Boolean(await one(sql`SELECT 1 FROM platform.customer_account_sk_operations
      WHERE account_id=${account} AND tenant_id=${tenant} AND action='issue' LIMIT 1`)),
    recordAccountSk:async r=>{
      await db.execute(sql`INSERT INTO platform.customer_account_sk_operations(account_id,tenant_id,operation_id,actor_id,action,subject,app_id,device_id,old_key_id,new_key_id)
        VALUES(${r.account_id},${r.tenant_id},${r.operation_id}::uuid,${r.actor_id},${r.action},${r.subject},${r.app_id},${r.device_id},${r.old_key_id},${r.new_key_id})`);
      await db.execute(sql`INSERT INTO platform.access_audit(actor_id,action,target) VALUES(${r.actor_id},${'customer_sk_'+r.action},${r.device_id})`);
    },
    app:id=>one<RegistrationApp>(sql`SELECT id,dealer_id,disabled::integer,deleted_at::integer FROM platform.managed_apps WHERE id=${id}`),
    plan:id=>one(sql`SELECT a.disabled::integer,p.expires_at::float8 FROM platform.dealer_plans p JOIN platform.accounts a ON a.id=p.dealer_id WHERE p.dealer_id=${id}`),
    existing:subject=>one(sql`SELECT app_id,device_id FROM platform.web_registrations WHERE subject=${subject}`),
    device:id=>one<RegistrationDevice>(sql`SELECT d.id,d.dealer_id,d.app_id,d.disabled::integer,d.expires_at::float8,EXISTS(SELECT 1 FROM platform.device_deletions x WHERE x.device_id=d.id) AS deleted FROM platform.devices d WHERE d.id=${id}`),
    key:id=>one<RegistrationKey>(sql`SELECT k.id,k.digest,s.ciphertext,k.expires_at::float8 FROM platform.device_keys k LEFT JOIN platform.device_key_secrets s ON s.key_id=k.id WHERE k.device_id=${id} AND k.revoked=0 ORDER BY k.id DESC LIMIT 1`),
    rotation:(subject,op)=>one(sql`SELECT app_id,tenant_id,device_id,old_key_id,new_key_id FROM platform.web_registration_sk_rotations WHERE subject=${subject} AND operation_id=${op}`),
    saveRotation:async(app,input,id)=>{
     await db.execute(sql`INSERT INTO platform.web_registration_sk_rotations(subject,operation_id,app_id,tenant_id,device_id,old_key_id,new_key_id) VALUES(${input.subject},${input.operation_id},${app},${input.tenant_id},${input.device_id},${input.key_id},${id})`);
     await db.execute(sql`INSERT INTO platform.access_audit(actor_id,action,target) VALUES('root','rotate_web_account_sk',${input.device_id})`);
    },
    createDevice:async(id,dealer,app,name)=>{await db.execute(sql`INSERT INTO platform.devices(id,dealer_id,app_id,name,expires_at) VALUES(${id},${dealer},${app},${name},0)`);},
    createKey:async(device,key)=>{await db.execute(sql`UPDATE platform.device_keys SET revoked=1 WHERE device_id=${device}`);await db.execute(sql`INSERT INTO platform.device_keys(id,device_id,digest,expires_at) VALUES(${key.id},${device},${key.digest},${key.expires_at})`);await db.execute(sql`INSERT INTO platform.device_key_secrets VALUES(${key.id},${Buffer.from(key.ciphertext!)}) ON CONFLICT DO NOTHING`);},
    register:async(subject,app,device)=>{await db.execute(sql`INSERT INTO platform.web_registrations VALUES(${subject},${app},${device})`);},
    audit:async(device)=>{await db.execute(sql`INSERT INTO platform.access_audit(actor_id,action,target) VALUES('root','register_web_account',${device})`);}
   });await client.query('COMMIT');return result;
  }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
 }
}

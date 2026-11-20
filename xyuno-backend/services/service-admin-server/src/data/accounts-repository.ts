import {sql} from 'drizzle-orm';
import {drizzle} from 'drizzle-orm/node-postgres';
import type {Pool} from 'pg';
import type {AccountsRepository,AccountTransaction,AccountPlan,ApplicationAccess} from '../ports/accounts.js';
export async function insertDealer(orm: Pick<ReturnType<typeof drizzle>, 'execute'>, id: string, name: string) {
 await orm.execute(sql`INSERT INTO platform.accounts(id,name,role,parent_id) VALUES(${id},${name},'dealer','root')`);
 await orm.execute(sql`INSERT INTO platform.dealer_plans(dealer_id,expires_at,max_devices,concurrency) VALUES(${id},0,0,10)`);
}
export class PgAccountsRepository implements AccountsRepository {
 constructor(private readonly pool:Pool){}
 async applicationAccess(appId: string, dealerId?: string) {
   const owner = dealerId === undefined ? sql`` : sql`AND dealer_id = ${dealerId}`;
   const result = await drizzle(this.pool).execute<ApplicationAccess & Record<string, unknown>>(sql`
     SELECT id, dealer_id, disabled <> 0 AS disabled FROM platform.managed_apps
     WHERE id = ${appId} AND deleted_at = 0 ${owner}`);
   return result.rows;
 }
 async transaction<T>(run:(repository:AccountTransaction)=>Promise<T>):Promise<T>{
 const client=await this.pool.connect();const orm=drizzle({client});
 try {await client.query('BEGIN');await orm.execute(sql`SELECT pg_advisory_xact_lock(761489302)`);
 const repo:AccountTransaction={
 plan:async(id)=>{const r=await orm.execute(sql`SELECT p.*,a.role AS owner_role,a.disabled FROM platform.dealer_plans p JOIN platform.accounts a ON a.id=p.dealer_id WHERE dealer_id=${id}`);const row=r.rows[0];if(!row)return undefined;return {...row,concurrency:row.owner_role==='superadmin'?0:Number(row.concurrency),concurrency_max:row.owner_role==='superadmin'?0:Number(row.concurrency_max),concurrency_editable:row.owner_role!=='superadmin'&&Boolean(Number(row.concurrency_editable))} as AccountPlan;},
 create:(id,name)=>insertDealer(orm,id,name),
 updatePlan:async(id,field,value)=>{if(!['expires_at','max_apps','max_devices','concurrency','concurrency_max','concurrency_editable','request_quota'].includes(field))throw Error('Invalid plan field');await orm.execute(sql`UPDATE platform.dealer_plans SET ${sql.identifier(field)}=${value} WHERE dealer_id=${id}`);},
 disable:async(id,value)=>{await orm.execute(sql`UPDATE platform.accounts SET disabled=${value} WHERE id=${id}`);},
 issue:async(id,kid,digest,expiry)=>{await orm.execute(sql`UPDATE platform.access_keys SET revoked=1 WHERE account_id=${id}`);await orm.execute(sql`INSERT INTO platform.access_keys(id,account_id,digest,expires_at) VALUES(${kid},${id},${digest},${expiry})`);},
 audit:async(actor,action,target)=>{await orm.execute(sql`INSERT INTO platform.access_audit(actor_id,action,target) VALUES(${actor},${action},${target})`);}
 };const result=await run(repo);await client.query('COMMIT');return result;
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
 }
}

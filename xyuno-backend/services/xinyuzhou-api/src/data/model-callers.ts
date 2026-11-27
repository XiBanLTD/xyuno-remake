import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Database } from './database.js';
import type { ModelCallerRepository,ModelCaller,CallerOperation } from '../business/ports/model-callers.js';
export class PgModelCallerRepository implements ModelCallerRepository {
    constructor(private readonly database:Database){}
    async initialize(){await this.database.transaction(async client=>{const db=drizzle({client});
        await db.execute(sql`CREATE TABLE IF NOT EXISTS business_prompt.model_callers(id text PRIMARY KEY,token_hash text NOT NULL UNIQUE,document jsonb NOT NULL)`);
        await db.execute(sql`CREATE TABLE IF NOT EXISTS business_prompt.model_caller_operations(actor_id text NOT NULL,operation_id text NOT NULL,result jsonb NOT NULL,PRIMARY KEY(actor_id,operation_id))`);
    });}
    async transaction<T>(run:Parameters<ModelCallerRepository['transaction']>[0],readOnly=false):Promise<T>{
        return this.database.transaction(async client=>{const db=drizzle({client});
            if(!readOnly)await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext('business_prompt.model_callers'))`);
            const project=(row:Record<string,unknown>)=>({...row.document as Omit<ModelCaller,'token_hash'>,token_hash:String(row.token_hash)});
            return await run({
                list:async()=>(await db.execute(sql`SELECT document,token_hash FROM business_prompt.model_callers ORDER BY id`)).rows.map(project),
                get:async id=>{const row=(await db.execute(sql`SELECT document,token_hash FROM business_prompt.model_callers WHERE id=${id}`)).rows[0];return row?project(row):undefined;},
                token:async hash=>{const row=(await db.execute(sql`SELECT document,token_hash FROM business_prompt.model_callers WHERE token_hash=${hash}`)).rows[0];return row?project(row):undefined;},
                save:async caller=>{const {token_hash,...document}=caller;await db.execute(sql`INSERT INTO business_prompt.model_callers(id,token_hash,document) VALUES(${caller.id},${token_hash},${JSON.stringify(document)}::jsonb) ON CONFLICT(id) DO UPDATE SET token_hash=excluded.token_hash,document=excluded.document`);},
                operation:async(actor,key)=>(await db.execute(sql`SELECT result FROM business_prompt.model_caller_operations WHERE actor_id=${actor} AND operation_id=${key}`)).rows[0]?.result as CallerOperation|undefined,
                saveOperation:async(actor,key,result)=>{await db.execute(sql`INSERT INTO business_prompt.model_caller_operations(actor_id,operation_id,result) VALUES(${actor},${key},${JSON.stringify(result)}::jsonb)`);},
            }) as T;
        },{readOnlySnapshot:readOnly});
    }
}

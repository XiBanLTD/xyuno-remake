import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Database } from './database.js';
import type { PromptOperation, PromptRecord, PromptRepository } from '../business/ports/prompts.js';
/** All prompt mutations and publication snapshots commit in one transaction. */
export class PgPromptRepository implements PromptRepository {
    constructor(private readonly database:Database) {}
    async initialize() {
        await this.database.transaction(async client=>{
            const db=drizzle({client});
            await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext('business_prompt.schema'))`);
            await db.execute(sql`CREATE SCHEMA IF NOT EXISTS business_prompt`);
            await db.execute(sql`CREATE TABLE IF NOT EXISTS business_prompt.prompt_schemes(id text PRIMARY KEY, document jsonb NOT NULL)`);
            await db.execute(sql`CREATE TABLE IF NOT EXISTS business_prompt.prompt_operations(actor_id text NOT NULL,prompt_id text NOT NULL,operation_id text NOT NULL,result jsonb NOT NULL,PRIMARY KEY(actor_id,prompt_id,operation_id))`);
            await db.execute(sql`CREATE TABLE IF NOT EXISTS business_prompt.prompt_audit(id bigserial PRIMARY KEY,actor_id text NOT NULL,action text NOT NULL,target text NOT NULL,created_at timestamptz NOT NULL DEFAULT now())`);
        });
    }
    async transaction<T>(run:Parameters<PromptRepository['transaction']>[0],readOnly=false):Promise<T> {
        return this.database.transaction(async client=>{
            const db=drizzle({client});
            if(!readOnly)await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext('business_prompt.prompt_schemes'))`);
            const result=await run({
                all:async()=> (await db.execute(sql`SELECT document FROM business_prompt.prompt_schemes ORDER BY id`)).rows.map(row=>row.document as PromptRecord),
                get:async id=>(await db.execute(sql`SELECT document FROM business_prompt.prompt_schemes WHERE id=${id}`)).rows[0]?.document as PromptRecord|undefined,
                put:async row=>{await db.execute(sql`INSERT INTO business_prompt.prompt_schemes(id,document) VALUES(${row.id},${JSON.stringify(row)}::jsonb) ON CONFLICT(id) DO UPDATE SET document=excluded.document`);},
                operation:async(actor,id,key)=>(await db.execute(sql`SELECT result FROM business_prompt.prompt_operations WHERE actor_id=${actor} AND prompt_id=${id} AND operation_id=${key}`)).rows[0]?.result as PromptOperation|undefined,
                saveOperation:async(actor,id,operation)=>{await db.execute(sql`INSERT INTO business_prompt.prompt_operations(actor_id,prompt_id,operation_id,result) VALUES(${actor},${id},${operation.operation_id},${JSON.stringify(operation)}::jsonb)`);},
                audit:async(actor,id,action,revision)=>{await db.execute(sql`INSERT INTO business_prompt.prompt_audit(actor_id,action,target) VALUES(${actor},${action},${'prompt:'+id+':revision:'+revision})`);},
            });
            return result as T;
        },{readOnlySnapshot:readOnly});
    }
}

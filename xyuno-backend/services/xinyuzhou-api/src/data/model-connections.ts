import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Database } from './database.js';
import type { ModelConnectionRepository,ModelConnection,DeliveryRequest } from '../business/ports/prompt-delivery.js';
export class PgModelConnectionRepository implements ModelConnectionRepository {
    constructor(private readonly database:Database) {}
    async initialize() {
        await this.database.transaction(async client=>{
            const db=drizzle({client});
            await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext('business_prompt.schema'))`);
            await db.execute(sql`CREATE TABLE IF NOT EXISTS business_prompt.model_connections(id text PRIMARY KEY,document jsonb NOT NULL)`);
            await db.execute(sql`CREATE TABLE IF NOT EXISTS business_prompt.model_connection_creations(actor_id text NOT NULL,operation_id text NOT NULL,result jsonb NOT NULL,PRIMARY KEY(actor_id,operation_id))`);
            await db.execute(sql`CREATE TABLE IF NOT EXISTS business_prompt.prompt_deliveries(operation_id text PRIMARY KEY,request jsonb NOT NULL)`);
        });
    }
    async transaction<T>(run:Parameters<ModelConnectionRepository['transaction']>[0],readOnly=false):Promise<T> {
        return this.database.transaction(async client=>{
            const db=drizzle({client});
            if(!readOnly)await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext('business_prompt.model_connections'))`);
            return await run({
                connections:async()=>(await db.execute(sql`SELECT document FROM business_prompt.model_connections ORDER BY id`)).rows.map(row=>row.document as ModelConnection),
                connection:async id=>(await db.execute(sql`SELECT document FROM business_prompt.model_connections WHERE id=${id}`)).rows[0]?.document as ModelConnection|undefined,
                saveConnection:async row=>{await db.execute(sql`INSERT INTO business_prompt.model_connections(id,document) VALUES(${row.id},${JSON.stringify(row)}::jsonb) ON CONFLICT(id) DO UPDATE SET document=excluded.document`);},
                creation:async(actor,operation)=>(await db.execute(sql`SELECT result FROM business_prompt.model_connection_creations WHERE actor_id=${actor} AND operation_id=${operation}`)).rows[0]?.result as {fingerprint:string;id:string;connection:ModelConnection}|undefined,
                saveCreation:async(actor,operation,value)=>{await db.execute(sql`INSERT INTO business_prompt.model_connection_creations(actor_id,operation_id,result) VALUES(${actor},${operation},${JSON.stringify(value)}::jsonb)`);},
                request:async operation=>(await db.execute(sql`SELECT request FROM business_prompt.prompt_deliveries WHERE operation_id=${operation}`)).rows[0]?.request as DeliveryRequest|undefined,
                saveRequest:async(operation,request)=>{
                    await db.execute(sql`INSERT INTO business_prompt.prompt_deliveries(operation_id,request) VALUES(${operation},${JSON.stringify(request)}::jsonb)`);
                    const {content,...metadata}=request.record;
                    await db.execute(sql`INSERT INTO business_prompt.prompt_file_records(id,kind,tenant_id,created_at,metadata,content) VALUES(${operation},'send',NULL,${request.record.created_at},${JSON.stringify(metadata)}::jsonb,${content})`);
                },
                finish:async(operation,record)=>{
                    await db.execute(sql`UPDATE business_prompt.prompt_deliveries SET request=jsonb_set(request,'{record}',${JSON.stringify(record)}::jsonb) WHERE operation_id=${operation}`);
                    const {content,...metadata}=record;
                    await db.execute(sql`UPDATE business_prompt.prompt_file_records SET metadata=${JSON.stringify(metadata)}::jsonb WHERE id=${operation} AND kind='send'`);
                },
            }) as T;
        },{readOnlySnapshot:readOnly});
    }
}

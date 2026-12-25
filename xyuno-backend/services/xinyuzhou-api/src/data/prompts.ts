import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Database } from './database.js';
import type { PromptListQuery, PromptListRecord, PromptOperation, PromptRecord, PromptRepository, PromptFileRecord, PromptFileSummary } from '../business/ports/prompts.js';

// JSON null is the owner of a platform scheme. A document without the key is not one, so both tests are needed. The first conjunct is the
// predicate of prompt_schemes_platform, which lets the planner use that partial index.
const platformOwner=sql`(s.document->>'owner_id' IS NULL AND s.document->'owner_id' IS NOT NULL)`;
// The last public version, the one a tenant sees of a platform scheme; NULL when none exists. A jsonpath filter keeps the version order.
const lastPublicVersion=sql`(jsonb_path_query_array(s.document,'$.versions[*] ? (@.visibility == "public")') -> -1)`;
/**
 * The schemes `query.tenant` may read that pass ownership and status, with the fields the list shows: those of the draft for the tenant's own
 * schemes, those of the last public version for platform schemes. This is the SQL form of the readable/editable rules in business/prompts/service.ts.
 * Owned and platform schemes are separate branches so that each one's owner condition can use its own index.
 */
function listCandidates(query:PromptListQuery,ids?:string[]) {
    const status=query.status==='all'?sql`TRUE`:sql`s.document->'archived' = ${query.status==='archived'?'true':'false'}::jsonb`;
    const only=ids?sql`AND s.id IN (SELECT jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))`:sql``;
    const draft=(owner:SQL)=>sql`SELECT s.id,s.document->>'updated_at' AS updated_at,s.document->>'name' AS name,s.document->>'purpose' AS purpose,s.document->'tags' AS tags
        FROM business_prompt.prompt_schemes s WHERE ${owner} AND ${status} ${only}`;
    // The platform operator manages platform schemes by their drafts.
    if(query.tenant===null)return draft(platformOwner);
    const owned=draft(sql`s.document->>'owner_id' = ${query.tenant}::text`);
    // OFFSET 0 keeps the lateral subquery from being inlined, so the jsonpath over the whole document runs once per platform scheme.
    const published=sql`SELECT s.id,v.last->>'published_at' AS updated_at,v.last->>'name' AS name,v.last->>'purpose' AS purpose,v.last->'tags' AS tags
        FROM business_prompt.prompt_schemes s CROSS JOIN LATERAL (SELECT ${lastPublicVersion} AS last OFFSET 0) v
        WHERE ${platformOwner} AND v.last IS NOT NULL AND ${status} ${only}`;
    return query.ownership==='own'?owned:query.ownership==='public'?published:sql`${owned} UNION ALL ${published}`;
}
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
            await db.execute(sql`CREATE TABLE IF NOT EXISTS business_prompt.prompt_file_records(id text PRIMARY KEY,kind text NOT NULL CHECK(kind IN ('export','send')),tenant_id text,created_at timestamptz NOT NULL,metadata jsonb NOT NULL,content text NOT NULL)`);
            // Plain CREATE INDEX, not CONCURRENTLY: initialize() runs in a transaction, which CONCURRENTLY cannot. Writes to the table wait while an
            // index builds; the table holds one row per scheme, so this is short. They back the list's owner filter and platform scheme scan.
            await db.execute(sql`CREATE INDEX IF NOT EXISTS prompt_schemes_owner ON business_prompt.prompt_schemes((document->>'owner_id'))`);
            await db.execute(sql`CREATE INDEX IF NOT EXISTS prompt_schemes_platform ON business_prompt.prompt_schemes(id) WHERE document->>'owner_id' IS NULL`);
            await db.execute(sql`CREATE INDEX IF NOT EXISTS prompt_file_records_scope ON business_prompt.prompt_file_records(tenant_id,kind,created_at DESC,id)`);
        });
    }
    async transaction<T>(run:Parameters<PromptRepository['transaction']>[0],readOnly=false):Promise<T> {
        return this.database.transaction(async client=>{
            const db=drizzle({client});
            if(!readOnly)await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext('business_prompt.prompt_schemes'))`);
            const result=await run({
                saveFileRecord:async record=>{const {content,...metadata}=record;await db.execute(sql`INSERT INTO business_prompt.prompt_file_records(id,kind,tenant_id,created_at,metadata,content) VALUES(${record.id},${record.kind},${record.tenant_id},${record.created_at},${JSON.stringify(metadata)}::jsonb,${content})`);},
                fileRecords:async(tenant,kind,page,pageSize)=>{
                    const condition=sql`tenant_id IS NOT DISTINCT FROM ${tenant}::text AND kind=${kind}`;
                    const total=Number((await db.execute(sql`SELECT count(*) AS count FROM business_prompt.prompt_file_records WHERE ${condition}`)).rows[0]!.count);
                    const items=(await db.execute(sql`SELECT metadata FROM business_prompt.prompt_file_records WHERE ${condition} ORDER BY created_at DESC,id DESC LIMIT ${pageSize} OFFSET ${(page-1)*pageSize}`)).rows.map(row=>row.metadata as PromptFileSummary);
                    return {items,total};
                },
                fileRecord:async(tenant,id)=>{const row=(await db.execute(sql`SELECT metadata,content FROM business_prompt.prompt_file_records WHERE tenant_id IS NOT DISTINCT FROM ${tenant}::text AND id=${id}`)).rows[0];return row?{...row.metadata as PromptFileSummary,content:String(row.content)} as PromptFileRecord:undefined;},
                list:async query=>{
                    // The business layer owns the text matching. Lower-casing differs between toLocaleLowerCase and the database (a C-locale lower()
                    // leaves non-ASCII letters alone, JS folds the Kelvin sign and the dotted capital I), so the candidates' search text comes to Node.
                    let ids:string[]|undefined;
                    if(query.matches)ids=(await db.execute(sql`WITH candidates AS (${listCandidates(query)}) SELECT id,name,purpose,tags FROM candidates`)).rows
                        .filter(row=>query.matches!({name:row.name as string,purpose:row.purpose as string,tags:row.tags as string[]})).map(row=>String(row.id));
                    const tags=query.tags.length?sql`jsonb_exists_any(tags,ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(query.tags)}::jsonb)))`:sql`TRUE`;
                    // ORDER BY ... COLLATE "C" equals JS localeCompare for the canonical ISO-8601 timestamps and UUID ids the service writes.
                    const order=sql`updated_at COLLATE "C" DESC,id COLLATE "C"`;
                    const row=(await db.execute(sql`WITH candidates AS MATERIALIZED (${listCandidates(query,ids)}),
                        selected AS MATERIALIZED (SELECT id,updated_at FROM candidates WHERE ${tags})
                        SELECT (SELECT count(*) FROM selected) AS total,
                            (SELECT coalesce(array_agg(DISTINCT tag),'{}'::text[]) FROM candidates c CROSS JOIN LATERAL jsonb_array_elements_text(c.tags) AS tag) AS tag_options,
                            (SELECT coalesce(jsonb_agg((s.document-'content') || jsonb_build_object('versions',coalesce((SELECT jsonb_agg(version-'content' ORDER BY position) FROM jsonb_array_elements(s.document->'versions') WITH ORDINALITY AS e(version,position)),'[]'::jsonb)) ORDER BY page.updated_at COLLATE "C" DESC,page.id COLLATE "C"),'[]'::jsonb)
                                FROM (SELECT id,updated_at FROM selected ORDER BY ${order} LIMIT ${query.pageSize} OFFSET ${(query.page-1)*query.pageSize}) page
                                JOIN business_prompt.prompt_schemes s ON s.id=page.id) AS items`)).rows[0]!;
                    return {items:row.items as PromptListRecord[],total:Number(row.total),tag_options:row.tag_options as string[]};
                },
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

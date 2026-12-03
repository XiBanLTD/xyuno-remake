import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import type { AuditRepository, AuditItem, AuditScope } from '../ports/audit.js';
import type { InspectionSqlite } from './database-inspection-repository.js';
import { numericRows } from './pg-values.js';
import { platformAuditSources, type PlatformAuditSource } from '../ports/audit.js';
const stamp = (value: unknown) => value instanceof Date ? value.toISOString() : String(value ?? '');
export class PgAndSqliteAuditRepository implements AuditRepository {
    constructor(private readonly pool: Pool, private readonly upstream?: InspectionSqlite, private readonly platformSources: readonly PlatformAuditSource[] = platformAuditSources) {}
    async sourceItems(actorId: string | undefined, scope: AuditScope | undefined, limit: number) {
        const db = drizzle({ client: this.pool }), items: AuditItem[] = [];
        if (this.upstream && (!scope || scope.kind !== 'device')) {
            const owner = scope?.id ?? actorId;
            const rows = this.upstream.query(`SELECT id,action,trim(coalesce(app_code,'') || ' ' || sn) AS target,status,created_at,
                json_object('message',json_extract(result,'$.message'),'request_id',json_extract(result,'$.request_id'),'code',json_extract(result,'$.code')) AS result,actor_id
                FROM operations${owner === undefined ? '' : ' WHERE actor_id=?'} ORDER BY created_at DESC,id DESC LIMIT ?`).all(...(owner === undefined ? [] : [owner]), limit);
            for (const row of rows) items.push({ ...row, id: String(row.id), created_at: stamp(row.created_at), result: row.result ? JSON.parse(String(row.result)) : {} } as AuditItem);
        }
        const sources: [string, string, SQL][] = [
            ['access_audit', 'actor_id', sql`'access:' || id::text AS id, action, target, 'completed' AS status, created_at, json_build_object('message','已完成') AS result`],
            ['sync_jobs', 'actor_id', sql`'sync:' || id AS id,'sync_' || (target::json->>'action') AS action,COALESCE(target::json->>'app_id',target::json->>'app_code',target::json->>'sn','全部应用与设备') AS target,state AS status,created_at,json_build_object('message',message) AS result`],
            ['voice_registrations', 'creator_id', sql`'voice:' || id AS id,'register_voice' AS action,name || COALESCE(' · ' || voice_code,'') AS target,state AS status,created_at,json_build_object('message',message,'request_id',request_id,'audio_cleanup',(SELECT cleanup_state FROM platform.voice_uploads WHERE job_id=voice_registrations.id)) AS result`],
            ['voice_deletions', 'creator_id', sql`'voice-delete:' || id AS id,'delete_voice' AS action,voice_code AS target,state AS status,created_at,json_build_object('message',message,'request_id',request_id) AS result`],
            ['voice_previews', 'creator_id', sql`'voice-preview:' || id AS id,'preview_voice' AS action,voice_code AS target,state AS status,created_at,json_build_object('message',message,'request_id',request_id) AS result`],
        ];
        for (const [table, owner, columns] of sources) {
            if (!this.platformSources.includes(table as PlatformAuditSource)) continue;
            if (scope?.kind === 'device' && !['access_audit', 'voice_previews'].includes(table)) continue;
            let where = actorId === undefined ? sql`` : sql` WHERE ${sql.identifier(owner)}=${actorId}`;
            if (scope) where = scope.kind === 'account' ? table === 'access_audit' ? sql` WHERE (${sql.identifier(owner)}=${scope.id} OR target=${scope.id})` : sql` WHERE ${sql.identifier(owner)}=${scope.id}` : table === 'access_audit' ? sql` WHERE target=${scope.id}` : sql` WHERE device_id=${scope.id}`;
            const rows = (await db.execute(sql`SELECT ${columns},${sql.identifier(owner)} AS actor_id FROM platform.${sql.identifier(table)}${where} ORDER BY ${sql.identifier(table)}.created_at DESC,${sql.identifier(table)}.id DESC LIMIT ${limit}`)).rows;
            for (const row of rows) items.push({ ...row, id: String(row.id), created_at: stamp(row.created_at), result: row.result ?? {} } as AuditItem);
        }
        if (scope && (await db.execute(sql`SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='gw_requests'`)).rows.length) {
            const where = scope.kind === 'device' ? sql`user_id=${scope.id} AND tenant_id=(SELECT dealer_id FROM platform.devices WHERE id=${scope.id})` : sql`tenant_id=${scope.id}`;
            for (const row of (await db.execute(sql`SELECT id,user_id,key_id,status,error_code,created_at FROM public.gw_requests WHERE ${where} ORDER BY created_at DESC,id DESC,user_id DESC LIMIT ${limit}`)).rows) {
                items.push({ id: 'request:' + row.id, actor_id: String(row.user_id), action: 'chat_request', target: String(row.user_id), status: String(row.status), created_at: stamp(row.created_at), result: { message: row.error_code || '对话请求 · ' + row.status, request_id: row.id } });
            }
        }
        return items;
    }
    async detail(scope: AuditScope) {
        const client = await this.pool.connect(), db = drizzle({ client });
        try {
            await client.query('BEGIN READ ONLY');
            const rows = scope.kind === 'account'
                ? numericRows(await db.execute(sql`SELECT id,name,role,parent_id,disabled FROM platform.accounts WHERE id=${scope.id}`))
                : numericRows(await db.execute(sql`SELECT id,dealer_id,app_id,name,overrides,disabled,expires_at,request_quota,concurrency,assignment_version,legacy FROM platform.devices WHERE id=${scope.id}`));
            const row = rows[0];
            if (row) {
                if (scope.kind === 'account') row.plan = numericRows(await db.execute(sql`SELECT * FROM platform.dealer_plans WHERE dealer_id=${scope.id}`))[0] ?? null;
                else {
                    row.keys = numericRows(await db.execute(sql`SELECT id,expires_at,revoked FROM platform.device_keys WHERE device_id=${scope.id} ORDER BY id`));
                    row.deleted = (await db.execute(sql`SELECT 1 FROM platform.device_deletions WHERE device_id=${scope.id}`)).rows.length > 0;
                }
            }
            await client.query('COMMIT'); return row;
        } catch (error) { await client.query('ROLLBACK'); throw error; }
        finally { client.release(); }
    }
}

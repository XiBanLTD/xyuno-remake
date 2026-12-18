import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Database } from '../database.js';
import type { Announcement, AnnouncementOperation, AnnouncementRepository } from '../../business/ports/announcements.js';
// Status is derived from the stored document; list and counts share the same expression.
const statusCase = (now: string) => sql`CASE
                        WHEN document->'published'='null'::jsonb THEN 'draft'
                        WHEN NOT (document->>'online')::boolean THEN 'offline'
                        WHEN document->'published'->>'expires_at' IS NOT NULL
                            AND document->'published'->>'expires_at'<=${now} THEN 'expired'
                        ELSE 'published' END`;
const matches = (q: string) => sql`position(lower(${q}) in lower((document->>'title')||chr(10)||(document->>'content')))>0`;
export class PgAnnouncementRepository implements AnnouncementRepository {
    constructor(private readonly database: Database) { }
    transaction<T>(tenant: string | null, write: boolean, run: Parameters<AnnouncementRepository['transaction']>[2]): Promise<T> {
        return this.database.transaction(async (client) => {
            const db = drizzle({ client });
            if (write)
                await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext('business_announcement.write'))`);
            return await run({
                list: async (tenant, query) => {
                    const status = statusCase(query.now);
                    const where = sql`(${tenant}::text IS NULL OR tenant_id=${tenant})
                        AND (${query.status}='all' OR ${status}=${query.status})
                        AND ${matches(query.q)}`;
                    const total = Number((await db.execute(sql`SELECT count(*) AS n FROM product_announcements WHERE ${where}`)).rows[0]!.n);
                    const order = query.client ? sql`document->'published'->>'published_at' DESC,id` : sql`document->>'updated_at' DESC,id`;
                    const items = (await db.execute(sql`SELECT document FROM product_announcements WHERE ${where} ORDER BY ${order} LIMIT ${query.page_size} OFFSET ${(query.page - 1) * query.page_size}`)).rows.map(row => row.document as Announcement);
                    return { items, total };
                },
                counts: async (tenant, query) => {
                    const status = statusCase(query.now);
                    const row = (await db.execute(sql`SELECT count(*)::int AS all,
                        count(*) FILTER (WHERE ${status}='draft')::int AS draft,
                        count(*) FILTER (WHERE ${status}='published')::int AS published,
                        count(*) FILTER (WHERE ${status}='offline')::int AS offline,
                        count(*) FILTER (WHERE ${status}='expired')::int AS expired
                        FROM product_announcements WHERE (${tenant}::text IS NULL OR tenant_id=${tenant}) AND ${matches(query.q)}`)).rows[0]!;
                    return { all: Number(row.all), draft: Number(row.draft), published: Number(row.published), offline: Number(row.offline), expired: Number(row.expired) };
                },
                dueSchedules: async (now, limit) => (await db.execute(sql`SELECT tenant_id,id FROM product_announcements
                    WHERE document->'schedule'->>'state'='pending' AND document->'schedule'->>'publish_at'<=${now}
                    ORDER BY document->'schedule'->>'publish_at',tenant_id,id LIMIT ${limit}`)).rows as { tenant_id: string; id: string }[],
                get: async (tenant, id) => (await db.execute(sql`SELECT document FROM product_announcements WHERE (${tenant}::text IS NULL OR tenant_id=${tenant}) AND id=${id}`)).rows[0]?.document as Announcement | undefined,
                put: async (row) => {
                    await db.execute(sql`INSERT INTO product_announcements(tenant_id,id,document) VALUES(${row.tenant_id},${row.id},${JSON.stringify(row)}::jsonb) ON CONFLICT(tenant_id,id) DO UPDATE SET document=excluded.document`);
                },
                remove: async (tenant, id) => {
                    await db.execute(sql`DELETE FROM product_announcements WHERE (${tenant}::text IS NULL OR tenant_id=${tenant}) AND id=${id}`);
                },
                operation: async (tenant, actor, key) => (await db.execute(sql`SELECT result FROM product_announcement_operations WHERE tenant_id=${tenant} AND actor_id=${actor} AND operation_id=${key}`)).rows[0]?.result as AnnouncementOperation | undefined,
                saveOperation: async (tenant, actor, key, result) => {
                    await db.execute(sql`INSERT INTO product_announcement_operations(tenant_id,actor_id,operation_id,result) VALUES(${tenant},${actor},${key},${JSON.stringify(result)}::jsonb)`);
                },
                audit: async (tenant, actor, action, row) => {
                    await db.execute(sql`INSERT INTO product_announcement_audit(tenant_id,actor_id,action,announcement_id,revision) VALUES(${tenant},${actor},${action},${row.id},${row.revision})`);
                },
            }) as T;
        }, { readOnlySnapshot: !write });
    }
}

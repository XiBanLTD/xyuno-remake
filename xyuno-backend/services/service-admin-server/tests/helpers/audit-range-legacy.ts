import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import type { AuditAggregate, AuditCursor, AuditRange, AuditRangeItem, AuditRangeRepository } from '../../src/ports/audit.js';

// Reference copy of the PostgreSQL half of PgAndSqliteAuditRangeRepository as it was before the range predicate was split
// (NULLIF(created_at::text,'')::timestamptz on every source). Tests compare the production repository against it field by field.
// Do not edit it to follow production changes: it is the pre-change oracle.
const sources = [
  { table: 'access_audit', owner: 'actor_id', id: sql`'access:' || id::text`, key: sql`'access:' || lpad(id::text,20,'0')`, action: sql`action`, target: sql`target`,
    status: sql`'completed'`, result: sql`jsonb_build_object('message','已完成')` },
  { table: 'sync_jobs', owner: 'actor_id', id: sql`'sync:' || id`, key: sql`'sync:' || id`, action: sql`'sync_' || (target::jsonb->>'action')`,
    target: sql`COALESCE(target::jsonb->>'app_id',target::jsonb->>'app_code',target::jsonb->>'sn','全部应用与设备')`, status: sql`state`, result: sql`jsonb_build_object('message',message)` },
  { table: 'voice_registrations', owner: 'creator_id', id: sql`'voice:' || id`, key: sql`'voice:' || id`, action: sql`'register_voice'`,
    target: sql`name || COALESCE(' · ' || voice_code,'')`, status: sql`state`, result: sql`jsonb_build_object('message',message,'request_id',request_id)` },
  { table: 'voice_deletions', owner: 'creator_id', id: sql`'voice-delete:' || id`, key: sql`'voice-delete:' || id`, action: sql`'delete_voice'`,
    target: sql`voice_code`, status: sql`state`, result: sql`jsonb_build_object('message',message,'request_id',request_id)` },
  { table: 'voice_previews', owner: 'creator_id', id: sql`'voice-preview:' || id`, key: sql`'voice-preview:' || id`, action: sql`'preview_voice'`,
    target: sql`voice_code`, status: sql`state`, result: sql`jsonb_build_object('message',message,'request_id',request_id)` },
];

export class LegacyPgAuditRangeRepository implements AuditRangeRepository {
  constructor(private readonly pool: Pool) {}

  private postgres(actorId: string | undefined, range: AuditRange, details: boolean): SQL {
    const union = sql.join(sources.map(source => sql`
            SELECT ${source.id} AS id, ${source.key} AS sort_key,
                ${sql.identifier(source.owner)} AS actor_id, ${source.action} AS action,
                COALESCE(${source.target},'') AS target, COALESCE(${source.status},'unknown') AS status,
                to_char(NULLIF(created_at::text,'')::timestamptz AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at
                ${details ? sql`, ${source.result} AS result` : sql``}
            FROM platform.${sql.identifier(source.table)}
            WHERE ${actorId === undefined ? sql`TRUE` : sql`${sql.identifier(source.owner)}=${actorId}`}
                AND NULLIF(created_at::text,'')::timestamptz >= ${range.from}::timestamptz
                AND NULLIF(created_at::text,'')::timestamptz < ${range.to}::timestamptz
        `), sql` UNION ALL `);
    return sql`WITH combined AS (${union}), filtered AS (
            SELECT * FROM combined WHERE TRUE
            ${range.statuses ? sql`AND status = ANY(string_to_array(${range.statuses.join(',')}, ','))` : sql``}
            ${range.status === undefined ? sql`` : sql`AND status=${range.status}`}
            ${range.target === undefined ? sql`` : sql`AND target=${range.target}`}
            ${range.q ? sql`AND position(lower(${range.q}) in lower(concat_ws(' ',id,actor_id,action,target,status)))>0` : sql``}
        )`;
  }

  async aggregate(actorId: string | undefined, range: AuditRange): Promise<AuditAggregate[]> {
    const db = drizzle({ client: this.pool });
    const rows = (await db.execute(sql`${this.postgres(actorId, range, false)}
            SELECT CASE WHEN grouping(target)=1 THEN 'day' ELSE 'target' END AS kind,
                (created_at::timestamptz AT TIME ZONE 'Asia/Shanghai')::date::text AS day,
                status,target,count(*) AS count FROM filtered
            GROUP BY GROUPING SETS (((created_at::timestamptz AT TIME ZONE 'Asia/Shanghai')::date::text,status),(target))
        `)).rows;
    return rows.map(row => ({ ...row, count: Number(row.count) })) as AuditAggregate[];
  }

  async page(actorId: string | undefined, range: AuditRange, cursor: AuditCursor | undefined, limit: number): Promise<AuditRangeItem[]> {
    const field = range.order?.field ?? 'created_at';
    const direction = range.order?.direction === 'asc' ? 'ASC' : 'DESC';
    const comparison = direction === 'ASC' ? '>' : '<';
    const pgKey = sql`coalesce(${sql.identifier(field)},'') COLLATE "C"`;
    const db = drizzle({ client: this.pool });
    return (await db.execute(sql`${this.postgres(actorId, range, true)} SELECT * FROM filtered
            ${cursor ? sql`WHERE (${pgKey},sort_key COLLATE "C") ${sql.raw(comparison)} (${cursor.value ?? cursor.created_at},${cursor.sort_key})` : sql``}
            ORDER BY ${pgKey} ${sql.raw(direction)},sort_key COLLATE "C" ${sql.raw(direction)} LIMIT ${limit}`)).rows as unknown as AuditRangeItem[];
  }
}

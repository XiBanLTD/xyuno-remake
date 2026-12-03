import { sql, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import type { InspectionSqlite } from "./database-inspection-repository.js";
import { platformAuditSources, type PlatformAuditSource } from '../ports/audit.js';
import type {
  AuditRange,
  AuditRangeRepository,
  AuditAggregate,
  AuditCursor,
  AuditRangeItem,
} from "../ports/audit.js";

// Each source keeps the same actor visibility as the existing audit feed.
const sources = [
  {
    table: "access_audit",
    owner: "actor_id",
    id: sql`'access:' || id::text`,
    key: sql`'access:' || lpad(id::text,20,'0')`,
    action: sql`action`,
    target: sql`target`,
    status: sql`'completed'`,
    result: sql`jsonb_build_object('message','已完成')`,
  },
  {
    table: "sync_jobs",
    owner: "actor_id",
    id: sql`'sync:' || id`,
    key: sql`'sync:' || id`,
    action: sql`'sync_' || (target::jsonb->>'action')`,
    target: sql`COALESCE(target::jsonb->>'app_id',target::jsonb->>'app_code',target::jsonb->>'sn','全部应用与设备')`,
    status: sql`state`,
    result: sql`jsonb_build_object('message',message)`,
  },
  {
    table: "voice_registrations",
    owner: "creator_id",
    id: sql`'voice:' || id`,
    key: sql`'voice:' || id`,
    action: sql`'register_voice'`,
    target: sql`name || COALESCE(' · ' || voice_code,'')`,
    status: sql`state`,
    result: sql`jsonb_build_object('message',message,'request_id',request_id)`,
  },
  {
    table: "voice_deletions",
    owner: "creator_id",
    id: sql`'voice-delete:' || id`,
    key: sql`'voice-delete:' || id`,
    action: sql`'delete_voice'`,
    target: sql`voice_code`,
    status: sql`state`,
    result: sql`jsonb_build_object('message',message,'request_id',request_id)`,
  },
  {
    table: "voice_previews",
    owner: "creator_id",
    id: sql`'voice-preview:' || id`,
    key: sql`'voice-preview:' || id`,
    action: sql`'preview_voice'`,
    target: sql`voice_code`,
    status: sql`state`,
    result: sql`jsonb_build_object('message',message,'request_id',request_id)`,
  },
];

export class PgAndSqliteAuditRangeRepository implements AuditRangeRepository {
  constructor(
    private readonly pool: Pool,
    private readonly upstream?: InspectionSqlite,
    private readonly platformSources: readonly PlatformAuditSource[] = platformAuditSources,
  ) {}

  private postgres(
    actorId: string | undefined,
    range: AuditRange,
    details: boolean,
  ): SQL {
    const union = sql.join(
      sources.filter(source => this.platformSources.includes(source.table as PlatformAuditSource)).map(
        (source) => sql`
            SELECT ${source.id} AS id, ${source.key} AS sort_key,
                ${sql.identifier(source.owner)} AS actor_id, ${source.action} AS action,
                COALESCE(${source.target},'') AS target, COALESCE(${source.status},'unknown') AS status,
                to_char(NULLIF(created_at::text,'')::timestamptz AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at
                ${details ? sql`, ${source.result} AS result` : sql``}
            FROM platform.${sql.identifier(source.table)}
            WHERE ${actorId === undefined ? sql`TRUE` : sql`${sql.identifier(source.owner)}=${actorId}`}
                AND NULLIF(created_at::text,'')::timestamptz >= ${range.from}::timestamptz
                AND NULLIF(created_at::text,'')::timestamptz < ${range.to}::timestamptz
        `,
      ),
      sql` UNION ALL `,
    );
    return sql`WITH combined AS (${union}), filtered AS (
            SELECT * FROM combined WHERE TRUE
            ${range.statuses ? sql`AND status = ANY(string_to_array(${range.statuses.join(',')}, ','))` : sql``}
            ${range.status === undefined ? sql`` : sql`AND status=${range.status}`}
            ${range.target === undefined ? sql`` : sql`AND target=${range.target}`}
            ${range.q ? sql`AND position(lower(${range.q}) in lower(concat_ws(' ',id,actor_id,action,target,status)))>0` : sql``}
        )`;
  }

  private sqlite(actorId: string | undefined, range: AuditRange) {
    const bindings: (string | number)[] = [range.from, range.to];
    const conditions = ["created_at >= ?", "created_at < ?"];
    if (actorId !== undefined) {
      conditions.push("actor_id=?");
      bindings.push(actorId);
    }
    if (range.statuses) {
      conditions.push('status IN (' + range.statuses.map(() => '?').join(',') + ')');
      bindings.push(...range.statuses);
    }
    if (range.status !== undefined) {
      conditions.push("status=?");
      bindings.push(range.status);
    }
    if (range.target !== undefined) {
      conditions.push("target=?");
      bindings.push(range.target);
    }
    if (range.q) {
      conditions.push(
        "instr(lower(id || ' ' || actor_id || ' ' || action || ' ' || target || ' ' || status),lower(?))>0",
      );
      bindings.push(range.q);
    }
    const cte = `WITH combined AS (
            SELECT id AS operation_id, 'operation:' || id AS id, 'operation:' || id AS sort_key,
                actor_id, action, trim(coalesce(app_code,'') || ' ' || sn) AS target,
                COALESCE(status,'unknown') AS status,
                strftime('%Y-%m-%dT%H:%M:%fZ',created_at) AS created_at
            FROM operations
        ), filtered AS (SELECT * FROM combined WHERE ${conditions.join(" AND ")})`;
    return { cte, bindings };
  }

  async aggregate(
    actorId: string | undefined,
    range: AuditRange,
  ): Promise<AuditAggregate[]> {
    const query = this.sqlite(actorId, range);
    const local = this.upstream
      ? this.upstream
      .query(
        `${query.cte}
            SELECT 'day' AS kind,date(created_at,'+8 hours') AS day,status,NULL AS target,count(*) AS count FROM filtered GROUP BY day,status
            UNION ALL SELECT 'target',NULL,NULL,target,count(*) FROM filtered GROUP BY target`,
      )
      .all(...query.bindings) : [];
    const db = drizzle({ client: this.pool });
    const remote = (
      await db.execute(sql`${this.postgres(actorId, range, false)}
            SELECT CASE WHEN grouping(target)=1 THEN 'day' ELSE 'target' END AS kind,
                (created_at::timestamptz AT TIME ZONE 'Asia/Shanghai')::date::text AS day,
                status,target,count(*) AS count FROM filtered
            GROUP BY GROUPING SETS (((created_at::timestamptz AT TIME ZONE 'Asia/Shanghai')::date::text,status),(target))
        `)
    ).rows;
    return [...local, ...remote].map((row) => ({
      ...row,
      count: Number(row.count),
    })) as AuditAggregate[];
  }

  async page(
    actorId: string | undefined,
    range: AuditRange,
    cursor: AuditCursor | undefined,
    limit: number,
  ): Promise<AuditRangeItem[]> {
    const query = this.sqlite(actorId, range);
    const field = range.order?.field ?? 'created_at';
    const expression = "coalesce(" + field + ",'')";
    const direction = range.order?.direction === 'asc' ? 'ASC' : 'DESC';
    const comparison = direction === 'ASC' ? '>' : '<';
    const condition = cursor ? `WHERE (${expression},sort_key) ${comparison} (?,?)` : "";
    const pgKey = sql`coalesce(${sql.identifier(field)},'') COLLATE "C"`;
    const local = this.upstream
      ? this.upstream
      .query(
        `${query.cte}, page AS MATERIALIZED (
            SELECT * FROM filtered ${condition} ORDER BY ${expression} ${direction},sort_key ${direction} LIMIT ?
        ) SELECT page.id,page.sort_key,page.actor_id,page.action,page.target,page.status,page.created_at,
            json_object('message',json_extract(operations.result,'$.message'),'request_id',json_extract(operations.result,'$.request_id'),'code',json_extract(operations.result,'$.code')) AS result
          FROM page JOIN operations ON operations.id=page.operation_id
          ORDER BY coalesce(page.${field},'') ${direction},page.sort_key ${direction}`,
      )
      .all(
        ...query.bindings,
        ...(cursor ? [cursor.value ?? cursor.created_at, cursor.sort_key] : []),
        limit,
      )
      .map((row) => ({ ...row, result: JSON.parse(String(row.result)) })) : [];
    const db = drizzle({ client: this.pool });
    const remote = (
      await db.execute(sql`${this.postgres(actorId, range, true)} SELECT * FROM filtered
            ${cursor ? sql`WHERE (${pgKey},sort_key COLLATE "C") ${sql.raw(comparison)} (${cursor.value ?? cursor.created_at},${cursor.sort_key})` : sql``}
            ORDER BY ${pgKey} ${sql.raw(direction)},sort_key COLLATE "C" ${sql.raw(direction)} LIMIT ${limit}`)
    ).rows;
    return [...local, ...remote] as AuditRangeItem[];
  }
}

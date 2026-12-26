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

// The canonical shape of platform.*.created_at: real wall-clock UTC seconds, 'T' and 'Z'. It must stay byte-identical to the predicate
// of the partial indexes in migrations/010-platform-audit-time-indexes.sql, which PostgreSQL only uses when the query repeats it.
export const CANONICAL_CREATED_AT = '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]Z$';

// aggregate() reads a range longer than this with the original predicate (NULLIF(created_at::text,'')::timestamptz on every row) instead of the canonical/other
// split. The split pays off by letting the partial indexes skip the rows outside the range, but it also tests every row it keeps against the canonical regex
// (about 0.9 µs a row against about 0.4 µs for the cast). A range this long covers most of the audit history, so the indexes skip little and the regex is
// paid on nearly every row: with 534,000 rows in 366 days the super administrator's summary took about 1.0 s on the split predicate and 0.4-0.6 s on the
// original one (docs/PAGINATION_EXPLAIN_BASELINE_20261225.md, PG9). Up to this length the split predicate stays: it is 2.5 to 100 times faster. The span is
// to - from as sent (as_of may cut a range short), and a range of exactly this length still uses the split predicate. page() is not affected: its canonical
// branches are cut to the first rows of each source, so it never reads the whole range.
// Consequence for text that is not a date: the original predicate converts every row, so a canonical-shaped text that is no date (2026-02-30T00:00:00Z)
// fails the aggregate of a range longer than this wherever the row is, exactly as it did before the split; up to this length it fails only inside the range.
export const ORIGINAL_PREDICATE_MIN_SPAN_MS = 31 * 86400000;

// The canonical text of the first whole second at or after an ISO instant: 2026-11-18T10:00:30.500Z -> 2026-11-18T10:00:31Z.
function canonicalCeiling(instant: string) {
  return new Date(Math.ceil(Date.parse(instant) / 1000) * 1000).toISOString().slice(0, 19) + 'Z';
}

// What the list statement needs of the first page rows of each source: the order and the exact cursor, so a source branch can stop after `limit` rows.
interface PageWindow {
  limit: number;
  direction: 'ASC' | 'DESC';
  // second: the cursor's created_at as canonical text (2026-11-18T10:00:30Z); whole: its milliseconds are .000.
  cursor?: { second: string; whole: boolean; sortKey: string };
}
const cursorInstant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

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
    window?: PageWindow,
    original = false,
  ): SQL {
    // created_at is TEXT written by the Python control plane and the PG default as 'YYYY-MM-DDTHH:MM:SSZ', but any text may be there.
    // Each source is read in two branches that together select exactly the rows whose created_at, read as a timestamptz, lies in [from,to):
    //  - canonical texts: fixed-width UTC seconds sort like the instants they denote, so the range is a byte comparison that the partial
    //    indexes of migration 010 serve. The bounds are rounded up to whole seconds: for a whole-second value v and any instant t,
    //    v >= t <=> v >= ceil(t) and v < t <=> v < ceil(t), so a bound with milliseconds (as_of) is compared correctly;
    //  - every other non-empty text keeps the original timestamptz predicate. The CASE keeps canonical texts away from the cast, so a text that
    //    only looks like a date but is not one (2026-02-30T00:00:00Z) is an error only when it falls inside the range and is read; the
    //    original predicate failed the whole request for such a row wherever it was.
    const owner = (source: (typeof sources)[number]) =>
      actorId === undefined ? sql`TRUE` : sql`${sql.identifier(source.owner)}=${actorId}`;
    const canonical = sql.raw(`'${CANONICAL_CREATED_AT}'`);
    const instant = sql`NULLIF(created_at::text,'')::timestamptz`;
    const columns = (source: (typeof sources)[number]) => sql`
            SELECT ${source.id} AS id, ${source.key} AS sort_key,
                ${sql.identifier(source.owner)} AS actor_id, ${source.action} AS action,
                COALESCE(${source.target},'') AS target, COALESCE(${source.status},'unknown') AS status,
                to_char(${instant} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at
                ${details ? sql`, ${source.result} AS result` : sql``}
            FROM platform.${sql.identifier(source.table)}`;
    // A list page needs only the first `limit` rows of the merged order, and a row of that page is among the first `limit` rows of its own source in the
    // same order. So with a window each canonical branch is cut to its first `limit` rows, as the list already does per store (PostgreSQL and SQLite each
    // return `limit` rows and the service merges them). Within a canonical branch the output created_at is left(created_at,19) || '.000Z', which sorts like
    // created_at as bytes, and the sort key is a per-source expression, so the branch order is the order of the outer statement. The other-format branch is
    // not cut. The cursor condition has to hold inside the cut, or rows that the outer condition rejects would take its places; it is the outer
    // condition (output created_at, sort_key) <|> (cursor.created_at, cursor.sort_key) with the output rewritten in the text, which is exact for a cursor that
    // has the shape of an output created_at, and `window` is only given for those.
    const text = sql`created_at COLLATE "C"`;
    const cut = (source: (typeof sources)[number], branch: SQL) => {
      if (!window) return branch;
      const key = sql`(${source.key}) COLLATE "C"`, direction = sql.raw(window.direction);
      const { cursor } = window;
      const after = !cursor ? sql`` : window.direction === 'DESC'
        ? cursor.whole
          ? sql`AND ${text} <= ${cursor.second} AND (${text} < ${cursor.second} OR ${key} < ${cursor.sortKey})`
          : sql`AND ${text} <= ${cursor.second}`
        : cursor.whole
          ? sql`AND ${text} >= ${cursor.second} AND (${text} > ${cursor.second} OR ${key} > ${cursor.sortKey})`
          : sql`AND ${text} > ${cursor.second}`;
      return sql`(${branch} ${after} ORDER BY ${text} ${direction}, ${key} ${direction} LIMIT ${window.limit})`;
    };
    // `original`: the predicate as it was before the split, one branch per source (see ORIGINAL_PREDICATE_MIN_SPAN_MS).
    const union = sql.join(
      sources.filter(source => this.platformSources.includes(source.table as PlatformAuditSource)).flatMap(
        (source) => original ? [sql`${columns(source)}
            WHERE ${owner(source)}
                AND ${instant} >= ${range.from}::timestamptz
                AND ${instant} < ${range.to}::timestamptz`] : [
          cut(source, sql`${columns(source)}
            WHERE ${owner(source)}
                AND created_at ~ ${canonical}
                AND created_at COLLATE "C" >= ${canonicalCeiling(range.from)}
                AND created_at COLLATE "C" < ${canonicalCeiling(range.to)}`),
          sql`${columns(source)}
            WHERE ${owner(source)}
                AND created_at <> '' AND created_at !~ ${canonical}
                AND (CASE WHEN created_at <> '' AND created_at !~ ${canonical}
                    THEN ${instant} >= ${range.from}::timestamptz AND ${instant} < ${range.to}::timestamptz END)
        `,
        ],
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
    const remote = await this.postgresAggregate(
      actorId,
      range,
      Date.parse(range.to) - Date.parse(range.from) > ORIGINAL_PREDICATE_MIN_SPAN_MS,
    );
    return [...local, ...remote].map((row) => ({
      ...row,
      count: Number(row.count),
    })) as AuditAggregate[];
  }

  // The PostgreSQL half of aggregate() with the predicate chosen by the caller; tests run both on the same data.
  private async postgresAggregate(actorId: string | undefined, range: AuditRange, original: boolean) {
    const db = drizzle({ client: this.pool });
    return (
      await db.execute(sql`${this.postgres(actorId, range, false, undefined, original)}
            SELECT CASE WHEN grouping(target)=1 THEN 'day' ELSE 'target' END AS kind,
                (created_at::timestamptz AT TIME ZONE 'Asia/Shanghai')::date::text AS day,
                status,target,count(*) AS count FROM filtered
            GROUP BY GROUPING SETS (((created_at::timestamptz AT TIME ZONE 'Asia/Shanghai')::date::text,status),(target))
        `)
    ).rows;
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
    // Only the unfiltered list in created_at order, with a cursor of the shape the service issues, is cut per source (see postgres()).
    const compared = cursor?.value ?? cursor?.created_at;
    const window: PageWindow | undefined = !range.statuses && range.status === undefined && range.target === undefined && !range.q && field === 'created_at' &&
      (!cursor || cursorInstant.test(compared!))
      ? { limit, direction, ...(cursor && { cursor: { second: compared!.slice(0, 19) + 'Z', whole: compared!.endsWith('.000Z'), sortKey: cursor.sort_key } }) }
      : undefined;
    const db = drizzle({ client: this.pool });
    const remote = (
      await db.execute(sql`${this.postgres(actorId, range, true, window)} SELECT * FROM filtered
            ${cursor ? sql`WHERE (${pgKey},sort_key COLLATE "C") ${sql.raw(comparison)} (${cursor.value ?? cursor.created_at},${cursor.sort_key})` : sql``}
            ORDER BY ${pgKey} ${sql.raw(direction)},sort_key COLLATE "C" ${sql.raw(direction)} LIMIT ${limit}`)
    ).rows;
    return [...local, ...remote] as AuditRangeItem[];
  }
}

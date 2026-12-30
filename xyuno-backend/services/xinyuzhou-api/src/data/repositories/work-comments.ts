import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { Database, databaseError } from '../database.js';
import { pgResult } from '../pg-results.js';
import type { VisibleComment, WorkCommentPage, WorkCommentRow, WorkCommentsRepository } from '../../business/ports/work-comments.js';
const statement = (source: string, values: readonly unknown[] = []) => sql.join(source.split(/(\$\d+)/g).map(part => /^\$\d+$/.test(part) ? sql`${sql.param(values[Number(part.slice(1)) - 1])}` : sql.raw(part)), sql.raw(''));
type Connection = Database | PoolClient;
async function run<T extends Record<string, unknown>>(connection: Connection, query: SQL) {
    if (connection instanceof Database) {
        const client = await connection.connect();
        try { return pgResult(await drizzle({ client }).execute<T>(query)); }
        catch (error) { throw databaseError(error, 'query'); }
        finally { client.release(); }
    }
    return pgResult(await drizzle({ client: connection }).execute<T>(query));
}
/**
 * The comments a viewer can see on one work. `$1` is the work, `$2` the viewer; the column list is fixed SQL, never request data.
 * A deleted, hidden or blocked main comment takes its replies out with it, without touching the reply rows.
 */
export const visibleWorkComments = (work: string, viewer: string, columns: string) => `WITH eligible AS (
  SELECT ${columns}
  FROM product_comments x JOIN accounts a ON a.id=x.account_id AND a.product_status='active'
  WHERE x.target_type='publication' AND x.target_id=${work} AND x.status='active'
    AND NOT EXISTS(SELECT 1 FROM product_relations b WHERE b.kind='block'
      AND ((b.account_id=${viewer} AND b.target_id=x.account_id) OR (b.target_id=${viewer} AND b.account_id=x.account_id)))
), visible AS (
  SELECT x.* FROM eligible x WHERE x.parent_id IS NULL OR EXISTS(
    SELECT 1 FROM eligible root WHERE root.id=x.parent_id AND root.parent_id IS NULL)
)`;
const visible = (columns: string) => visibleWorkComments('$1', '$2', columns);
/** The number a work shows: visible main comments and replies for this viewer. `work` and `viewer` are SQL expressions, never request data. */
export const workCommentCount = (work: string, viewer: string) => `(${visibleWorkComments(work, viewer, 'x.id,x.parent_id')} SELECT count(*)::integer FROM visible)`;
const listed = `x.*,coalesce(nullif(a.display->>'name',''),'读者') AS nickname,a.display->>'avatar' AS avatar`;
const columns = `x.id AS comment_id,x.text AS body,x.nickname AS author_name`;
export class PgWorkCommentsRepository implements WorkCommentsRepository {
    constructor(private readonly connection: Connection) { }
    private async rows<T extends Record<string, unknown>>(source: string, values: readonly unknown[]) { return (await run<T>(this.connection, statement(source, values))).rows as unknown as T[]; }
    async total(work: string, viewer: string) {
        return (await this.rows<{ n: number }>(`${visible('x.id,x.parent_id')} SELECT count(*)::int AS n FROM visible`, [work, viewer]))[0].n;
    }
    page(input: WorkCommentPage) {
        return this.rows<WorkCommentRow>(`${visible(listed)}
    SELECT x.id,${columns},x.account_id,x.text,x.mentions,x.status,x.parent_id,x.created_at,
      to_char(x.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at,x.nickname,x.avatar,
      x.account_id=$3 AS is_author,x.account_id=$2 AS can_delete,
      EXISTS(SELECT 1 FROM product_creators cr WHERE cr.account_id=x.account_id AND cr.status='approved') AS is_creator,
      (SELECT coalesce(json_agg(json_build_object('id',b.id,'name',b.name,'color',b.color,'icon',b.icon) ORDER BY g.slot),'[]'::json)
        FROM product_badge_grants g JOIN product_badges b ON b.id=g.badge_id WHERE g.account_id=x.account_id AND g.slot IS NOT NULL) AS badges,
      (SELECT count(*)::int FROM visible v WHERE v.parent_id=x.id) AS replies,
      (SELECT count(*)::int FROM product_comment_likes l WHERE l.comment_id=x.id) AS like_count,
      EXISTS(SELECT 1 FROM product_comment_likes l WHERE l.comment_id=x.id AND l.account_id=$2) AS liked,
      (SELECT v.nickname FROM visible v WHERE v.account_id=x.mentions->>0 LIMIT 1) AS mentioned_nickname,
      CASE WHEN root.id IS NOT NULL THEN jsonb_build_object('comment_id',root.id,'nickname',root.nickname,
        'body',left(root.text,100),'truncated',length(root.text)>100) END AS parent_excerpt
    FROM visible x LEFT JOIN visible root ON x.parent_id=root.id
    WHERE CASE WHEN $4::text IS NOT NULL THEN x.id=$4 ELSE x.parent_id IS NOT DISTINCT FROM $5::text END
      AND ($6::timestamptz IS NULL OR (x.created_at,x.id)<($6::timestamptz,$7::text))
    ORDER BY x.created_at DESC,x.id DESC LIMIT $8`,
            [input.work, input.viewer, input.author, input.focus, input.parent, input.after?.at ?? null, input.after?.id ?? null, input.limit]);
    }
    async lockVisible(work: string, viewer: string, id: string) {
        return (await this.rows<VisibleComment>(`${visible('x.id,x.parent_id')}
    SELECT x.id,x.account_id,x.parent_id FROM product_comments x JOIN visible v ON x.id=v.id WHERE x.id=$3 AND x.status='active' FOR UPDATE OF x`, [work, viewer, id]))[0];
    }
    async commented(work: string, viewer: string, account: string) {
        return (await this.rows(`${visible('x.id,x.parent_id,x.account_id')} SELECT 1 FROM visible WHERE account_id=$3 LIMIT 1`, [work, viewer, account])).length > 0;
    }
    async insert(row: { id: string; account: string; work: string; text: string; mentions: string; parent: string | null }) {
        return (await this.rows<WorkCommentRow>(`INSERT INTO product_comments(id,account_id,target_type,target_id,text,mentions,parent_id)
      VALUES($1,$2,'publication',$3,$4,$5::jsonb,$6) RETURNING *,id AS comment_id,text AS body`, [row.id, row.account, row.work, row.text, row.mentions, row.parent]))[0];
    }
    async erase(id: string) { await this.rows("UPDATE product_comments SET status='deleted' WHERE id=$1", [id]); }
    async like(id: string, account: string) {
        return (await this.rows('INSERT INTO product_comment_likes(comment_id,account_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING comment_id', [id, account])).length > 0;
    }
    async unlike(id: string, account: string) {
        return (await this.rows('DELETE FROM product_comment_likes WHERE comment_id=$1 AND account_id=$2 RETURNING comment_id', [id, account])).length > 0;
    }
    async likeCount(id: string) { return (await this.rows<{ n: number }>('SELECT count(*)::int AS n FROM product_comment_likes WHERE comment_id=$1', [id]))[0].n; }
}

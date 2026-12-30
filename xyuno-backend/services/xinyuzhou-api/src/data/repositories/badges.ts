import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { Database, databaseError } from '../database.js';
import { pgResult } from '../pg-results.js';
import type { BadgeListRow, BadgeRepository, BadgeRow, BadgeTarget, HeldBadge } from '../../business/ports/badges.js';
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
const columns = 'b.id,b.tenant_id,b.name,b.icon,b.color,b.revision,b.created_by,b.created_at::text AS created_at';
export class PgBadgeRepository implements BadgeRepository {
    constructor(private readonly connection: Connection) { }
    private async rows<T extends Record<string, unknown>>(source: string, values: readonly unknown[] = []) { return (await run<T>(this.connection, statement(source, values))).rows as unknown as T[]; }
    held(account: string) {
        return this.rows<HeldBadge>(`SELECT b.id,b.name,b.icon,b.color,g.slot FROM product_badge_grants g JOIN product_badges b ON b.id=g.badge_id
      WHERE g.account_id=$1 ORDER BY g.slot NULLS LAST,b.name,b.id`, [account]);
    }
    async wear(account: string, ids: string[]) {
        await this.rows('SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [account]);
        await this.rows('UPDATE product_badge_grants SET slot=NULL WHERE account_id=$1 AND slot IS NOT NULL', [account]);
        return (await this.rows(`UPDATE product_badge_grants SET slot=array_position($2::text[],badge_id)::smallint WHERE account_id=$1 AND badge_id=ANY($2::text[]) RETURNING badge_id`,
            [account, `{${ids.map(id => '"' + id.replace(/(["\\])/g, '\\$1') + '"').join(',')}}`])).length;
    }
    list(tenant: string | null, account: string | null, targetTenant: string | null) {
        return this.rows<BadgeListRow>(`SELECT ${columns},g.account_id IS NOT NULL AS owned,(SELECT count(*)::int FROM product_badge_grants WHERE badge_id=b.id) AS holders
      FROM product_badges b LEFT JOIN product_badge_grants g ON g.badge_id=b.id AND g.account_id=$2
      WHERE b.id<>'system_creator' AND ($1::text IS NULL OR b.tenant_id=$1)
        AND ($3::text IS NULL OR b.tenant_id IS NULL OR b.tenant_id=$3) ORDER BY b.name,b.id`, [tenant, account, targetTenant]);
    }
    async target(account: string, tenant: string | null, lock: boolean) {
        return (await this.rows<BadgeTarget>(`SELECT id,tenant_id,display->>'name' AS name FROM accounts WHERE id=$1 AND ($2::text IS NULL OR tenant_id=$2)${lock ? ' FOR UPDATE' : ''}`, [account, tenant]))[0];
    }
    async lockBadge(id: string, tenant: string | null) {
        return (await this.rows<BadgeRow>(`SELECT ${columns} FROM product_badges b WHERE b.id=$1 AND ($2::text IS NULL OR b.tenant_id=$2) FOR UPDATE`, [id, tenant]))[0];
    }
    async lockName(tenant: string | null, name: string) { await this.rows('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`badge-name:${tenant ?? '*'}:${name}`]); }
    async nameTaken(tenant: string | null, name: string, except: string | null) {
        return (await this.rows('SELECT 1 FROM product_badges WHERE tenant_id IS NOT DISTINCT FROM $1 AND name=$2 AND ($3::text IS NULL OR id<>$3) LIMIT 1', [tenant, name, except])).length > 0;
    }
    async insert(badge: { id: string; tenant: string | null; name: string; icon: string; color: string; actor: string }) {
        await this.rows('INSERT INTO product_badges(id,tenant_id,name,icon,color,created_by) VALUES($1,$2,$3,$4,$5,$6)', [badge.id, badge.tenant, badge.name, badge.icon, badge.color, badge.actor]);
    }
    async update(id: string, name: string, icon: string, color: string) { await this.rows('UPDATE product_badges SET name=$2,icon=$3,color=$4,revision=revision+1 WHERE id=$1', [id, name, icon, color]); }
    async remove(id: string) { await this.rows('DELETE FROM product_badges WHERE id=$1', [id]); }
    async grant(account: string, badge: string, actor: string) {
        return (await this.rows('INSERT INTO product_badge_grants(account_id,badge_id,granted_by) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING badge_id', [account, badge, actor])).length > 0;
    }
    async revoke(account: string, badge: string) {
        return (await this.rows('DELETE FROM product_badge_grants WHERE account_id=$1 AND badge_id=$2 RETURNING badge_id', [account, badge])).length > 0;
    }
}

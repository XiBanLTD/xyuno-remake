import * as tables from '../schema/tables.js';
import { withOrm, rowsResult } from '../orm.js';
import { and, eq, inArray, ne } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { AssetRow, AssetRepository } from '../../business/ports/assets.js';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { Database, databaseError } from '../database.js';
import { pgResult } from '../pg-results.js';
function statement(source: string, values: readonly unknown[]): SQL { return sql.join(source.split(/(\$\d+)/g).map(piece => /^\$\d+$/.test(piece) ? sql `${sql.param(values[Number(piece.slice(1)) - 1])}` : sql.raw(piece)), sql.raw('')); }
export class PgAssetRepository implements AssetRepository {
    constructor(private readonly connection: Database | PoolClient) { }
    private query<T>(run: (orm: NodePgDatabase) => Promise<T>): Promise<T> { return withOrm(this.connection, run); }
    private async run<T extends Record<string, unknown>>(query: SQL) { if (this.connection instanceof Database) {
        const client = await this.connection.connect();
        try {
            return pgResult(await drizzle({ client }).execute<T>(query));
        }
        catch (error) {
            throw databaseError(error, 'query');
        }
        finally {
            client.release();
        }
    } return pgResult(await drizzle({ client: this.connection }).execute<T>(query)); }
    async ownerInTenant(id:string,tenant:string) {
        return (await this.run(statement('SELECT id FROM accounts WHERE id=$1 AND tenant_id=$2 FOR SHARE',[id,tenant]))).rowCount===1;
    }
    async privateAccess(id: string, accountId: string) { return this.run<AssetRow>(statement(`SELECT a.* FROM assets a WHERE a.id=$1 AND a.status='ready' AND EXISTS(SELECT 1 FROM asset_references r WHERE r.asset_id=a.id AND r.account_id=$2) FOR UPDATE`, [id, accountId])); }
    async clearReferences(accountId: string, kind: string, resource: string) { return this.query(async orm => orm.delete(tables.assetReferences).where(and(eq(tables.assetReferences.account_id, accountId), eq(tables.assetReferences.kind, kind), eq(tables.assetReferences.resource_id, resource))).execute()); }
    async lockReady(id: string) { return this.query(async orm => rowsResult(await orm.select({ id: tables.assets.id }).from(tables.assets).where(and(eq(tables.assets.id, id), eq(tables.assets.status, 'ready'), sql`${tables.assets.object_key} NOT LIKE '%.wav'`)).for('update'))); }
    async grant(id: string, accountId: string, kind: string, resource: string) { return this.query(async orm => orm.insert(tables.assetReferences).values({ asset_id: id, account_id: accountId, kind, resource_id: resource }).onConflictDoNothing().execute()); }
    async readable(id: string, accountId: string) {
        return this.run<AssetRow>(statement(`SELECT a.* FROM assets a WHERE a.id=$1 AND a.status='ready' AND EXISTS(
      SELECT 1 FROM asset_references r WHERE r.asset_id=a.id AND (r.account_id=$2 OR (r.kind='publication' AND EXISTS
      (SELECT 1 FROM shared_works p WHERE p.id=r.resource_id AND p.visibility IN ('public','unlisted')
        AND p.moderation_status='approved'
        AND EXISTS(SELECT 1 FROM personal_works w WHERE w.id=p.source_work_id)))))`, [id, accountId]));
    }
    async mapped(accountId: string, legacyId: unknown) {
        return this.run<AssetRow>(statement(`SELECT a.* FROM legacy_assets l JOIN assets a ON a.id=l.asset_id
      WHERE l.account_id=$1 AND l.legacy_id=$2 AND a.status='ready' AND EXISTS(SELECT 1 FROM asset_references r WHERE r.asset_id=a.id AND r.account_id=$1)`, [accountId, legacyId]));
    }
    async count(accountId: string) {
        return this.run<{n:number}>(statement(`SELECT count(*)::int AS n FROM assets a WHERE a.account_id=$1 AND a.status<>'deleted'
          AND (EXISTS(SELECT 1 FROM asset_references r WHERE r.asset_id=a.id) OR
               NOT EXISTS(SELECT 1 FROM case_archive_assets r WHERE r.asset_id=a.id))`,[accountId]));
    }
    async create(id: string, accountId: string, key: string, width: number, height: number, bytes: number) { return this.query(async orm => rowsResult(await orm.insert(tables.assets).values({ id, account_id: accountId, object_key: key, status: 'pending', width, height, bytes }).returning())); }
    async status(id: string) { return this.query(async orm => rowsResult(await orm.select({ status: tables.assets.status }).from(tables.assets).where(eq(tables.assets.id, id)))); }
    async ready(id: string) { return this.query(async orm => orm.update(tables.assets).set({ status: 'ready', updated_at: sql`now()` }).where(and(eq(tables.assets.id, id), inArray(tables.assets.status, ['pending', 'ready']))).execute()); }
    async mapLegacy(accountId: string, legacyId: unknown, id: string) { return this.query(async orm => orm.insert(tables.legacyAssets).values({ account_id: accountId, legacy_id: sql`${sql.param(legacyId)}`, asset_id: id }).onConflictDoUpdate({ target: [tables.legacyAssets.account_id, tables.legacyAssets.legacy_id], set: { asset_id: sql`EXCLUDED.asset_id` } }).execute()); }
    async expirePending(id: string, accountId: string) {
        return this.query(async orm => orm.update(tables.assets).set({ status: sql`'deleting'`, updated_at: sql`now()` }).where(sql`${tables.assets.id}=${sql.param([id, accountId][0])} AND ${tables.assets.account_id}=${sql.param([id, accountId][1])} AND ${tables.assets.status}='pending'
          AND NOT EXISTS(SELECT 1 FROM asset_references r WHERE r.asset_id=assets.id)`).execute());
    }
    async removeUpload(accountId: string, id: string) { return this.query(async orm => orm.delete(tables.assetReferences).where(and(eq(tables.assetReferences.account_id, accountId), eq(tables.assetReferences.asset_id, id), eq(tables.assetReferences.kind, 'upload'))).execute()); }
    async referenceCount(id: string) { return this.query(async orm => rowsResult(await orm.select({ n: sql<number>`count(*)::int`.as('n') }).from(tables.assetReferences).where(eq(tables.assetReferences.asset_id, id)))); }
    async deleting(id: string) { return this.query(async orm => orm.update(tables.assets).set({ status: 'deleting', updated_at: sql`now()` }).where(sql`${tables.assets.id}=${id} AND NOT EXISTS(SELECT 1 FROM case_archive_assets r WHERE r.asset_id=assets.id)`).execute()); }
    async collectionCandidates() {
        return this.run<AssetRow>(statement(`SELECT a.* FROM assets a WHERE NOT EXISTS(SELECT 1 FROM case_archive_assets r WHERE r.asset_id=a.id) AND (status='deleting' OR
          (status='ready' AND updated_at<now()-interval '5 minutes' AND NOT EXISTS(SELECT 1 FROM asset_references r WHERE r.asset_id=a.id)))
          ORDER BY updated_at LIMIT 10 FOR UPDATE SKIP LOCKED`, []));
    }
    async referencesExist(id: string) { return this.query(async orm => rowsResult(await orm.select({ '?column?': sql<number>`1` }).from(tables.assetReferences).where(eq(tables.assetReferences.asset_id, id)).limit(1))); }
    async markCollecting(id: string) { return this.query(async orm => orm.update(tables.assets).set({ status: 'deleting' }).where(eq(tables.assets.id, id)).execute()); }
    async deleted(id: string) { return this.query(async orm => orm.update(tables.assets).set({ status: 'deleted', updated_at: sql`now()` }).where(and(eq(tables.assets.id, id), eq(tables.assets.status, 'deleting'))).execute()); }
}

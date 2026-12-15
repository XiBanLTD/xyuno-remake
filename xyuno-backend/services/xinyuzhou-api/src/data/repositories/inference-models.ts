import * as tables from '../schema/tables.js';
import { withOrm, rowsResult } from '../orm.js';
import { asc, desc, getTableColumns } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { Database, databaseError } from '../database.js';
import { pgResult } from '../pg-results.js';
import type { ModelsRepository } from '../../business/ports/inference-repositories.js';
import type { ProviderRow, ModelRoute, ResolvedRoute, Execution } from '../../business/ports/inference.js';
type Empty = Record<string, unknown>;
const statement = (source: string, values: readonly unknown[]): SQL => sql.join(source.split(/(\$\d+)/g).map(part => /^\$\d+$/.test(part) ? sql `${sql.param(values[Number(part.slice(1)) - 1])}` : sql.raw(part)), sql.raw(''));
export class PgModelsRepository implements ModelsRepository {
    constructor(private readonly connection: Database | PoolClient) { }
    private query<T>(run: (orm: NodePgDatabase) => Promise<T>): Promise<T> { return withOrm(this.connection, run); }
    private async run<T extends Record<string, unknown>>(query: SQL) {
        if (this.connection instanceof Database) {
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
        }
        return pgResult(await drizzle({ client: this.connection }).execute<T>(query));
    }
    bindingProviders(ids: string[]) {
        const p = tables.modelProviders;
        return this.query(async orm => await orm.select({id: p.id, revision: p.revision, base_url: p.base_url, credential: p.credential}).from(p).where(sql`${p.enabled} AND ${p.id}=ANY(${sql.param(ids)}::text[])`));
    }
    configurations(_values: [], provider: boolean): Promise<{rows:(ProviderRow|ModelRoute)[];rowCount:number}> {
        if (provider) return this.query(async orm => rowsResult(await orm.select({
            ...getTableColumns(tables.modelProviders),
            concurrency_used: sql<string>`(SELECT count(*) FROM provider_leases l WHERE l.provider_id=${tables.modelProviders.id} AND l.expires_at>clock_timestamp())`,
        }).from(tables.modelProviders).orderBy(asc(tables.modelProviders.id))));
        return this.query(async orm => rowsResult(await orm.select().from(tables.modelRoutes).orderBy(asc(tables.modelRoutes.id))));
    }
    lockConfiguration(values: Parameters<ModelsRepository['lockConfiguration']>[0], provider: boolean): Promise<{rows:(ProviderRow|ModelRoute)[];rowCount:number}> {
        if (provider) return this.query(async orm => rowsResult(await orm.select().from(tables.modelProviders).where(sql`${tables.modelProviders.id}=${sql.param(values[0])}`).for('update')));
        return this.query(async orm => rowsResult(await orm.select().from(tables.modelRoutes).where(sql`${tables.modelRoutes.id}=${sql.param(values[0])}`).for('update')));
    }
    saveProvider(values: Parameters<ModelsRepository['saveProvider']>[0]) {
        return this.query(async orm => rowsResult(await orm.insert(tables.modelProviders).values({ id: values[0], name: values[1], base_url: values[2], credential: values[3], enabled: values[4], concurrency_limit: values[5] }).onConflictDoUpdate({ target: [tables.modelProviders.id], set: { name: values[1], base_url: values[2], credential: values[3], enabled: values[4], concurrency_limit: values[5], revision: sql`model_providers.revision+1` } }).returning()));
    }
    lockModel(values: Parameters<ModelsRepository['lockModel']>[0]) { return this.run<Empty>(statement('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', values)); }
    providerExists(values: Parameters<ModelsRepository['providerExists']>[0]) {
        return this.query(async orm => rowsResult(await orm.select({ id: tables.modelProviders.id }).from(tables.modelProviders).where(sql`${tables.modelProviders.id}=${sql.param(values[0])}`)));
    }
    modelExists(values: Parameters<ModelsRepository['modelExists']>[0]) {
        return this.query(async orm => rowsResult(await orm.select({ id: tables.modelRoutes.id }).from(tables.modelRoutes).where(sql`${tables.modelRoutes.id}=${sql.param(values[0])}`)));
    }
    saveModel(values: Parameters<ModelsRepository['saveModel']>[0]) {
        return this.query(async orm => rowsResult(await orm.insert(tables.modelRoutes).values({ id: values[0], provider_id: values[1], upstream_model: values[2], context_tokens: values[3], output_tokens: values[4], output_parameter: values[5], allowed_tenants: values[6], allowed_configurations: values[7], enabled: values[8] }).onConflictDoUpdate({ target: [tables.modelRoutes.id], set: { provider_id: values[1], upstream_model: values[2], context_tokens: values[3], output_tokens: values[4], output_parameter: values[5], allowed_tenants: values[6], allowed_configurations: values[7], enabled: values[8], revision: sql`model_routes.revision+1` } }).returning()));
    }
    available(values: Parameters<ModelsRepository['available']>[0]) {
        return this.query(async orm => rowsResult(await orm.select({...getTableColumns(alias(tables.modelRoutes,"m")), provider_revision: alias(tables.modelProviders,"p").revision, base_url: alias(tables.modelProviders,"p").base_url}).from(alias(tables.modelRoutes,"m")).innerJoin(alias(tables.modelProviders,"p"), sql`${alias(tables.modelProviders,"p").id}=${alias(tables.modelRoutes,"m").provider_id}`).where(sql`${alias(tables.modelRoutes,"m").enabled} AND ${alias(tables.modelProviders,"p").enabled} AND ${sql.param(values[0])}=ANY(${alias(tables.modelRoutes,"m").allowed_tenants})
      AND (cardinality(${alias(tables.modelRoutes,"m").allowed_configurations})=0 OR ${sql.param(values[1])}=ANY(${alias(tables.modelRoutes,"m").allowed_configurations}))`).orderBy(sql`${alias(tables.modelRoutes,"m").id}`)));
    }
    resolve(values: Parameters<ModelsRepository['resolve']>[0]) {
        return this.query(async orm => rowsResult(await orm.select({ ...getTableColumns(alias(tables.modelRoutes,"m")), base_url: alias(tables.modelProviders,"p").base_url, credential: alias(tables.modelProviders,"p").credential, provider_revision: alias(tables.modelProviders,"p").revision }).from(alias(tables.modelRoutes,"m")).innerJoin(alias(tables.modelProviders,"p"), sql`${alias(tables.modelProviders,"p").id}=${alias(tables.modelRoutes,"m").provider_id}`).where(sql`${alias(tables.modelRoutes,"m").id}=${sql.param(values[0])} AND ${alias(tables.modelRoutes,"m").enabled} AND ${alias(tables.modelProviders,"p").enabled} AND ${sql.param(values[1])}=ANY(${alias(tables.modelRoutes,"m").allowed_tenants})
      AND (cardinality(${alias(tables.modelRoutes,"m").allowed_configurations})=0 OR ${sql.param(values[2])}=ANY(${alias(tables.modelRoutes,"m").allowed_configurations}))`)));
    }
}

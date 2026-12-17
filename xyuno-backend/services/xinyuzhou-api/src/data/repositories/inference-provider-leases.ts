import * as tables from '../schema/tables.js';
import { withOrm, rowsResult } from '../orm.js';
import { asc, desc } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { Database, databaseError } from '../database.js';
import { pgResult } from '../pg-results.js';
import type { ProviderLeasesRepository } from '../../business/ports/inference-repositories.js';
import type { ProviderRow, ModelRoute, ResolvedRoute, Execution } from '../../business/ports/inference.js';
type Empty = Record<string, unknown>;
const statement = (source: string, values: readonly unknown[]): SQL => sql.join(source.split(/(\$\d+)/g).map(part => /^\$\d+$/.test(part) ? sql `${sql.param(values[Number(part.slice(1)) - 1])}` : sql.raw(part)), sql.raw(''));
export class PgProviderLeasesRepository implements ProviderLeasesRepository {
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
    lockProvider(values: Parameters<ProviderLeasesRepository['lockProvider']>[0]) { return this.query(async orm => rowsResult(await orm.select({ enabled: tables.modelProviders.enabled, revision: tables.modelProviders.revision, concurrency_limit: tables.modelProviders.concurrency_limit }).from(tables.modelProviders).where(sql`${tables.modelProviders.id}=${sql.param(values[0])}`).for("update"))); }
    lockExecution(values: Parameters<ProviderLeasesRepository['lockExecution']>[0]) {
        return this.query(async orm => rowsResult(await orm.select({ status: tables.providerExecutions.status }).from(tables.providerExecutions).where(sql`${tables.providerExecutions.account_id}=${sql.param(values[0])} AND ${tables.providerExecutions.request_id}=${sql.param(values[1])}`).for("update")));
    }
    expire(values: Parameters<ProviderLeasesRepository['expire']>[0]) { return this.query(async orm => orm.delete(tables.providerLeases).where(sql`(${tables.providerLeases.provider_id}=${sql.param(values[0])} OR (${tables.providerLeases.account_id}=${sql.param(values[1])} AND ${tables.providerLeases.request_id}=${sql.param(values[2])})) AND ${tables.providerLeases.expires_at}<=clock_timestamp()`).execute()); }
    hasLease(values: Parameters<ProviderLeasesRepository['hasLease']>[0]) { return this.query(async orm => rowsResult(await orm.select({ "?column?": sql<number>`1` }).from(tables.providerLeases).where(sql`${tables.providerLeases.account_id}=${sql.param(values[0])} AND ${tables.providerLeases.request_id}=${sql.param(values[1])}`))); }
    used(values: Parameters<ProviderLeasesRepository['used']>[0]) {
        return this.query(async orm => rowsResult(await orm.select({ n: sql<string>`count(*)`.as("n") }).from(tables.providerLeases).where(sql`${tables.providerLeases.provider_id}=${sql.param(values[0])} AND ${tables.providerLeases.expires_at}>clock_timestamp()`)));
    }
    insert(values: Parameters<ProviderLeasesRepository['insert']>[0]) { return this.query(async orm => orm.insert(tables.providerLeases).values({ account_id: values[0], request_id: values[1], provider_id: values[2], owner: values[3], expires_at: sql`clock_timestamp()+${sql.param(values[4])}*interval '1 millisecond'` }).execute()); }
    renew(values: Parameters<ProviderLeasesRepository['renew']>[0]) {
        return this.query(async orm => rowsResult(await orm.update(tables.providerLeases).set({ expires_at: sql`clock_timestamp()+${sql.param(values[3])}*interval '1 millisecond'` }).where(sql`${tables.providerLeases.account_id}=${sql.param(values[0])} AND ${tables.providerLeases.request_id}=${sql.param(values[1])} AND ${tables.providerLeases.owner}=${sql.param(values[2])} AND ${tables.providerLeases.expires_at}>clock_timestamp()`).returning({ owner: tables.providerLeases.owner })));
    }
    submit(values: Parameters<ProviderLeasesRepository['submit']>[0]) {
        return this.run<{ request_id: string }>(statement(`WITH claimed AS (
            UPDATE provider_executions SET status='submitted' WHERE account_id=$1 AND request_id=$2 AND status='prepared'
            RETURNING account_id,request_id
        ), attributed AS (
            INSERT INTO procurement_calls(user_account,request_id,account_id,model,rate_id)
            SELECT c.account_id,c.request_id,k.account_id,$3,(
                SELECT id FROM procurement_rates WHERE account_id=k.account_id AND model=$3 AND effective_at<=statement_timestamp()
                ORDER BY effective_at DESC,id DESC LIMIT 1)
            FROM claimed c JOIN provider_leases l USING(account_id,request_id)
            JOIN procurement_connections k ON k.provider_id=l.provider_id WHERE $3::text IS NOT NULL
        ) SELECT request_id FROM claimed`, [values[0],values[1],values[2] ?? null]));
    }
    release(values: Parameters<ProviderLeasesRepository['release']>[0]) { return this.query(async orm => orm.delete(tables.providerLeases).where(sql`${tables.providerLeases.account_id}=${sql.param(values[0])} AND ${tables.providerLeases.request_id}=${sql.param(values[1])} AND ${tables.providerLeases.owner}=${sql.param(values[2])}`).execute()); }
    releaseCompleted(values: Parameters<ProviderLeasesRepository['releaseCompleted']>[0]) {
        return this.run<Empty>(statement(`DELETE FROM provider_leases l WHERE account_id=$1 AND request_id=$2
      AND EXISTS(SELECT 1 FROM provider_executions e WHERE e.account_id=l.account_id AND e.request_id=l.request_id AND e.response IS NOT NULL)`, values));
    }
}

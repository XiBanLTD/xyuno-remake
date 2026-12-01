import * as tables from '../schema/tables.js';
import { withOrm, rowsResult } from '../orm.js';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import { Database } from '../database.js';
import type { ProviderExecutionsRepository } from '../../business/ports/inference-repositories.js';
export class PgProviderExecutionsRepository implements ProviderExecutionsRepository {
    constructor(private readonly connection: Database | PoolClient) { }
    private query<T>(run: (orm: NodePgDatabase) => Promise<T>): Promise<T> { return withOrm(this.connection, run); }
    async observeGatewayUsage(...[accountId, requestId, usage]: Parameters<ProviderExecutionsRepository['observeGatewayUsage']>) {
        // Keep one actual response. A later complete response may replace a
        // consistent partial one. Never combine two partial token counts.
        const reported = sql`(seen.reported_fields || excluded.usage)`;
        await this.query(orm => orm.execute(sql`INSERT INTO gateway_token_observations AS seen(account_id,request_id,usage,reported_fields)
            SELECT ${accountId},${requestId},u,u FROM (SELECT ${JSON.stringify(usage)}::jsonb AS u) observation
            ON CONFLICT(account_id,request_id) DO UPDATE SET
              reported_fields=${reported},
              conflicting=seen.conflicting OR ${reported} ? 'invalid_total' OR EXISTS (
                SELECT FROM jsonb_each(excluded.usage) n WHERE seen.reported_fields ? n.key AND seen.reported_fields->n.key <> n.value
              ) OR COALESCE((${reported}->>'prompt_tokens')::numeric + (${reported}->>'completion_tokens')::numeric
                              <> (${reported}->>'total_tokens')::numeric,false),
              usage=CASE WHEN excluded.usage ?& ARRAY['prompt_tokens','completion_tokens']
                    AND NOT seen.usage ?& ARRAY['prompt_tokens','completion_tokens']
                THEN excluded.usage ELSE seen.usage END
            WHERE NOT seen.reported_fields @> excluded.usage
               OR (excluded.usage ?& ARRAY['prompt_tokens','completion_tokens']
                   AND NOT seen.usage ?& ARRAY['prompt_tokens','completion_tokens'])`));
    }
    // Preserve pre-serialized JSON and absent request IDs as pg parameters (undefined becomes NULL).
    prepare(values: Parameters<ProviderExecutionsRepository['prepare']>[0]) {
        return this.query(async orm => orm.insert(tables.providerExecutions).values({ account_id: values[0], request_id: sql`${sql.param(values[1])}`, fingerprint: values[2], route_id: values[3], configuration_id: values[4], reservation: sql`${sql.param(values[5])}`, status: 'prepared' }).onConflictDoNothing().execute());
    }
    execution(values: Parameters<ProviderExecutionsRepository['execution']>[0]) { return this.query(async orm => rowsResult(await orm.select().from(tables.providerExecutions).where(sql`${tables.providerExecutions.account_id}=${sql.param(values[0])} AND ${tables.providerExecutions.request_id}=${sql.param(values[1])}`))); }
    complete(values: Parameters<ProviderExecutionsRepository['complete']>[0]) { return this.query(async orm => orm.update(tables.providerExecutions).set({ status: 'completed' }).where(sql`${tables.providerExecutions.account_id}=${sql.param(values[0])} AND ${tables.providerExecutions.request_id}=${sql.param(values[1])}`).execute()); }
    saveResponse(values: Parameters<ProviderExecutionsRepository['saveResponse']>[0]) { return this.query(async orm => orm.update(tables.providerExecutions).set({ observed_usage: values[3], supplier_request_id: values[4], supplier_response_id: values[5], response: sql`${sql.param(values[2])}` }).where(sql`${tables.providerExecutions.account_id}=${sql.param(values[0])} AND ${tables.providerExecutions.request_id}=${sql.param(values[1])}`).execute()); }
    fail(values: Parameters<ProviderExecutionsRepository['fail']>[0]) { return this.query(async orm => orm.update(tables.providerExecutions).set({ status: 'failed', error_code: values[2], observed_usage: values[3], supplier_request_id: values[4], supplier_response_id: values[5] }).where(sql`${tables.providerExecutions.account_id}=${sql.param(values[0])} AND ${tables.providerExecutions.request_id}=${sql.param(values[1])}`).execute()); }
    exists(values: Parameters<ProviderExecutionsRepository['exists']>[0]) { return this.query(async orm => rowsResult(await orm.select({ "?column?": sql<number>`1` }).from(tables.providerExecutions).where(sql`${tables.providerExecutions.account_id}=${sql.param(values[0])} AND ${tables.providerExecutions.request_id}=${sql.param(values[1])}`))); }
}

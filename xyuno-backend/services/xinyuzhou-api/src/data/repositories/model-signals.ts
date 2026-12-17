import { sql } from 'drizzle-orm';
import { withOrm } from '../orm.js';
import { pgResult } from '../pg-results.js';
import type { Database } from '../database.js';
import type { ModelSignalAggregate, ModelSignalRepository } from '../../business/ports/model-signals.js';
export class PgModelSignalRepository implements ModelSignalRepository {
    constructor(private readonly db: Database, private readonly upstreamFailures: readonly string[]) {}
    aggregate(tenantId: string): Promise<ModelSignalAggregate[]> {
        return withOrm(this.db, async orm => pgResult(await orm.execute<ModelSignalAggregate>(sql`
            SELECT j.input#>>'{conversation,model}' AS model, count(*)::integer AS total,
                count(*) FILTER (WHERE j.status='failed')::integer AS failures,
                count(*) FILTER (WHERE j.status='failed' AND j.error->>'code'='upstream_timeout')::integer AS timeout_count,
                count(*) FILTER (WHERE j.status='failed' AND j.error->>'code'='provider_rate_limited')::integer AS rate_limited_count,
                count(*) FILTER (WHERE j.status='failed' AND j.error->>'code' NOT IN ('upstream_timeout','provider_rate_limited'))::integer AS fault_count
            FROM generation_jobs j JOIN accounts a ON a.id=j.account_id
            WHERE a.tenant_id=${tenantId} AND j.kind='turn' AND j.updated_at >= now()-interval '10 minutes'
              AND (j.status='completed' OR (j.status='failed' AND j.error->>'code'=ANY(${sql.param(this.upstreamFailures)}::text[])))
              AND COALESCE(j.input->>'audio_input','false')='false'
              AND COALESCE(j.input->>'audio_output','false')='false'
            GROUP BY j.input#>>'{conversation,model}'
        `)).rows);
    }
}

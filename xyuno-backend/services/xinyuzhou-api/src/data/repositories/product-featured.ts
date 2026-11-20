import { and, gt, isNull, or, sql } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import { Database } from '../database.js';
import { withOrm } from '../orm.js';
import { publicationPushWeights } from '../schema/tables.js';
import type { FeaturedRepository } from '../../business/ports/product-featured.js';
// Internal fragments only. Callers bind all request values separately.
export function publicationHeatSql(likes: string) { return `(((COALESCE(${likes},0)::numeric+COALESCE(p.read_count,0))*100+COALESCE(p.heat_seed,500))*COALESCE(pw.multiplier_bps,10000)/10000)::integer`; }
export class PgFeaturedRepository implements FeaturedRepository {
    constructor(private readonly connection: Database | PoolClient) { }
    activeWeights(ids: unknown[]) { return withOrm(this.connection,orm=>orm.select({publication_id:publicationPushWeights.publication_id,expires_at:publicationPushWeights.expires_at}).from(publicationPushWeights).where(and(sql`${publicationPushWeights.publication_id}=ANY(${sql.param(ids)}::text[])`,gt(publicationPushWeights.multiplier_bps,10000),or(isNull(publicationPushWeights.expires_at),gt(publicationPushWeights.expires_at,sql`now()`))))); }
}

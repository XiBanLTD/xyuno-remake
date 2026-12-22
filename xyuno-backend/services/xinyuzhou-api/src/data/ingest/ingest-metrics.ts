import type { Database } from '../database.js';
import type { CheckpointChange, MetricValueChange } from '../../shared/ingest-metrics.js';
import type { CheckpointRow, IngestMetricsStore, MetricOutcome, MetricPoint } from '../../business/ports/ingest-metrics.js';
const ns = 'business_archive.';
export class PgIngestMetricsStore implements IngestMetricsStore {
    constructor(private readonly db: Database) {}
    async apply(v: MetricValueChange): Promise<MetricOutcome> {
        const key = [v.metric, v.metric_version, v.tenant_id, v.grain, v.period_start, v.node_id];
        const { rows } = await this.db.query(`INSERT INTO ${ns}metric_values
                (metric,metric_version,tenant_id,grain,period_start,node_id,value,status,fact_watermark,revision)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
            ON CONFLICT (metric,metric_version,tenant_id,grain,period_start,node_id) DO UPDATE SET
                value=EXCLUDED.value,status=EXCLUDED.status,fact_watermark=EXCLUDED.fact_watermark,revision=EXCLUDED.revision,received_at=clock_timestamp()
            WHERE ${ns}metric_values.revision < EXCLUDED.revision RETURNING 1`,
            [...key, v.value, v.status, v.fact_watermark, v.revision.toString()]);
        if (rows.length) return 'accepted';
        const { rows: [current] } = await this.db.query<{ revision: string }>(`SELECT revision::text FROM ${ns}metric_values
            WHERE metric=$1 AND metric_version=$2 AND tenant_id=$3 AND grain=$4 AND period_start=$5 AND node_id=$6`, key);
        return current && current.revision === v.revision.toString() ? 'duplicate' : 'stale';
    }
    /** Caller guarantees the keys in `values` are pairwise distinct; a repeated key would make the one-statement upsert fail. */
    async applyMany(values: MetricValueChange[]): Promise<MetricOutcome[]> {
        if (!values.length) return [];
        const column = <T>(pick: (v: MetricValueChange) => T) => values.map(pick);
        // Same encodings as apply: numeric and bigint travel as text so no precision is lost.
        const params = [column(v => v.metric), column(v => v.metric_version), column(v => v.tenant_id), column(v => v.grain),
            column(v => v.period_start), column(v => v.node_id), column(v => v.value === null ? null : String(v.value)),
            column(v => v.status), column(v => v.fact_watermark), column(v => v.revision.toString())];
        // Locks are taken in key order so concurrent batches from one node cannot deadlock. The upserted keys are
        // joined back to the input in SQL, which returns the input position without comparing timestamp text.
        const { rows: written } = await this.db.query<{ ord: number }>(`WITH input AS (
                SELECT * FROM unnest($1::text[],$2::int[],$3::text[],$4::text[],$5::timestamptz[],$6::text[],
                        $7::numeric[],$8::text[],$9::timestamptz[],$10::bigint[]) WITH ORDINALITY
                    AS t(metric,metric_version,tenant_id,grain,period_start,node_id,value,status,fact_watermark,revision,ord)
                ORDER BY metric,metric_version,tenant_id,grain,period_start,node_id
            ), upserted AS (
                INSERT INTO ${ns}metric_values AS m
                    (metric,metric_version,tenant_id,grain,period_start,node_id,value,status,fact_watermark,revision)
                SELECT metric,metric_version,tenant_id,grain,period_start,node_id,value,status,fact_watermark,revision FROM input
                ON CONFLICT (metric,metric_version,tenant_id,grain,period_start,node_id) DO UPDATE SET
                    value=EXCLUDED.value,status=EXCLUDED.status,fact_watermark=EXCLUDED.fact_watermark,revision=EXCLUDED.revision,received_at=clock_timestamp()
                WHERE m.revision < EXCLUDED.revision
                RETURNING metric,metric_version,tenant_id,grain,period_start,node_id
            )
            SELECT i.ord::int AS ord FROM input i JOIN upserted u
                USING (metric,metric_version,tenant_id,grain,period_start,node_id)`, params);
        const outcomes: MetricOutcome[] = new Array(values.length).fill('stale');
        for (const { ord } of written) outcomes[ord - 1] = 'accepted';
        const missed = values.flatMap((_, i) => outcomes[i] === 'accepted' ? [] : [i]);
        if (!missed.length) return outcomes;
        const { rows: current } = await this.db.query<{ idx: number; revision: string | null }>(`SELECT t.idx, m.revision::text AS revision
            FROM unnest($1::text[],$2::int[],$3::text[],$4::text[],$5::timestamptz[],$6::text[],$7::int[])
                AS t(metric,metric_version,tenant_id,grain,period_start,node_id,idx)
            LEFT JOIN ${ns}metric_values m USING (metric,metric_version,tenant_id,grain,period_start,node_id)`,
            [...params.slice(0, 6).map(all => missed.map(i => all[i])), missed]);
        for (const { idx, revision } of current) if (revision === values[idx].revision.toString()) outcomes[idx] = 'duplicate';
        return outcomes;
    }
    async saveCheckpoint(v: CheckpointChange, node: string) {
        // Delivery only moves forward; an older report never rewinds the watermark.
        await this.db.query(`INSERT INTO ${ns}ingest_checkpoints
                (stream,acked_through_seq,acked_through_occurred_at,pending,blocked,oldest_pending_at,client_node)
            VALUES($1,$2,$3,$4,$5,$6,$7)
            ON CONFLICT (client_node,stream) DO UPDATE SET
                acked_through_seq=GREATEST(${ns}ingest_checkpoints.acked_through_seq,EXCLUDED.acked_through_seq),
                acked_through_occurred_at=CASE WHEN EXCLUDED.acked_through_seq>=${ns}ingest_checkpoints.acked_through_seq
                    THEN EXCLUDED.acked_through_occurred_at ELSE ${ns}ingest_checkpoints.acked_through_occurred_at END,
                pending=EXCLUDED.pending,blocked=EXCLUDED.blocked,oldest_pending_at=EXCLUDED.oldest_pending_at,
                received_at=clock_timestamp()`,
            [v.stream, v.acked_through_seq.toString(), v.acked_through_occurred_at, v.pending, v.blocked, v.oldest_pending_at, node]);
    }
    async checkpoints() {
        const { rows } = await this.db.query<CheckpointRow>(`SELECT stream,acked_through_seq::text,acked_through_occurred_at::text,pending,blocked,
            oldest_pending_at::text,client_node,received_at::text FROM ${ns}ingest_checkpoints ORDER BY client_node,stream`);
        return rows;
    }
    async series(metric: string, metricVersion: number, tenant: string, grain: 'day' | 'minute', from: Date, to: Date) {
        const { rows } = await this.db.query<MetricPoint>(`SELECT period_start::text,
                CASE WHEN bool_or(value IS NULL) THEN NULL ELSE sum(value)::float8 END AS value,
                count(*)::int AS nodes,
                CASE WHEN bool_and(status='final') THEN 'final' ELSE 'provisional' END AS status,
                min(fact_watermark)::text AS fact_watermark
            FROM ${ns}metric_values
            WHERE metric=$1 AND metric_version=$2 AND tenant_id=$3 AND grain=$4 AND period_start>=$5 AND period_start<$6
            GROUP BY period_start ORDER BY period_start`, [metric, metricVersion, tenant, grain, from, to]);
        return rows;
    }
    async expire(days: { day: number; minute: number }) {
        const { rowCount } = await this.db.query(`DELETE FROM ${ns}metric_values
            WHERE (grain='day' AND period_start < now() - make_interval(days => $1))
               OR (grain='minute' AND period_start < now() - make_interval(days => $2))`, [days.day, days.minute]);
        return rowCount ?? 0;
    }
}

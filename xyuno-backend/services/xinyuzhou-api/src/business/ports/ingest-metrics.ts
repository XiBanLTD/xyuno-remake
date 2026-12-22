import type { CheckpointChange, MetricValueChange } from '../../shared/ingest-metrics.js';
export type MetricOutcome = 'accepted' | 'duplicate' | 'stale';
export interface CheckpointRow {
    stream: string; acked_through_seq: string; acked_through_occurred_at: string | null; pending: number; blocked: number;
    oldest_pending_at: string | null; client_node: string | null; received_at: string;
}
export interface MetricPoint { period_start: string; value: number | null; nodes: number; status: 'provisional' | 'final'; fact_watermark: string }
export interface IngestMetricsStore {
    /** Keeps the higher revision per cell; an equal revision is a duplicate, a lower one is stale. */
    apply(value: MetricValueChange): Promise<MetricOutcome>;
    /** Same decision as `apply` for every value, in one round trip; outcomes follow input order. Keys in `values` must be distinct. */
    applyMany(values: MetricValueChange[]): Promise<MetricOutcome[]>;
    saveCheckpoint(value: CheckpointChange, node: string): Promise<void>;
    checkpoints(): Promise<CheckpointRow[]>;
    /** One point per period; node rows are added, a cell with any unknown node share stays unknown. */
    series(metric: string, metricVersion: number, tenant: string, grain: 'day' | 'minute', from: Date, to: Date): Promise<MetricPoint[]>;
    expire(days: { day: number; minute: number }): Promise<number>;
}

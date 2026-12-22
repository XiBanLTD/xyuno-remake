import { requireValue } from '../rules.js';
import { metricBatchLimit, metricRetentionDays, metricTypes, parseCheckpoint, parseMetricItem, type MetricType, type MetricValueChange } from '../../shared/ingest-metrics.js';
import type { IngestMetricsStore, MetricOutcome } from '../ports/ingest-metrics.js';
type Result = { index: number; result: 'accepted' | 'duplicate' | 'stale' | 'rejected'; reason?: string; field?: string };
type Actor = { id: string; role: string; tenant_id?: string | null };
const LAGGING_MS = 5 * 60000, SILENT_MS = 3 * 60000;
export class IngestMetrics {
    constructor(private readonly store: IngestMetricsStore, private readonly now = () => new Date()) {}
    /** `node` is the sender verified by the communication node; direct loopback connections report as `local`. */
    async receive(items: unknown, node: string, dryRun = false): Promise<Result[]> {
        batch(items);
        // Stage 1: parse every item. Rejected items and dry-run items already have their result.
        const results: Result[] = [];
        const pending: { position: number; index: number; values: MetricValueChange[] }[] = [];
        for (const [index, item] of (items as unknown[]).entries()) {
            const parsed = parseMetricItem(item, node);
            if (!parsed.ok) { results.push({ index, result: 'rejected', reason: parsed.reason, ...(parsed.field ? { field: parsed.field } : {}) }); continue; }
            if (dryRun) { results.push({ index, result: 'accepted' }); continue; }
            pending.push({ position: results.length, index, values: parsed.values });
            results.push({ index, result: 'stale' });
        }
        // Stage 2: write. Nothing to write means the store is not called.
        const values = pending.flatMap(entry => entry.values);
        if (!values.length) return results;
        const outcomes = await this.write(values);
        let next = 0;
        for (const entry of pending) {
            const own = outcomes.slice(next, next += entry.values.length);
            results[entry.position] = { index: entry.index, result: own.includes('accepted') ? 'accepted' : own.includes('duplicate') ? 'duplicate' : 'stale' };
        }
        return results;
    }
    /** One merged write when every cell key is distinct and the statement succeeds; otherwise the per-value reference path. */
    private async write(values: MetricValueChange[]): Promise<MetricOutcome[]> {
        if (distinct(values)) {
            try { return await this.store.applyMany(values); }
            catch (error) {
                console.warn(JSON.stringify({ event: 'ingest_metrics_batch_fallback', count: values.length,
                    error: (error instanceof Error ? error.message : String(error)).slice(0, 200) }));
            }
        }
        const outcomes: MetricOutcome[] = [];
        for (const value of values) outcomes.push(await this.store.apply(value));
        return outcomes;
    }
    async receiveCheckpoints(items: unknown, node: string): Promise<Result[]> {
        batch(items);
        const results: Result[] = [];
        for (const [index, item] of (items as unknown[]).entries()) {
            const parsed = parseCheckpoint(item);
            if (!parsed.ok) { results.push({ index, result: 'rejected', reason: parsed.reason, ...(parsed.field ? { field: parsed.field } : {}) }); continue; }
            await this.store.saveCheckpoint(parsed.value, node);
            results.push({ index, result: 'accepted' });
        }
        return results;
    }
    /** Health of each Client data stream for the data-access page. */
    async status(actor: Actor) {
        requireValue(actor.role === 'superadmin', 'permission_denied', '只有超级管理员可以查看数据接入状态。', 'forbidden');
        const now = this.now().getTime();
        return { checked_at: new Date(now).toISOString(), streams: (await this.store.checkpoints()).map(row => {
            const silent = now - Date.parse(row.received_at) > SILENT_MS;
            const lagging = row.pending > 0 && !!row.oldest_pending_at && now - Date.parse(row.oldest_pending_at) > LAGGING_MS;
            const state = silent ? 'silent' : row.blocked > 0 ? 'blocked' : lagging ? 'lagging' : 'healthy';
            return { ...row, state };
        }) };
    }
    /** Reads one metric for a tenant ('*' for global); node shares are already added. */
    async series(type: MetricType, key: string, tenant: string, from: Date, to: Date, metricVersion = 1) {
        const spec = metricTypes[type];
        requireValue((spec.keys as readonly string[]).includes(key), 'unknown_metric', '指标不存在。');
        return this.store.series(type + '.' + key, metricVersion, tenant, spec.grain, from, to);
    }
    expire() { return this.store.expire(metricRetentionDays); }
}
/** `period_start` is a Date from the parser, so its epoch milliseconds are the canonical form of the instant. */
function distinct(values: MetricValueChange[]) {
    const keys = new Set(values.map(v => JSON.stringify([v.metric, v.metric_version, v.tenant_id, v.grain, v.period_start.getTime(), v.node_id])));
    return keys.size === values.length;
}
function batch(items: unknown) {
    requireValue(Array.isArray(items) && items.length > 0 && items.length <= metricBatchLimit, 'invalid_request', `每批需要 1 至 ${metricBatchLimit} 条记录。`);
}

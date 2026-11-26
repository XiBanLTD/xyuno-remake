import { requireValue } from '../rules.js';
import { metricBatchLimit, metricRetentionDays, metricTypes, parseCheckpoint, parseMetricItem, type MetricType } from '../../shared/ingest-metrics.js';
import type { IngestMetricsStore } from '../ports/ingest-metrics.js';
type Result = { index: number; result: 'accepted' | 'duplicate' | 'stale' | 'rejected'; reason?: string; field?: string };
type Actor = { id: string; role: string; tenant_id?: string | null };
const LAGGING_MS = 5 * 60000, SILENT_MS = 3 * 60000;
export class IngestMetrics {
    constructor(private readonly store: IngestMetricsStore, private readonly now = () => new Date()) {}
    /** `node` is the sender verified by the communication node; direct loopback connections report as `local`. */
    async receive(items: unknown, node: string, dryRun = false): Promise<Result[]> {
        batch(items);
        const results: Result[] = [];
        for (const [index, item] of (items as unknown[]).entries()) {
            const parsed = parseMetricItem(item, node);
            if (!parsed.ok) { results.push({ index, result: 'rejected', reason: parsed.reason, ...(parsed.field ? { field: parsed.field } : {}) }); continue; }
            if (dryRun) { results.push({ index, result: 'accepted' }); continue; }
            const outcomes = [];
            for (const value of parsed.values) outcomes.push(await this.store.apply(value));
            results.push({ index, result: outcomes.includes('accepted') ? 'accepted' : outcomes.includes('duplicate') ? 'duplicate' : 'stale' });
        }
        return results;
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
function batch(items: unknown) {
    requireValue(Array.isArray(items) && items.length > 0 && items.length <= metricBatchLimit, 'invalid_request', `每批需要 1 至 ${metricBatchLimit} 条记录。`);
}

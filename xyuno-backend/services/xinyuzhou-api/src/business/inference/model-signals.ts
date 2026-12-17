import type { ModelSignalAggregate, ModelSignalRepository } from '../ports/model-signals.js';
export type { ModelSignalAggregate, ModelSignalRepository } from '../ports/model-signals.js';
export type ModelSignal = '流畅' | '普通' | '缓慢' | '堵塞' | '故障';
export const upstreamFailures = ['provider_http_error', 'provider_result_unknown', 'empty_response', 'upstream_empty_response', 'upstream_protocol_error', 'upstream_timeout', 'provider_rate_limited', 'inference_capacity', 'upstream_busy', 'upstream_congested'];
export function modelSignal(failures: number, total: number): ModelSignal {
    if (total <= 100) return '普通';
    const percent = 100 * failures / total;
    return percent < 10 ? '流畅' : percent < 30 ? '普通' : percent < 50 ? '缓慢' : percent <= 80 ? '堵塞' : '故障';
}
export interface ModelSignalDetails extends ModelSignalAggregate { signal: ModelSignal }
export class ModelSignalReader {
    private readonly cache = new Map<string, {expires: number; pending: Promise<Map<string, ModelSignalDetails> | null>; running: boolean}>();
    constructor(private readonly repository: ModelSignalRepository, private readonly now = Date.now, private readonly reportUnavailable: () => void = () => console.warn('[model-signals] aggregate unavailable')) {}
    read(tenantId: string): Promise<Map<string, ModelSignalDetails> | null> {
        const now = this.now();
        for (const [key, entry] of this.cache) {
            if (!entry.running && now >= entry.expires) this.cache.delete(key);
        }
        const old = this.cache.get(tenantId);
        if (old && (old.running || this.now() < old.expires)) return old.pending;
        const entry = {expires: this.now() + 60_000, running: true, pending: Promise.resolve(null) as Promise<Map<string, ModelSignalDetails> | null>};
        entry.pending = Promise.resolve().then(() => this.repository.aggregate(tenantId))
            .then(rows => new Map(rows.map(row => [row.model, {...row, signal: modelSignal(row.failures, row.total)}])))
            .catch(() => { this.reportUnavailable(); return null; }).finally(() => {
                entry.running = false;
                if (this.now() >= entry.expires) this.cache.delete(tenantId);
            });
        this.cache.set(tenantId, entry);
        return entry.pending;
    }
}

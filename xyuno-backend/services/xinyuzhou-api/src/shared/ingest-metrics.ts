/** Wire contract for the statistics and delivery checkpoints a Client posts to Admin. Shared by both ends. */
export const metricBatchLimit = 500;
/**
 * How Admin combines a metric across Client servers that share one database:
 * - `replace`: computed once from the shared database by the single worker; the newest revision wins.
 * - `node_sum`: counted in each server's memory (e.g. its own sessions); every node reports its share
 *   under its verified node ID and Admin adds the shares when reading.
 */
export type MetricMerge = 'replace' | 'node_sum';
export const metricTypes = {
    'users.daily': { grain: 'day', merge: 'replace', keys: ['dau', 'wau', 'mau', 'active_90d', 'new', 'login_users', 'logins'] },
    'accounts.online': { grain: 'minute', merge: 'node_sum', keys: ['online'] },
} as const satisfies Record<string, { grain: 'day' | 'minute'; merge: MetricMerge; keys: readonly string[] }>;
export type MetricType = keyof typeof metricTypes;
/** Retention in days per grain: day values default to 60 days (2026-11-26), minute values 7 days. */
export const metricRetentionDays = { day: 60, minute: 7 } as const;
/** One stored cell: `metric = type + '.' + key`, `node_id = '*'` for replace metrics. */
export interface MetricValueChange {
    metric: string;
    metric_version: number;
    tenant_id: string;
    grain: 'day' | 'minute';
    period_start: Date;
    node_id: string;
    value: number | null;
    status: 'provisional' | 'final';
    fact_watermark: Date;
    revision: bigint;
}
export interface CheckpointChange {
    stream: string;
    acked_through_seq: bigint;
    acked_through_occurred_at: Date | null;
    pending: number;
    blocked: number;
    oldest_pending_at: Date | null;
}
type Bad = { ok: false; reason: string; field?: string };
const bad = (reason: string, field?: string): Bad => ({ ok: false, reason, ...(field ? { field } : {}) });
const decimal = /^(0|[1-9]\d{0,18})$/;
function bigint(value: unknown) {
    const raw = typeof value === 'number' ? (Number.isSafeInteger(value) ? String(value) : '') : typeof value === 'string' ? value : '';
    return decimal.test(raw) && BigInt(raw) <= 9223372036854775807n ? BigInt(raw) : undefined;
}
function instant(value: unknown) {
    if (typeof value !== 'string' || value.length > 40) return undefined;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date : undefined;
}
function object(value: unknown) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
const shanghaiDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
/** Splits one posted item into the cells it carries; `node` is the verified sender, never taken from the body. */
export function parseMetricItem(item: unknown, node: string): { ok: true; values: MetricValueChange[] } | Bad {
    const v = object(item);
    if (!v) return bad('invalid_item');
    const allowed = ['type', 'schema_version', 'metric_version', 'tenant_id', 'period', 'revision', 'status', 'fact_watermark', 'data'];
    for (const key of Object.keys(v)) if (!allowed.includes(key)) return bad('invalid_field', key);
    if (v.schema_version !== 1) return bad('unsupported_schema', 'schema_version');
    const spec = typeof v.type === 'string' && Object.hasOwn(metricTypes, v.type) ? metricTypes[v.type as MetricType] : undefined;
    if (!spec) return bad('unknown_metric', 'type');
    if (typeof v.metric_version !== 'number' || !Number.isInteger(v.metric_version) || v.metric_version < 1 || v.metric_version > 1000)
        return bad('invalid_field', 'metric_version');
    if (typeof v.tenant_id !== 'string' || !v.tenant_id || v.tenant_id.length > 160 || v.tenant_id.includes('\0')) return bad('invalid_field', 'tenant_id');
    const revision = bigint(v.revision);
    if (revision === undefined) return bad('invalid_field', 'revision');
    if (v.status !== 'provisional' && v.status !== 'final') return bad('invalid_field', 'status');
    const watermark = instant(v.fact_watermark);
    if (!watermark) return bad('invalid_field', 'fact_watermark');
    const period = object(v.period);
    if (!period || period.grain !== spec.grain) return bad('invalid_field', 'period');
    let start: Date | undefined;
    if (spec.grain === 'day') {
        // A day is a Shanghai natural day.
        if (typeof period.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(period.date)) return bad('invalid_field', 'period');
        start = new Date(period.date + 'T00:00:00+08:00');
        if (!Number.isFinite(start.getTime()) || shanghaiDay.format(start) !== period.date) return bad('invalid_field', 'period');
    } else {
        start = instant(period.start);
        if (!start || start.getTime() % 60000 !== 0) return bad('invalid_field', 'period');
    }
    const data = object(v.data);
    if (!data || !Object.keys(data).length) return bad('invalid_field', 'data');
    const values: MetricValueChange[] = [];
    for (const [key, value] of Object.entries(data)) {
        if (!(spec.keys as readonly string[]).includes(key)) return bad('unknown_metric', 'data.' + key);
        // null means unknown and is stored as such, never as zero.
        if (value !== null && (typeof value !== 'number' || !Number.isFinite(value) || value < 0)) return bad('invalid_field', 'data.' + key);
        values.push({ metric: v.type + '.' + key, metric_version: v.metric_version, tenant_id: v.tenant_id, grain: spec.grain, period_start: start,
            node_id: spec.merge === 'node_sum' ? node : '*', value, status: v.status, fact_watermark: watermark, revision });
    }
    return { ok: true, values };
}
export function parseCheckpoint(item: unknown): { ok: true; value: CheckpointChange } | Bad {
    const v = object(item);
    if (!v) return bad('invalid_item');
    const allowed = ['stream', 'acked_through_seq', 'acked_through_occurred_at', 'pending', 'blocked', 'oldest_pending_at'];
    for (const key of Object.keys(v)) if (!allowed.includes(key)) return bad('invalid_field', key);
    if (typeof v.stream !== 'string' || !/^[a-z][a-z0-9_.-]{0,79}$/.test(v.stream)) return bad('invalid_field', 'stream');
    const seq = bigint(v.acked_through_seq);
    if (seq === undefined) return bad('invalid_field', 'acked_through_seq');
    const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
    const pending = count(v.pending), blocked = count(v.blocked);
    if (pending === undefined) return bad('invalid_field', 'pending');
    // pending includes blocked; the two are never added.
    if (blocked === undefined || blocked > pending) return bad('invalid_field', 'blocked');
    const optional = (value: unknown) => value === null || value === undefined ? null : instant(value);
    const occurred = optional(v.acked_through_occurred_at), oldest = optional(v.oldest_pending_at);
    if (occurred === undefined) return bad('invalid_field', 'acked_through_occurred_at');
    if (oldest === undefined) return bad('invalid_field', 'oldest_pending_at');
    return { ok: true, value: { stream: v.stream, acked_through_seq: seq, acked_through_occurred_at: occurred, pending, blocked, oldest_pending_at: oldest } };
}

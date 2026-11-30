import { ClientReportingTransportError, type ClientEntity, type ClientReportingCheckpoint, type ClientReportingResult, type ClientReportingSettings, type ClientReportingTransport } from '../../business/ports/client-reporting.js';
import type { CasePeer } from '../case-delivery/http.js';

/** Existing Client -> Business service credentials, with no trusted peer header supplied by the app. */
export class HttpClientReporting implements ClientReportingTransport {
    private verified = false;
    ready() { return !this.expectedNode || this.verified; }
    constructor(private readonly peer: CasePeer, private readonly signal?: AbortSignal, private readonly expectedNode?: string) {
        if (expectedNode !== undefined && (!/^[A-Za-z0-9_.:-]{1,160}$/.test(expectedNode) || expectedNode === 'local')) throw new Error('Expected managed Client node identity is invalid');
        const url = new URL(peer.origin);
        if (Buffer.byteLength(peer.token) < 32 || url.username || url.password || url.search || url.hash ||
            (url.pathname !== '' && url.pathname !== '/') || (url.protocol !== 'https:' &&
            !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))))
            throw new Error('Client reporting requires service credentials and HTTPS or loopback');
    }
    private async request(path: string, items?: unknown): Promise<unknown> {
        let response: Response;
        try {
            response = await fetch(new URL('/internal/v1/ingest/' + path, this.peer.origin), {
                method: items === undefined ? 'GET' : 'POST', redirect: 'error',
                headers: { Authorization: 'Bearer ' + this.peer.token, 'Content-Type': 'application/json' },
                ...(items === undefined ? {} : { body: JSON.stringify({ items }) }),
                signal: this.signal ? AbortSignal.any([this.signal, AbortSignal.timeout(this.peer.timeoutMs ?? 10000)]) : AbortSignal.timeout(this.peer.timeoutMs ?? 10000),
            });
        } catch { throw new ClientReportingTransportError('delivery_unknown'); }
        if (!response.ok) {
            const header = response.headers.get('retry-after');
            const delay = header && /^\d+$/.test(header) ? Number(header) * 1000 : header ? Math.max(0, Date.parse(header) - Date.now()) : undefined;
            await response.body?.cancel();
            throw new ClientReportingTransportError('http_' + response.status, response.status, Number.isFinite(delay) ? delay : undefined);
        }
        if (this.expectedNode && response.headers.get('x-xyuno-verified-peer-node') !== this.expectedNode) {
            this.verified = false; await response.body?.cancel();
            throw new ClientReportingTransportError('managed_identity_mismatch', 403, 60000);
        }
        let value: { code?: unknown; data?: unknown };
        try {
            const reader = response.body?.getReader();
            if (!reader) throw new Error('empty response');
            const chunks: Uint8Array[] = []; let size = 0;
            try {
                for (;;) {
                    const next = await reader.read(); if (next.done) break;
                    size += next.value.byteLength;
                    if (size > 1048576) { await reader.cancel(); throw new Error('response too large'); }
                    chunks.push(next.value);
                }
            } finally { reader.releaseLock(); }
            value = JSON.parse(Buffer.concat(chunks).toString('utf8')) as typeof value;
        } catch { throw new ClientReportingTransportError('receipt_unknown'); }
        if (!value || typeof value !== 'object' || value.code !== 'ok') throw new ClientReportingTransportError('receipt_unknown');
        return value.data;
    }
    async settings(): Promise<Omit<ClientReportingSettings, 'fetched_at'>> {
        const v = await this.request('settings') as Record<string, unknown> | null;
        if (!v || !Number.isSafeInteger(v.revision) || Number(v.revision) < 0 || !Number.isInteger(v.stats_interval_minutes) ||
            Number(v.stats_interval_minutes) < 1 || Number(v.stats_interval_minutes) > 1440 || !Number.isInteger(v.batch_items) || Number(v.batch_items) < 1 || Number(v.batch_items) > 500)
            throw new ClientReportingTransportError('settings_invalid');
        this.verified = true;
        return { revision: Number(v.revision), stats_interval_minutes: Number(v.stats_interval_minutes), batch_items: Number(v.batch_items) };
    }
    private results(data: unknown, count: number): ClientReportingResult[] {
        const rows = data && typeof data === 'object' && 'results' in data ? data.results : undefined;
        if (!Array.isArray(rows) || rows.length !== count) throw new ClientReportingTransportError('receipt_unknown');
        const seen = new Set<number>();
        for (const row of rows) {
            if (!row || typeof row !== 'object' || !Number.isInteger(row.index) || row.index < 0 || row.index >= count || seen.has(row.index) ||
                !['accepted', 'duplicate', 'stale', 'rejected'].includes(row.result)) throw new ClientReportingTransportError('receipt_unknown');
            seen.add(row.index);
        }
        return rows.map(row => ({ index: row.index, result: row.result,
            ...(typeof row.reason === 'string' ? { reason: row.reason.slice(0, 200) } : {}), ...(typeof row.field === 'string' ? { field: row.field.slice(0, 200) } : {}) }));
    }
    async entities(items: ClientEntity[]) {
        if (!this.ready()) throw new ClientReportingTransportError('managed_identity_unverified', 403, 60000);
        return this.results(await this.request('entities', items), items.length); }
    async checkpoints(items: ClientReportingCheckpoint[]) {
        if (!this.ready()) throw new ClientReportingTransportError('managed_identity_unverified', 403, 60000);
        const results = this.results(await this.request('checkpoints', items), items.length);
        if (results.some(r => r.result !== 'accepted')) throw new ClientReportingTransportError('checkpoint_rejected');
    }
}

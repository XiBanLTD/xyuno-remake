import { ClientReportingTransportError, type ClientReportingStore, type ClientReportingTransport, type ClientReportingRecord, type ClientReportingSettings } from '../ports/client-reporting.js';

/** The worker alone produces snapshots and transmits frozen committed records. */
export class ClientReporting {
    private settings?: ClientReportingSettings;
    private loaded = false;
    private settingsAt = 0;
    private checkpointsAt = 0;
    private stopped = false;
    private claims = 0;
    constructor(private readonly store: ClientReportingStore, private readonly transport: ClientReportingTransport,
        private readonly owner: string, private readonly log: (event: string, code: string) => void = () => {},
        private readonly random: () => number = Math.random) {}
    stop() { this.stopped = true; }
    async tick(now = new Date()) {
        if (this.stopped) return;
        if (!this.loaded) { this.settings = await this.store.readSettings() ?? undefined; this.loaded = true; }
        if (this.stopped) return;
        if (!this.settingsAt || now.getTime() - this.settingsAt >= 60000) {
            this.settingsAt = now.getTime();
            try {
                const fresh = await this.transport.settings();
                if (this.stopped) return;
                if (!this.settings || fresh.revision >= this.settings.revision) {
                    const settings = { ...fresh, fetched_at: now.toISOString() };
                    await this.store.saveSettings(settings); this.settings = settings;
                }
            } catch (error) {
                if (!(error instanceof ClientReportingTransportError)) throw error;
                this.log('client_ingest_settings_unavailable', error.code);
            }
        }
        if (this.stopped) return;
        await this.store.produceSummaries(100);
        if (this.stopped) return;
        if (this.settings) await this.store.produceStats(100, this.settings.stats_interval_minutes, now);
        if (this.stopped) return;
        if (this.transport.ready?.() === false) return;
        const claimOwner = `${this.owner}:${++this.claims}`;
        const records = await this.store.claim(claimOwner, this.settings?.batch_items ?? 100, 30000);
        if (this.stopped) return;
        // HTTP payload limit is 1 MB; leave room for the envelope and avoid transmitting oversized single items.
        const batches: ClientReportingRecord[][] = [];
        let batch: ClientReportingRecord[] = [], size = 12;
        for (const record of records) {
            const bytes = new TextEncoder().encode(JSON.stringify(record.payload)).byteLength + 1;
            if (bytes > 990000) {
                await this.store.confirm(claimOwner, [{ stream: record.stream, seq: record.seq, attempts: record.attempts, result: 'rejected', reason: 'payload_too_large' }]);
                continue;
            }
            if (size + bytes > 990000 && batch.length) { batches.push(batch); batch = []; size = 12; }
            batch.push(record); size += bytes;
        }
        if (batch.length) batches.push(batch);
        for (const current of batches) {
            if (this.stopped) return;
            await this.deliver(current, now, claimOwner);
        }
        if (this.stopped) return;
        // State changes are reported immediately; otherwise this is the 60-second heartbeat.
        if (records.length || !this.checkpointsAt || now.getTime() - this.checkpointsAt >= 60000) {
            const items = await this.store.checkpoints();
            if (this.stopped) return;
            if (items.length) {
                try { await this.transport.checkpoints(items); this.checkpointsAt = now.getTime(); }
                catch (error) {
                    if (!(error instanceof ClientReportingTransportError)) throw error;
                    // Retry checkpoints at the heartbeat rate, without resending confirmed entities.
                    this.checkpointsAt = now.getTime(); this.log('client_ingest_checkpoint_unavailable', error.code);
                }
            }
        }
    }
    private async deliver(records: ClientReportingRecord[], now: Date, owner: string): Promise<void> {
        try {
            const results = await this.transport.entities(records.map(r => r.payload));
            if (this.stopped) return;
            await this.store.confirm(owner, results.map(result => ({ stream: records[result.index]!.stream,
                seq: records[result.index]!.seq, attempts: records[result.index]!.attempts, result: result.result, ...(result.reason ? { reason: result.reason } : {}), ...(result.field ? { field: result.field } : {}) })));
        } catch (error) {
            if (!(error instanceof ClientReportingTransportError)) throw error;
            if (this.stopped) return;
            if (error.status === 413) {
                if (records.length > 1) {
                    const middle = Math.ceil(records.length / 2);
                    await this.deliver(records.slice(0, middle), now, owner);
                    if (!this.stopped) await this.deliver(records.slice(middle), now, owner);
                } else await this.store.confirm(owner, records.map(r => ({ stream: r.stream, seq: r.seq, attempts: r.attempts, result: 'rejected' as const, reason: 'payload_too_large' })));
                return;
            }
            const blocked = error.status === 401 || error.status === 403;
            const attempts = Math.max(...records.map(r => r.attempts));
            const delay = blocked ? 60000 : Math.max(error.retryAfterMs ?? 0,
                Math.min(60000, 1000 * 2 ** Math.min(6, Math.max(0, attempts - 1))) * (0.8 + this.random() * 0.4));
            await this.store.fail(owner, records.map(r => ({ stream: r.stream, seq: r.seq, attempts: r.attempts })), new Date(now.getTime() + delay), error.code, blocked);
            this.log('client_ingest_delivery_pending', error.code);
        }
    }
}

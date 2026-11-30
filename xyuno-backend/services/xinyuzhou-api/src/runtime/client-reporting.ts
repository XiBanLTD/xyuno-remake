import { randomUUID } from 'node:crypto';
import type { Database } from '../data/database.js';
import { PgClientReportingStore } from '../data/ingest/client-reporting.js';
import { ClientReporting } from '../business/ingest/client-reporting.js';
import { HttpClientReporting } from '../infrastructure/ingest/client-reporting.js';
import type { CasePeer } from '../infrastructure/case-delivery/http.js';

/** Lifecycle belongs to the existing singleton WorkerLease, never to each Client HTTP process. */
export class ClientReportingRuntime {
    private readonly abort = new AbortController();
    private readonly service: ClientReporting;
    private timer?: NodeJS.Timeout;
    private active?: Promise<void>;
    private stopped = false;
    constructor(db: Database, peer: CasePeer, expectedNode?: string) {
        this.service = new ClientReporting(new PgClientReportingStore(db), new HttpClientReporting(peer, this.abort.signal, expectedNode), randomUUID(),
            (event, code) => console.error(JSON.stringify({ event, code })));
    }
    start() {
        const tick = () => {
            if (this.stopped || this.active) return;
            this.active = this.service.tick().catch(error => {
                console.error('Client ingest cycle failed', error instanceof Error ? error.name : 'unknown');
            }).finally(() => { this.active = undefined; });
        };
        this.timer = setInterval(tick, 2000); this.timer.unref(); tick();
    }
    stop() { this.stopped = true; clearInterval(this.timer); this.service.stop(); this.abort.abort(); }
    async close() { this.stop(); await this.active; }
}

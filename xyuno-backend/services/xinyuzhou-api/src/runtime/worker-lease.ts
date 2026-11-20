import pg from 'pg';
import type { PoolConfig } from 'pg';

/** A session lock owns all background execution for one business schema.
 * Never reconnect automatically: after loss the process must finish shutting down.
 */
export class WorkerLease {
    private client: pg.Client;
    private timer?: ReturnType<typeof setInterval>;
    private checking = false;
    private closed = false;
    held = false;
    constructor(postgres: string | PoolConfig, private readonly schema: string, private readonly lost: () => void) {
        this.client = new pg.Client({ ...(typeof postgres === 'string' ? { connectionString: postgres } : postgres), connectionTimeoutMillis: 5000, query_timeout: 5000 });
        this.client.on('error', () => this.fail());
        this.client.on('end', () => this.fail());
    }
    private fail() {
        if (this.closed || !this.held) return;
        this.held = false;
        clearInterval(this.timer);
        this.lost();
    }
    async acquire() {
        try {
            await this.client.connect();
            const result = await this.client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked', [`${this.schema}:background-worker`]);
            if (!result.rows[0]?.locked) throw new Error('A background worker already owns this schema');
            this.held = true;
            this.timer = setInterval(() => {
                if (this.checking || !this.held) return;
                this.checking = true;
                void this.client.query('SELECT 1').catch(() => this.fail()).finally(() => { this.checking = false; });
            }, 1000);
            // The worker role has no HTTP server; this timer keeps its owner alive.
        } catch (error) {
            await this.close();
            throw error;
        }
    }
    async close() {
        this.closed = true;
        this.held = false;
        clearInterval(this.timer);
        await this.client.end().catch(() => { });
    }
}

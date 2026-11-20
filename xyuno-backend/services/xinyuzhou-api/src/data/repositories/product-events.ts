import pg from 'pg';
import type { Database } from '../database.js';
import type { ClientConfig } from 'pg';
import { createHash } from 'node:crypto';
// One dedicated connection per business process/schema. Notifications only
// wake a durable cursor read; reconnect and periodic reads cover missed hints.
export class ProductEvents {
    readonly db: Database;
    readonly channel: string;
    readonly listeners: Map<string, Set<() => void>>;
    closed: boolean;
    delay: number;
    client: pg.Client | null = null;
    retry: ReturnType<typeof setTimeout> | null = null;
    connecting: Promise<void> | undefined;
    constructor(db: Database, scope = 'events') {
        this.db = db;
        this.channel = 'xyuno_' + scope + '_' + createHash('sha256').update(db.schema).digest('hex').slice(0, 32);
        this.listeners = new Map();
        this.closed = false;
        this.delay = 1000;
    }
    watch(accountId: string, listener: () => void) {
        if (this.closed)
            return () => { };
        const listeners = this.listeners.get(accountId) || new Set();
        listeners.add(listener);
        this.listeners.set(accountId, listeners);
        this.connect();
        return () => {
            listeners.delete(listener);
            if (!listeners.size)
                this.listeners.delete(accountId);
        };
    }
    wake(accountId: string | undefined) {
        for (const listener of this.listeners.get(accountId ?? '') || [])
            listener();
    }
    connect() {
        if (this.closed || this.client || this.retry)
            return;
        const options = (this.db.pool as pg.Pool & {
            options: ClientConfig;
        }).options;
        const client = new pg.Client({ ...options, password: options.password });
        this.client = client;
        const lost = () => {
            if (this.client !== client)
                return;
            this.client = null;
            void client.end().catch(() => { });
            if (this.closed)
                return;
            this.retry = setTimeout(() => { this.retry = null; this.connect(); }, this.delay + Math.random() * 500);
            this.retry.unref();
            this.delay = Math.min(30000, this.delay * 2);
        };
        client.on('error', lost);
        client.on('end', lost);
        client.on('notification', message => {
            if (!this.closed && this.client === client && message.channel === this.channel)
                this.wake(message.payload);
        });
        this.connecting = (async () => {
            await client.connect();
            if (this.closed || this.client !== client)
                return;
            await client.query(`LISTEN "${this.channel}"`);
            if (this.closed || this.client !== client)
                return;
            this.delay = 1000;
            for (const accountId of this.listeners.keys())
                this.wake(accountId);
        })().catch(lost);
    }
    async close() {
        this.closed = true;
        if (this.retry)
            clearTimeout(this.retry);
        this.listeners.clear();
        const client = this.client;
        this.client = null;
        await client?.end().catch(() => { });
        await this.connecting;
    }
}

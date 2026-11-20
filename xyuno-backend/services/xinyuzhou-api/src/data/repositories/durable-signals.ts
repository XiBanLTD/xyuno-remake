import { ProductEvents } from './product-events.js';
// The same reconnecting PG transport as product events, on a separate schema
// channel. Consumers must re-read durable state and retain a polling fallback.
export class DurableSignals extends ProductEvents {
    async publish(key: string): Promise<void> {
        await this.db.query('SELECT pg_notify($1,$2)', [this.channel, key]);
    }
}

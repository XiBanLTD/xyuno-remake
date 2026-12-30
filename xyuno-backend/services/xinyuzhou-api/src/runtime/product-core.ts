import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
import { ProductCore } from '../business/product/core.js';
import { PgProductCoreRepository, PgProductCoreUnitOfWork } from '../data/repositories/product-core.js';
import type { ProductAccount, EnforceOptions, ProductSafety } from '../business/ports/product-core.js';
import { legacyAsync } from '../api/failures.js';
import { legacyPinOutcome } from '../api/product/committed-failure.js';
export class LegacyProductCore {
    private readonly service: ProductCore;
    constructor(private readonly db: Database, channel: string) { this.service = new ProductCore(new PgProductCoreUnitOfWork(db), channel); }
    migrate() { return this.service.migrate(); }
    sampleDashboardPresence() { return this.service.sampleDashboardPresence(); }
    readEvents(account: ProductAccount, after: string | number) { return legacyAsync(() => this.service.readEvents(account, after)); }
    account(client: Database | PoolClient, id: unknown) { return legacyAsync(() => this.service.account(new PgProductCoreRepository(client), id)); }
    event(client: Database | PoolClient, accountId: string, kind: string, resourceId: string, payload?: unknown) { return legacyAsync(() => this.service.event(new PgProductCoreRepository(client), accountId, kind, resourceId, payload)); }
    blocked(client: Database | PoolClient, first: string, second: string) { return this.service.blocked(new PgProductCoreRepository(client), first, second); }
    allowContact(client: Database | PoolClient, first: string, second: string) { return legacyAsync(() => this.service.allowContact(new PgProductCoreRepository(client), first, second)); }
    publication(client: Database | PoolClient, account: ProductAccount, id: unknown, options?: {
        safety?: ProductSafety;
        metadataOnly?: boolean;
    }) { return legacyAsync(() => this.service.publication(new PgProductCoreRepository(client), account, id, options)); }
    target(client: Database | PoolClient, account: ProductAccount, type: string, id: string) { return legacyAsync(() => this.service.target(new PgProductCoreRepository(client), account, type, id)); }
    enforce(account: ProductAccount, { client, ...options }: EnforceOptions & {
        client?: Database | PoolClient;
    } = {}) { return legacyAsync(() => this.service.enforce(account, options, new PgProductCoreRepository(client || this.db))); }
    safety(client: Database | PoolClient, { account, method, body }: {
        account: ProductAccount;
        method: string;
        body: unknown;
    }) { return legacyAsync(async () => legacyPinOutcome(await this.service.safety(new PgProductCoreRepository(client), account, method === 'GET', body))); }
    verifyPin(client: Database | PoolClient, account: ProductAccount, supplied: unknown) { return legacyAsync(async () => legacyPinOutcome(await this.service.verifyPin(new PgProductCoreRepository(client), account, supplied))); }
    eventCursor(client: Database | PoolClient, account: ProductAccount) { return new PgProductCoreRepository(client).eventCursor(account.id); }
    heartbeatPresence(client: Database | PoolClient, account: ProductAccount, active: boolean) { return new PgProductCoreRepository(client).heartbeatPresence(account.id, account.tenant_id || null, active); }
}

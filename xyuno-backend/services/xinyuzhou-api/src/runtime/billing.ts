import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
import { BillingUseCase } from '../business/billing/service.js';
import type { BillingAccount, BillingAdjustment } from '../business/ports/billing.js';
import { PgBillingUnit, PgBillingRepository, billingSchema } from '../data/repositories/billing.js';
import { legacyAsync, legacyResult } from '../api/failures.js';
import { WalletBilling } from './wallet-billing.js';
export { BILLING_MAX } from '../business/billing/service.js';
type Account = BillingAccount | null | undefined;
export class BillingService {
    readonly schema: string;
    private readonly service: BillingUseCase;
    /** Free balance, timed batches, turn orders and operator price and benefit versions (batch 2). */
    readonly wallets: WalletBilling;
    constructor(readonly db: Database, { schema = 'billing' } = {}) { this.schema = billingSchema(schema); this.service = new BillingUseCase(new PgBillingUnit(db, this.schema)); this.wallets = new WalletBilling(db, this.schema); }
    private repository(client?: Database | PoolClient) { return client ? new PgBillingRepository(client, this.schema) : undefined; }
    migrate() { return this.service.migrate(); }
    owner(account: Account, client: Database | PoolClient = this.db) { return legacyAsync(() => this.service.owner(account, this.repository(client))); }
    wallet(account: Account, { client }: {
        client?: Database | PoolClient;
    } = {}) { return legacyAsync(() => this.service.wallet(account, this.repository(client))); }
    entries(account: Account, { client, ...options }: {
        client?: Database | PoolClient;
        limit?: number;
        sort?: string;
        kinds?:string;
        cursor?: unknown;
    } = {}) { return legacyAsync(() => this.service.entries(account, options, this.repository(client))); }
    adjust(account: Account, { client, ...options }: BillingAdjustment & {
        client?: Database | PoolClient;
    }) { return legacyAsync(() => this.service.adjust(account, options, this.repository(client))); }
    credit(account: Account, { client, ...options }: BillingAdjustment & {
        client?: Database | PoolClient;
    }) { return legacyResult(() => this.service.credit(account, options, this.repository(client))).catch(error => legacyAsync(async () => { throw error; })); }
    debit(account: Account, { client, ...options }: BillingAdjustment & {
        client?: Database | PoolClient;
    }) { return legacyResult(() => this.service.debit(account, options, this.repository(client))).catch(error => legacyAsync(async () => { throw error; })); }
    refund(account: Account, { client, ...options }: BillingAdjustment & {
        client?: Database | PoolClient;
    }) { return legacyResult(() => this.service.refund(account, options, this.repository(client))).catch(error => legacyAsync(async () => { throw error; })); }
    prices({ client }: {
        client?: Database | PoolClient;
    } = {}) { return legacyAsync(() => this.service.prices(this.repository(client))); }
    releasePrice(model: unknown, reference: unknown) { return legacyAsync(() => this.service.releasePrice(model, reference)); }
    setPrice(model: unknown, body: unknown, actor: unknown, { client }: {
        client?: Database | PoolClient;
    } = {}) { return legacyAsync(() => this.service.setPrice(model, body, actor, this.repository(client))); }
    reconcile() { return legacyAsync(() => this.service.reconcile()); }
}
export const migrateBilling = (db: Database, options?: {
    schema?: string;
}) => new BillingService(db, options).migrate();

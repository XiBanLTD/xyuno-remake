import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
import { PgWalletUnit, walletScope } from '../data/repositories/wallet.js';
import { billingSchema } from '../data/repositories/billing.js';
import { WalletUseCase, actionId } from '../business/billing/wallet.js';
import type { WalletAccount, WalletScope } from '../business/ports/wallet.js';
import { legacyAsync } from '../api/failures.js';
type Client = { client?: Database | PoolClient };
type Args<K extends keyof WalletUseCase> = WalletUseCase[K] extends (...args: infer A) => unknown ? A : never;
/**
 * Balances beyond the single general wallet: free credit, expiring batches, turn orders and the operator's
 * price and benefit versions. Reads and writes run on the caller's connection when one is given, so a reward
 * and the product record that proves it commit together.
 */
export class WalletBilling {
    readonly schema: string;
    private readonly use: WalletUseCase;
    constructor(private readonly db: Database, schema: string) { this.schema = billingSchema(schema); this.use = new WalletUseCase(new PgWalletUnit(db, this.schema)); }
    private scope(client?: Database | PoolClient): WalletScope | undefined { return client ? walletScope(client, this.schema) : undefined; }
    readonly actionId = actionId;
    /** The same use cases without the HTTP error mapping, for the task service, which maps business errors itself. */
    readonly turns = {
        admit: (account: WalletAccount, request: Args<'admit'>[1]) => this.use.admit(account, request),
        finish: (account: { id: string }, key: string, outcome: 'completed' | 'failed' | 'cancelled') => this.use.finish(account, key, outcome),
        release: (account: { id: string }, key: string, why: string) => this.use.release(account, key, why),
        admitMemory: (account: WalletAccount, request: Args<'admitMemory'>[1]) => this.use.admitMemory(account, request),
        memorySettings: () => this.use.memorySettings(),
    };
    quotes(account: WalletAccount, models: string[], { client }: Client = {}) { return legacyAsync(() => this.use.quotes(account, models, this.scope(client))); }
    admit(account: WalletAccount, request: Args<'admit'>[1], { client }: Client = {}) { return legacyAsync(() => this.use.admit(account, request, this.scope(client))); }
    finish(account: { id: string }, key: string, outcome: 'completed' | 'failed' | 'cancelled', { client }: Client = {}) { return legacyAsync(() => this.use.finish(account, key, outcome, this.scope(client))); }
    release(account: { id: string }, key: string, why: string, { client }: Client = {}) { return legacyAsync(() => this.use.release(account, key, why, this.scope(client))); }
    status(account: WalletAccount, key: string, { client }: Client = {}) { return legacyAsync(() => this.use.status(account, key, this.scope(client))); }
    sweep() { return legacyAsync(() => this.use.sweep()); }
    reconcile() { return legacyAsync(() => this.use.reconcile()); }
    sources(account: WalletAccount, { client }: Client = {}) { return legacyAsync(() => this.use.sources(account, this.scope(client))); }
    balances(account: WalletAccount, { client }: Client = {}) { return legacyAsync(() => this.use.balances(account, this.scope(client))); }
    timedStatus(account: WalletAccount, { client }: Client = {}) { return legacyAsync(() => this.use.timedStatus(account, this.scope(client))); }
    ledger(account: WalletAccount, query: Args<'ledger'>[1], { client }: Client = {}) { return legacyAsync(() => this.use.ledger(account, query, this.scope(client))); }
    turnOrders(account: WalletAccount, query: Args<'turnOrders'>[1], { client }: Client = {}) { return legacyAsync(() => this.use.turnOrders(account, query, this.scope(client))); }
    checkinState(account: WalletAccount, limit: number, { client }: Client = {}) { return legacyAsync(() => this.use.checkinState(account, limit, this.scope(client))); }
    checkin(account: WalletAccount, client: Database | PoolClient) { return legacyAsync(() => this.use.checkin(account, walletScope(client, this.schema))); }
    grantTimedGeneral(account: WalletAccount, options: Args<'grantTimedGeneral'>[1], { client }: Client = {}) { return legacyAsync(() => this.use.grantTimedGeneral(account, options, this.scope(client))); }
    grantTimedFull(account: WalletAccount, options: Args<'grantTimedFull'>[1], { client }: Client = {}) { return legacyAsync(() => this.use.grantTimedFull(account, options, this.scope(client))); }
    grantReward(account: WalletAccount, options: Args<'grantReward'>[1], { client }: Client = {}) { return legacyAsync(() => this.use.grantReward(account, options, this.scope(client))); }
    dailyTasks(account: WalletAccount, { client }: Client = {}) { return legacyAsync(() => this.use.dailyTasks(account, this.scope(client))); }
    paidOrders(account: WalletAccount, query: Args<'paidOrders'>[1], { client }: Client = {}) { return legacyAsync(() => this.use.paidOrders(account, query, this.scope(client))); }
    firstRecharge(account: WalletAccount, { client }: Client = {}) { return legacyAsync(() => this.use.firstRecharge(account, this.scope(client))); }
    cards(account: WalletAccount, query: Args<'cards'>[1], { client }: Client = {}) { return legacyAsync(() => this.use.cards(account, query, this.scope(client))); }
    cardHistory(account: WalletAccount, query: Args<'cardHistory'>[1], { client }: Client = {}) { return legacyAsync(() => this.use.cardHistory(account, query, this.scope(client))); }
    readPurposePrices({ client }: Client = {}) { return legacyAsync(() => this.use.readPurposePrices(this.scope(client))); }
    readBenefits({ client }: Client = {}) { return legacyAsync(() => this.use.readBenefits(this.scope(client))); }
    publishPurposePrices(actor: string, body: unknown, { client }: Client = {}) { return legacyAsync(() => this.use.publishPurposePrices(actor, body, this.scope(client))); }
    publishBenefits(actor: string, body: unknown, { client }: Client = {}) { return legacyAsync(() => this.use.publishBenefits(actor, body, this.scope(client))); }
    benefitPolicies({ client }: Client = {}) { return legacyAsync(() => this.use.policies(this.scope(client))); }
}

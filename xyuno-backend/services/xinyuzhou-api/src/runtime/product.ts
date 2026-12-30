import type {ModelTarget} from '../business/model-sync.js';
import type { TaxonomyTerm } from '../business/ports/taxonomy.js';
import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
import type { ProductAccount, ProductSafety, EnforceOptions } from '../business/ports/product-core.js';
import type { ProductDispatchScope } from '../business/ports/product-dispatch.js';
import { ProductDispatch } from '../business/product/dispatch.js';
import { ProductController, type ProductRoute, type ProductRequest, type ProductContext } from '../api/product/service.js';
import { PgProductDispatchUnit } from '../data/repositories/product-dispatch.js';
import { PgIdempotencyRepository } from '../data/repositories/idempotency.js';
import type { BillingService } from './billing.js';
import type { WorksFacade } from './works.js';
import { LegacyProductCore } from './product-core.js';
import { ProductEvents } from '../data/repositories/product-events.js';
import { recordUsage } from './product-dashboard.js';
import { recordActivity } from './product-accounts.js';
import { socialMethods } from './product-social.js';
import { libraryMethods } from './product-library.js';
import { commerceMethods } from './product-commerce.js';
import { walletMethods } from './product-wallet.js';
import { badgeMethods } from './product-badges.js';
import { noticeMethods } from './product-notices.js';
import { creatorMethods } from './product-creators.js';
import { creatorRoutes } from '../api/product/creator-routes.js';
import { noticeRoutes } from '../api/product/notice-routes.js';
import { badgeRoutes } from '../api/product/badge-routes.js';
import { paymentMethods } from './product-payments.js';
import type { PaymentRuntime } from './payments.js';
import { paymentRoutes } from '../api/product/payment-routes.js';
import { walletRoutes } from '../api/product/wallet-routes.js';
import { creatorSupportMethods } from './product-operations.js';
import { adminOperationMethods } from './product-operations-admin.js';
import { socialRoutes } from '../api/product/social-routes.js';
import { libraryRoutes } from '../api/product/library-routes.js';
import { commerceRoutes } from '../api/product/commerce-routes.js';
import { operationRoutes } from '../api/product/operation-routes.js';
import { requireValue } from '../api/errors.js';
const operationMethods = { ...creatorSupportMethods, ...adminOperationMethods };
type Connection = Database | PoolClient;
const route = (methods: string, pattern: RegExp, method: string) => ({ methods: methods.split('|'), pattern, method });
type Mixins = typeof socialMethods & typeof libraryMethods & typeof commerceMethods & typeof operationMethods & typeof walletMethods & typeof paymentMethods & typeof badgeMethods & typeof noticeMethods & typeof creatorMethods;
type BoundMixins = {
    [K in keyof Mixins]: OmitThisParameter<Mixins[K]>;
};
export interface ProductService extends BoundMixins {
}
export interface ProductOptions {
    modelTarget?: ModelTarget;
    taxonomySnapshot?: () => Promise<TaxonomyTerm[]>;
    background?: boolean;
    billing?: BillingService | null;
    works?: WorksFacade | null;
    sandboxPayments?: boolean;
}
export class ProductService {
    readonly modelTarget?: ModelTarget;
    readonly taxonomySnapshot?: () => Promise<TaxonomyTerm[]>;
    readonly db: Database;
    readonly billing: BillingService | null;
    readonly works: WorksFacade | null;
    readonly sandboxPayments: boolean;
    readonly events: ProductEvents;
    readonly core: LegacyProductCore;
    /** Real payments (batch 3). Set by the composition root once the runtime exists; absent in tests that do not use them. */
    payments?: PaymentRuntime | null;
    /** Apple in-app purchase (batch 7). Absent unless the environment configures it. */
    apple?: import('./apple.js').AppleRuntime | null;
    /** Where operator prompt tests run (batch 6, C11); set by the composition root, absent in tests that do not use it. */
    promptTest?: import('../business/ports/prompt-tests.js').PromptTestHost;
    dashboardSampler?: ReturnType<typeof setInterval>;
    private sampling: Promise<unknown> = Promise.resolve();
    readonly routes: ProductRoute[];
    private readonly controller: ProductController;
    constructor(db: Database, { billing = null, works = null, sandboxPayments = true, background = true, taxonomySnapshot, modelTarget }: ProductOptions = {}) {
        this.db = db;
        this.modelTarget = modelTarget;
        this.taxonomySnapshot = taxonomySnapshot;
        this.billing = billing;
        this.works = works;
        this.sandboxPayments = sandboxPayments;
        this.events = new ProductEvents(db);
        this.core = new LegacyProductCore(db, this.events.channel);
        if (background) this.startBackground();
        this.routes = [
            ...socialRoutes,
            ...libraryRoutes,
            ...commerceRoutes,
            ...walletRoutes,
            ...badgeRoutes,
            ...noticeRoutes,
            ...creatorRoutes,
            ...paymentRoutes,
            ...operationRoutes,
            route('GET', /^\/product\/capabilities$/, 'capabilities'),
            route('GET|PATCH', /^\/safety$/, 'safety'),
        ];
        this.controller = new ProductController(this.routes, { usage: event => recordUsage(this.db, event), execute: (request, selected, context) => {
                const scope = (connection: Connection): ProductDispatchScope => ({
                    idempotency: new PgIdempotencyRepository(connection as PoolClient),
                    enforce: kind => this.enforce(context.account, { kind, client: connection }),
                    migrateLibrary: () => this.migrateLegacyLibrary(connection, context.account),
                    invoke: async (safety) => { context.safety = safety; const method = Reflect.get(this, selected) as (client: Connection, context: ProductContext) => Promise<unknown>; return method.call(this, connection, context); },
                    activity: () => recordActivity(connection as PoolClient, context.account, context.body),
                    presence: () => this.core.heartbeatPresence(connection, context.account, context.body.active === true),
                    eventCursor: () => this.core.eventCursor(connection, context.account),
                });
                return new ProductDispatch(new PgProductDispatchUnit(this.db, scope)).execute(request);
            } });
    }
    get merchantPayments() { return (this.payments?.setup.newOrders.size ?? 0) > 0; }
    async migrate() { return this.core.migrate(); }
    startBackground() {
        if (this.dashboardSampler) return;
        this.dashboardSampler = setInterval(() => {
            const next = this.sampleDashboardPresence();
            this.sampling = Promise.allSettled([this.sampling, next]);
        }, 60000);
        this.dashboardSampler.unref();
    }
    async stopBackground() {
        clearInterval(this.dashboardSampler);
        this.dashboardSampler = undefined;
        await this.sampling;
    }
    async sampleDashboardPresence() { return this.core.sampleDashboardPresence(); }
    handle(input: ProductRequest) { return this.controller.handle(input); }
    enforcesRequestAccess(method: string, path: string) { return this.controller.enforcesRequestAccess(method, path); }
    watchEvents(accountId: string, listener: () => void) { return this.events.watch(accountId, listener); }
    async readEvents(account: ProductAccount, after: string | number) { return this.core.readEvents(account, after); }
    capabilities() {
        return {
            social: true,
            durable_events: true,
            manual_moderation: true,
            account_safety: true,
            payments: {
                mode: this.merchantPayments ? 'merchant' : 'sandbox',
                available: !!this.billing && (this.sandboxPayments || this.merchantPayments),
                real_payment: this.merchantPayments,
                real_withdrawal: false,
                ...(this.merchantPayments ? { channels: [...this.payments!.setup.newOrders] } : {}),
            },
            identity_verification: {
                available: false,
                reason: '未配置实名验证服务，年龄仅为用户自述。',
            },
            email_delivery: false,
            push_notifications: false,
            history_retention_days: 7,
        };
    }
    async account(c: Connection, accountId: unknown) { return this.core.account(c, accountId); }
    async event(c: Connection, accountId: string, kind: string, resourceId: string, payload: unknown = {}) { return this.core.event(c, accountId, kind, resourceId, payload); }
    async blocked(c: Connection, first: string, second: string) { return this.core.blocked(c, first, second); }
    async allowContact(c: Connection, accountId: string, targetId: string) { return this.core.allowContact(c, accountId, targetId); }
    async publication(c: Connection, account: ProductAccount, publicationId: unknown, { safety, metadataOnly = false }: {
        safety?: ProductSafety;
        metadataOnly?: boolean;
    } = {}) { return this.core.publication(c, account, publicationId, { safety, metadataOnly }); }
    async target(c: Connection, account: ProductAccount, type: string, targetId: string) { return this.core.target(c, account, type, targetId); }
    async enforce(account: ProductAccount, { kind = 'read', work, client, safety }: EnforceOptions & {
        client?: Connection;
    } = {}) { return this.core.enforce(account, { kind, work, client, safety }); }
    async safety(c: Connection, { account, method, body }: {
        account: ProductAccount;
        method: string;
        body: unknown;
    }) { return this.core.safety(c, { account, method, body }); }
    async requireBilling() {
        requireValue(this.billing, 'billing_unavailable', '账本服务未配置。', 503);
        return this.billing;
    }
    async verifyPin(c: Connection, account: ProductAccount, supplied: unknown) { return this.core.verifyPin(c, account, supplied); }
}
Object.assign(ProductService.prototype, socialMethods, libraryMethods, commerceMethods, operationMethods, walletMethods, paymentMethods, badgeMethods, noticeMethods, creatorMethods);
// Standalone migration entry point for the application startup sequence.
export const migrateProduct = (db: Database) => new ProductService(db, { background: false }).migrate();

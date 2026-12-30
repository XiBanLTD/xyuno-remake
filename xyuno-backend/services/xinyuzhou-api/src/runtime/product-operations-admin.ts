import {modelSignalReaderForDatabase} from './model-signals.js';
import { PgBadgeRepository } from '../data/repositories/badges.js';
import { PgPromptBindingRepository } from '../data/repositories/prompt-bindings.js';
import { PgLabelPromptRepository } from '../data/repositories/guardrail-label-prompts.js';
import { PgPromptTestRepository } from '../data/repositories/prompt-tests.js';
import type { PromptTestHost } from '../business/ports/prompt-tests.js';
import { PgNoticeRepository } from '../data/repositories/notices.js';
import { Notices } from '../business/notices/service.js';
import { noticeRewards } from './product-notices.js';
import { PgCreatorRevenueRepository } from '../data/repositories/creator-revenue.js';
import { CreatorSettlement } from '../business/creators/settlement.js';
import {activeSnapshot, type ModelTarget} from '../business/model-sync.js';
import {readAuthorizedModelSnapshot} from '../data/model-sync.js';
import {createContentProvenance} from './content-provenance.js';
import {contentProvenanceAdmin,contentProvenancePath} from '../api/content-provenance/admin.js';
import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
import { ProductAdminOperations, priceModelSignals } from '../business/product/operations-admin.js';
import { PgAdminOperationsRepository } from '../data/repositories/product-operations-admin.js';
import type { AdminScope, AdminActor, AdminResource, AdminBilling, AdminResult, AdminReadRequest, AdminWriteRequest, AdminPreview } from '../business/ports/product-operations-admin.js';
import { adminRequest, adminQuery, adminSearch, type LegacyAdminRequest } from '../api/product/operations-admin.js';
import { requireValue } from '../business/rules.js';
import { legacyAsync } from '../api/failures.js';
import { ruleAsync } from '../api/conversations/legacy-errors.js';
import { fingerprint } from './transactions.js';
import { PgDashboardSnapshots } from '../data/repositories/dashboard-snapshots.js';
import { PgDashboardRepository } from '../data/repositories/product-dashboard.js';
import { readDashboardSnapshot, changeDashboardSettings } from '../business/product/dashboard-snapshots.js';
import { dashboardWrite } from './product-dashboard.js';
import { betaAccountsRead, betaAccountsWrite, changeAccountStatus } from './product-accounts.js';
type BillingAccount = {
    id: string;
    tenant_id: string;
    upstream_user_id: string | null;
};
interface LegacyBilling {
    schema: string;
    wallets: {
        readPurposePrices(options: { client: PoolClient }): Promise<unknown>;
        publishPurposePrices(actor: string, body: unknown, options: { client: PoolClient }): Promise<unknown>;
        readBenefits(options: { client: PoolClient }): Promise<unknown>;
        publishBenefits(actor: string, body: unknown, options: { client: PoolClient }): Promise<unknown>;
    };
    wallet(account: BillingAccount, options: {
        client: PoolClient;
    }): Promise<unknown>;
    entries(account: BillingAccount, options: {
        client: PoolClient;
        limit: number;
        kinds?:string;
        cursor?: string;
    }): Promise<unknown>;
    prices(options: {
        client: PoolClient;
    }): Promise<AdminResult>;
    setPrice(model: unknown, price: Record<string, unknown>, actor: AdminActor, options: {
        client: PoolClient;
    }): Promise<AdminResult>;
    credit(account: BillingAccount, options: {
        client: PoolClient;
        operationId: string;
        amount: number;
        reason: string;
        metadata?: Record<string,unknown>;
    }): Promise<Record<string,unknown>>;
}
interface LegacyAdminHost {
    promptTest?: PromptTestHost;
    modelTarget?: ModelTarget;
    events?: { channel: string };
    billing?: { schema: string } | null;
    payments?: import('./payments.js').PaymentRuntime | null;
    db: Database;
    requireBilling(): Promise<LegacyBilling>;
    event(client: PoolClient, ...args: Parameters<AdminScope['event']>): Promise<unknown>;
    invitePolicy(client: PoolClient, tenant: string): Promise<AdminResult>;
    capabilities(): AdminResult;
    adminCatalog(client: PoolClient, input: Parameters<AdminScope['related']['adminCatalog']>[0]): Promise<AdminResult>;
    adminActivity(client: PoolClient, input: Parameters<AdminScope['related']['adminActivity']>[0]): Promise<AdminResult>;
    works?: {
        assets?: {
            storage?: {
                sign(key: string): Promise<string>;
            };
            references(client: PoolClient, ...args: Parameters<NonNullable<AdminScope['assets']>['references']>): Promise<unknown>;
        };
    };
}
/** The audit record names the published version, so the result carries it as its id. */
const versioned = (policy: unknown) => ({ ...(policy as { revision: number }), id: String((policy as { revision: number }).revision) }) as AdminResult;
function scope(host: LegacyAdminHost, client: PoolClient): AdminScope {
    let currentBilling: LegacyBilling | undefined;
    const assets = host.works?.assets;
    return {
        modelDistribution: host.modelTarget ? async () => {
            const snapshot = activeSnapshot(await readAuthorizedModelSnapshot(client, host.db.schema, host.modelTarget!), host.modelTarget!);
            return snapshot ? {state:'active',sequence:snapshot.sequence as string,models:(snapshot.models as {id:string;version:number;display_name:string;pricing_ref:string;guardrail_policy_ref:string}[]).map(model => ({id:model.id,version:model.version,display_name:model.display_name,pricing_ref:model.pricing_ref,guardrail_policy_ref:model.guardrail_policy_ref}))} : {state:'unavailable'};
        } : undefined,
        repository: new PgAdminOperationsRepository(client, () => currentBilling!.schema),
        requireBilling: () => ruleAsync(async () => {
            const billing = await host.requireBilling();
            currentBilling = billing;
            return {
                wallet: (account, options) => billing.wallet(account, { ...options, client }), entries: (account, options) => billing.entries(account, { ...options, client }), prices: options => billing.prices({ ...options, client }), setPrice: (model, price, actor, options) => billing.setPrice(model, price, actor, { ...options, client }),
                wallets: { readPurposePrices: async () => versioned(await billing.wallets.readPurposePrices({ client })), publishPurposePrices: async (actor, body) => versioned(await billing.wallets.publishPurposePrices(actor.id, body, { client })),
                    readBenefits: async () => versioned(await billing.wallets.readBenefits({ client })), publishBenefits: async (actor, body) => versioned(await billing.wallets.publishBenefits(actor.id, body, { client })) },
                credit: (account, options) => billing.credit(account, { ...options, client }),
            } satisfies AdminBilling;
        }),
        payments: host.payments ? (() => { const p = host.payments; const run = <T>(work: (s: ReturnType<typeof p.unit.scopeFor>) => Promise<T>) => ruleAsync(() => work(p.unit.scopeFor(client))); return {
            conclude: (actor, tenant, id, body) => run(s => p.service.conclude(s, actor.id, id, body, tenant)) as Promise<AdminResult>,
            offers: tenant => run(s => p.service.offers(s, tenant)) as Promise<AdminResult>,
            publishOffers: (actor, tenant, body) => run(s => p.service.publishOffers(s, actor.id, tenant, body)) as Promise<AdminResult>,
        }; })() : undefined,
        badges: new PgBadgeRepository(client),
        promptBindings: new PgPromptBindingRepository(client),
        labelPrompts: new PgLabelPromptRepository(client),
        promptTests: host.promptTest ? { host: host.promptTest, jobs: new PgPromptTestRepository(client) } : undefined,
        notices: new Notices(new PgNoticeRepository(client, host.events?.channel), noticeRewards(async () => await host.requireBilling() as never, client)),
        creators: host.billing ? new CreatorSettlement(new PgCreatorRevenueRepository(client, host.billing.schema)) : undefined,
        event: (...args) => ruleAsync(() => host.event(client, ...args)),
        assets: assets ? { storage: assets.storage, references: (...args) => ruleAsync(() => assets.references(client, ...args)) } : undefined,
        related: {
            dashboardRead: input => readDashboardSnapshot(new PgDashboardRepository(client), new PgDashboardSnapshots(client), input.actor, input.tenant, input.query),
            dashboardSettings: async actor => ({...await new PgDashboardSnapshots(client).settings(), can_edit: actor.role === 'superadmin'}),
            changeDashboardSettings: async (actor, body) => ({...await changeDashboardSettings(new PgDashboardSnapshots(client), actor, body)}),
            dashboardWrite: input => ruleAsync(() => dashboardWrite(client, { ...input, body: input.body as Record<string, unknown> })) as Promise<AdminResult>,
            accountsRead: input => ruleAsync(() => betaAccountsRead(client, { ...input, query: adminSearch(input.query) })) as Promise<AdminResult>,
            accountsWrite: input => ruleAsync(() => betaAccountsWrite(client, input)) as Promise<AdminResult>,
            changeAccountStatus: (actor, target, status, reason) => ruleAsync(() => changeAccountStatus(client, actor, target, status, reason as string)),
            invitePolicy: tenant => ruleAsync(() => host.invitePolicy(client, tenant)), capabilities: () => host.capabilities(),
            adminCatalog: input => ruleAsync(() => host.adminCatalog(client, input)), adminActivity: input => ruleAsync(() => host.adminActivity(client, input)),
        },
    };
}
function service(host: LegacyAdminHost) { return new ProductAdminOperations({ transaction: (run,options) => host.db.transaction(client => run(scope(host, client)),options), fingerprint }); }
const resources: Record<string, AdminResource> = { product_reviews: 'reviews', product_creators: 'creators', product_reports: 'reports', product_tickets: 'tickets', product_withdrawals: 'withdrawals', product_participations: 'participations', product_earnings: 'earnings' };
export const adminOperationMethods = {
    async adminHandle(this: LegacyAdminHost, input: LegacyAdminRequest) { if(contentProvenancePath.test(input.path)) return legacyAsync(()=>contentProvenanceAdmin(createContentProvenance(this.db,this.works?.assets?.storage),input)); const request = adminRequest(input); return request ? legacyAsync(async () => {
            const result = await service(this).adminHandle(request);
            if (request.route.action.kind === 'read' && request.route.action.operation.name === 'prices' && request.route.action.operation.root && this.modelTarget && result) {
                return priceModelSignals(result, await modelSignalReaderForDatabase(this.db).read(this.modelTarget.tenant_id));
            }
            return result;
        }) : undefined; },
    adminRead(this: LegacyAdminHost, client: PoolClient, input: Omit<AdminReadRequest, 'query'> & {
        query: URLSearchParams;
    }) { return legacyAsync(() => service(this).adminRead(scope(this, client), { ...input, query: adminQuery(input.query) })); },
    adminWrite(this: LegacyAdminHost, client: PoolClient, input: AdminWriteRequest) { return legacyAsync(() => service(this).adminWrite(scope(this, client), input)); },
    adminOwned(this: LegacyAdminHost, client: PoolClient, actor: AdminActor, table: string, id: string, accountColumn = 'account_id') { return legacyAsync(async () => { requireValue(Object.hasOwn(resources, table), 'invalid_resource', '不支持的运营资源。'); requireValue(['account_id', 'target_account_id'].includes(accountColumn), 'invalid_resource', '不支持的归属字段。'); return service(this).adminOwned(scope(this, client), actor, resources[table], id); }); },
    reviewAssets(this: LegacyAdminHost, client: PoolClient, review: AdminPreview) { return legacyAsync(() => service(this).reviewAssets(scope(this, client), review)); },
    publicationStats(this: LegacyAdminHost, client: PoolClient, actor: AdminActor, id: string) { return legacyAsync(() => service(this).publicationStats(scope(this, client), actor, id)); },
    takedownPublication(this: LegacyAdminHost, client: PoolClient, actor: AdminActor, id: string, reason: unknown, revision?: unknown) { return legacyAsync(() => service(this).takedownPublication(scope(this, client), actor, id, reason, revision)); },
    decideReview(this: LegacyAdminHost, client: PoolClient, actor: AdminActor, id: string, body: unknown) { return legacyAsync(() => service(this).decideReview(scope(this, client), actor, id, body)); },
};

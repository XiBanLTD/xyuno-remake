import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
import { ProductOperations } from '../business/product/operations.js';
import { ProductCore } from '../business/product/core.js';
import { PgProductCoreRepository, PgProductCoreUnitOfWork } from '../data/repositories/product-core.js';
import { PgOperationsRepository } from '../data/repositories/product-operations.js';
import type { OperationRequest, OperationsScope, PublicationInput } from '../business/ports/product-operations.js';
import type { ProductAccount } from '../business/ports/product-core.js';
import type { WorkContent } from '../business/ports/works.js';
import { legacyAsync } from '../api/failures.js';
import { legacyPinOutcome } from '../api/product/committed-failure.js';
interface LegacyHost {
    db: Database;
    events: {
        channel: string;
    };
    thread(client: PoolClient, account: ProductAccount, id: string): Promise<unknown>;
    works?: {
        publish(client: PoolClient, account: ProductAccount, body: unknown): Promise<unknown>;
        assets?: {
            references(client: PoolClient, account: ProductAccount, kind: string, id: string, content: WorkContent, options: {
                publication?: boolean;
                additionalIds?: string[];
            }): Promise<unknown>;
            storage?: { sign(key: string): Promise<string> };
        };
    };
    billing?: {
        wallet(account: ProductAccount, options: {
            client: PoolClient;
        }): Promise<{
            held?: number | string;
        }>;
    };
}
function scope(host: LegacyHost, client: PoolClient): OperationsScope {
    const core = new ProductCore(new PgProductCoreUnitOfWork(host.db), host.events.channel), repository = new PgProductCoreRepository(client);
    const works = host.works, billing = host.billing, assets = works?.assets;
    return { repository: new PgOperationsRepository(client), core: { event: (accountId,kind,resourceId,payload) => core.event(repository,accountId,kind,resourceId,payload), enforce: (account, options) => core.enforce(account, options, repository), account: id => core.account(repository, id), target: (account, type, id) => core.target(repository, account, type, id as string), verifyPin: (account, pin) => core.verifyPin(repository, account, pin) }, thread: (account, id) => host.thread(client, account, id), works: works ? { publish: (account, body) => works.publish(client, account, body), assets: assets ? { references: (account, kind, id, content, options) => assets.references(client, account, kind, id, content, options), sign: assets.storage?.sign ? key => assets.storage!.sign(key) : undefined } : undefined } : undefined, billing: billing ? { wallet: account => billing.wallet(account, { client }) } : undefined };
}
const service = new ProductOperations();
export const creatorSupportMethods = {
    creatorApplications(this: LegacyHost, client: PoolClient, request: OperationRequest) { return legacyAsync(() => service.creatorApplications(scope(this, client), request)); },
    creatorReviews(this: LegacyHost, client: PoolClient, request: OperationRequest) { return legacyAsync(() => service.creatorReviews(scope(this, client), request)); },
    reports(this: LegacyHost, client: PoolClient, request: OperationRequest) { return legacyAsync(() => service.reports(scope(this, client), request)); },
    tickets(this: LegacyHost, client: PoolClient, request: OperationRequest) { return legacyAsync(() => service.tickets(scope(this, client), request)); },
    ticketDetail(this: LegacyHost, client: PoolClient, request: OperationRequest) { return legacyAsync(() => service.ticketDetail(scope(this, client), request)); },
    supportAttachment(this: LegacyHost, client: PoolClient, request: OperationRequest) { return legacyAsync(() => service.supportAttachment(scope(this, client), request)); },
    ticketReply(this: LegacyHost, client: PoolClient, request: OperationRequest) { return legacyAsync(() => service.ticketReply(scope(this, client), request)); },
    ticketAttachments(this: LegacyHost, client: PoolClient, account: ProductAccount, messageId: string, supplied?: unknown) { return legacyAsync(() => service.ticketAttachments(scope(this, client), account, messageId, supplied)); },
    submitPublication(this: LegacyHost, client: PoolClient, account: ProductAccount, input: PublicationInput) { return legacyAsync(() => service.submitPublication(scope(this, client), account, input)); },
    deactivate(this: LegacyHost, client: PoolClient, request: OperationRequest) { return legacyAsync(async () => legacyPinOutcome(await service.deactivate(scope(this, client), request))); },
};

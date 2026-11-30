import type { TaxonomySnapshotReader } from '../business/taxonomy/resolver.js';
import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
import { PgWorksRepository } from '../data/repositories/works.js';
import { WorksService } from '../business/works/service.js';
import type { WorkScope, WorkAccount, Safety, WorkProduct } from '../business/ports/works.js';
import { legacyAsync } from '../api/failures.js';
import type { AssetsService } from './assets.js';
type Connection = Database | PoolClient;
interface LegacyProduct {
    submitPublication(connection: Connection, ...args: Parameters<WorkProduct['submitPublication']>): ReturnType<WorkProduct['submitPublication']>;
    publication(connection: Connection, ...args: Parameters<WorkProduct['publication']>): ReturnType<WorkProduct['publication']>;
    enforce(account: WorkAccount, options: Parameters<WorkProduct['enforce']>[1] & {
        client: Connection;
    }): Promise<Safety>;
}
// Runtime binds shared transaction connections to concrete domain ports.
// The use case itself never receives a database client.
export class WorksFacade {
    product?: LegacyProduct;
    constructor(readonly db: Database, readonly assets: AssetsService, readonly taxonomy?: TaxonomySnapshotReader) { }
    scope(connection: Database | PoolClient = this.db): WorkScope {
        return { works: new PgWorksRepository(connection), assets: {
                privateAccess: (account, id) => this.assets.privateAccess(connection, account, id),
                resolve: (account, id) => this.assets.resolve(account, id),
                references: (account, kind, id, content, options) => this.assets.references(connection, account, kind, id, content, options),
                grant: (account, id, kind, resource) => this.assets.grant(connection, account, id, kind, resource),
            }, ...(this.product ? { product: {
                    submitPublication: (account, input) => this.product!.submitPublication(connection, account, input),
                    publication: (account, id, options) => this.product!.publication(connection, account, id, options),
                    enforce: (account, options) => this.product!.enforce(account, { ...options, client: connection }),
                } } : {}) };
    }
    preview(account: WorkAccount, body: unknown, id?: string) { return legacyAsync(() => new WorksService(this.scope(), this.taxonomy).preview(account, body, id)); }
    list(account: WorkAccount, page: {
        limit: number;
        cursor: string;
    }, kind: string | null, connection: Database | PoolClient = this.db) { return legacyAsync(() => { const scope = this.scope(connection); return new WorksService(scope, this.taxonomy).list(account, page, kind, scope); }); }
    discovery(account: WorkAccount, page: {
        limit: number;
        cursor: string;
    }, query = '', connection: Database | PoolClient = this.db) { return legacyAsync(() => { const scope = this.scope(connection); return new WorksService(scope, this.taxonomy).discovery(account, page, query, scope); }); }
    create(connection: Database | PoolClient, account: WorkAccount, body: unknown) { return legacyAsync(() => { const scope = this.scope(connection); return new WorksService(scope, this.taxonomy).create(scope, account, body); }); }
    update(connection: Database | PoolClient, account: WorkAccount, id: string, body: unknown) { return legacyAsync(() => { const scope = this.scope(connection); return new WorksService(scope, this.taxonomy).update(scope, account, id, body); }); }
    remove(connection: Database | PoolClient, account: WorkAccount, id: string, body: unknown) { return legacyAsync(() => { const scope = this.scope(connection); return new WorksService(scope, this.taxonomy).remove(scope, account, id, body); }); }
    snapshot(connection: Database | PoolClient, account: WorkAccount, id: string) { return legacyAsync(() => { const scope = this.scope(connection); return new WorksService(scope, this.taxonomy).snapshot(scope, account, id); }); }
    publish(connection: Database | PoolClient, account: WorkAccount, body: unknown) { return legacyAsync(() => { const scope = this.scope(connection); return new WorksService(scope, this.taxonomy).publish(scope, account, body); }); }
    publicationAuthorName(connection: Database | PoolClient, account: WorkAccount, id: string) { return legacyAsync(() => { const scope = this.scope(connection); return new WorksService(scope, this.taxonomy).publicationAuthorName(scope, account, id); }); }
    publicationUpdate(connection: Database | PoolClient, account: WorkAccount, id: string, body: unknown) { return legacyAsync(() => { const scope = this.scope(connection); return new WorksService(scope, this.taxonomy).publicationUpdate(scope, account, id, body); }); }
    publicGet(connection: Database | PoolClient, account: WorkAccount, id: string, lock = false, safety?: Safety) { return legacyAsync(() => { const scope = this.scope(connection); return new WorksService(scope, this.taxonomy).publicGet(scope, account, id, lock, safety); }); }
    copy(connection: Database | PoolClient, account: WorkAccount, id: string, body: unknown) { return legacyAsync(() => { const scope = this.scope(connection); return new WorksService(scope, this.taxonomy).copy(scope, account, id, body); }); }
}

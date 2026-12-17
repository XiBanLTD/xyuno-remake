import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
import { PgAssetRepository } from '../data/repositories/assets.js';
import { PgIdempotencyRepository } from '../data/repositories/idempotency.js';
import { AssetService } from '../business/assets/service.js';
import { BusinessError } from '../business/rules.js';
import { runMutation, MutationError } from '../business/idempotency/mutation.js';
import type { AssetAccount, AssetScope, AssetStorage, AssetContent, AssetReferences, AssetUnitOfWork } from '../business/ports/assets.js';
import { assetImageNormalizer } from './asset-storage.js';
import { UpstreamLegacyImages } from '../infrastructure/assets/legacy.js';
import { legacyAsync } from '../api/failures.js';
import { ruleAsync } from '../api/conversations/legacy-errors.js';
export { imageIds } from '../business/assets/images.js';
type Connection = Database | PoolClient;
export class AssetsService {
    product?: {
        enforce(account: AssetAccount, options: {
            client: Connection;
        }): Promise<unknown>;
    };
    private readonly service: AssetService;
    constructor(readonly db: Database, readonly storage: AssetStorage | null, readonly upstream: string) {
        const unit: AssetUnitOfWork = { repository: new PgAssetRepository(db), transaction: run => db.transaction(client => run(this.scope(client))), mutate: async <T>(account: AssetAccount, key: string, request: unknown, run: (scope: AssetScope) => Promise<T>): Promise<T> => {
                try {
                    return await runMutation({ run: operation => db.transaction(client => operation({ idempotency: new PgIdempotencyRepository(client), perform: () => run(this.scope(client)) })) }, account.id, key, request) as T;
                }
                catch (error) {
                    if (error instanceof MutationError)
                        throw new BusinessError(error.code === 'idempotency_conflict' ? 'conflict' : 'invalid', error.code, error.message);
                    throw error;
                }
            } };
        this.service = new AssetService(unit, storage, assetImageNormalizer, new UpstreamLegacyImages(upstream));
    }
    get collecting() { return this.service.collecting; }
    set collecting(value: boolean | undefined) { this.service.collecting = value; }
    private scope(connection: Connection): AssetScope { return { repository: new PgAssetRepository(connection), enforce: account => ruleAsync(async () => this.product?.enforce(account, { client: connection })) }; }
    privateAccess(c: Connection, account: AssetAccount, id: string) { return legacyAsync(() => this.service.privateAccess(this.scope(c), account, id)); }
    references(c: Connection, account: AssetAccount, kind: string, resource: string, content: AssetContent, options: AssetReferences = {}) { return legacyAsync(() => this.service.references(this.scope(c), account, kind, resource, content, options)); }
    grant(c: Connection, account: AssetAccount, id: string, kind: string, resource: string) { return legacyAsync(() => this.service.grant(this.scope(c), account, id, kind, resource)); }
    readable(account: AssetAccount, id: string) { return legacyAsync(() => this.service.readable(account, id)); }
    resolve(account: AssetAccount, id: string) { return legacyAsync(() => this.service.resolve(account, id)); }
    content(account: AssetAccount, id: string) { return legacyAsync(() => this.service.content(account, id)); }
    upload(account: AssetAccount, key: unknown, body: unknown) { return legacyAsync(() => this.service.upload(account, key, body)); }
    stageGeneration(tenant:string,account:string,key:unknown,data:unknown,audio=false) {
        return legacyAsync(()=>this.service.upload({id:account},key,{data},tenant,audio));
    }
    readLegacy(account: AssetAccount, id: unknown) { return legacyAsync(() => this.service.readLegacy(account, id)); }
    remove(c: Connection, account: AssetAccount, id: string, body: unknown) { return legacyAsync(() => this.service.remove(this.scope(c), account, id, body)); }
    collect() { return legacyAsync(() => this.service.collect()); }
}

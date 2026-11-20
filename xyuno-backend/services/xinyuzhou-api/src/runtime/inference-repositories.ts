import type { Database } from '../data/database.js';
import type { PoolClient } from 'pg';
import { domainAsync } from '../infrastructure/inference/errors.js';
import { PgModelsRepository } from '../data/repositories/inference-models.js';
import type { ModelsRepository } from '../business/ports/inference-repositories.js';
import { PgProviderLeasesRepository } from '../data/repositories/inference-provider-leases.js';
import type { ProviderLeasesRepository } from '../business/ports/inference-repositories.js';
import { PgProviderExecutionsRepository } from '../data/repositories/inference-http-provider.js';
import type { ProviderExecutionsRepository } from '../business/ports/inference-repositories.js';
export function modelsRepository(connection: Database | PoolClient): ModelsRepository {
    const source = new PgModelsRepository(connection);
    return {
        configurations: (...args) => domainAsync(() => source.configurations(...args)),
        lockConfiguration: (...args) => domainAsync(() => source.lockConfiguration(...args)),
        saveProvider: (...args) => domainAsync(() => source.saveProvider(...args)),
        lockModel: (...args) => domainAsync(() => source.lockModel(...args)),
        providerExists: (...args) => domainAsync(() => source.providerExists(...args)),
        modelExists: (...args) => domainAsync(() => source.modelExists(...args)),
        saveModel: (...args) => domainAsync(() => source.saveModel(...args)),
        available: (...args) => domainAsync(() => source.available(...args)),
        resolve: (...args) => domainAsync(() => source.resolve(...args)),
    };
}
export function modelsUnit(db: Database) { return { repository: modelsRepository(db), transaction: <T>(run: (repo: ModelsRepository) => Promise<T>) => domainAsync(() => db.transaction(c => run(modelsRepository(c)))) }; }
export function providerLeasesRepository(connection: Database | PoolClient): ProviderLeasesRepository {
    const source = new PgProviderLeasesRepository(connection);
    return {
        lockProvider: (...args) => domainAsync(() => source.lockProvider(...args)),
        lockExecution: (...args) => domainAsync(() => source.lockExecution(...args)),
        expire: (...args) => domainAsync(() => source.expire(...args)),
        hasLease: (...args) => domainAsync(() => source.hasLease(...args)),
        used: (...args) => domainAsync(() => source.used(...args)),
        insert: (...args) => domainAsync(() => source.insert(...args)),
        renew: (...args) => domainAsync(() => source.renew(...args)),
        submit: (...args) => domainAsync(() => source.submit(...args)),
        release: (...args) => domainAsync(() => source.release(...args)),
        releaseCompleted: (...args) => domainAsync(() => source.releaseCompleted(...args)),
    };
}
export function providerLeasesUnit(db: Database) { return { repository: providerLeasesRepository(db), transaction: <T>(run: (repo: ProviderLeasesRepository) => Promise<T>) => domainAsync(() => db.transaction(c => run(providerLeasesRepository(c)))) }; }
export function providerExecutionsRepository(connection: Database | PoolClient): ProviderExecutionsRepository {
    const source = new PgProviderExecutionsRepository(connection);
    return {
        observeGatewayUsage: (...args) => domainAsync(() => source.observeGatewayUsage(...args)),
        prepare: (...args) => domainAsync(() => source.prepare(...args)),
        execution: (...args) => domainAsync(() => source.execution(...args)),
        complete: (...args) => domainAsync(() => source.complete(...args)),
        saveResponse: (...args) => domainAsync(() => source.saveResponse(...args)),
        fail: (...args) => domainAsync(() => source.fail(...args)),
        exists: (...args) => domainAsync(() => source.exists(...args)),
    };
}
export function providerExecutionsUnit(db: Database) { return { repository: providerExecutionsRepository(db), transaction: <T>(run: (repo: ProviderExecutionsRepository) => Promise<T>) => domainAsync(() => db.transaction(c => run(providerExecutionsRepository(c)))) }; }

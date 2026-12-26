import type { Database } from '../data/database.js';
import type { PoolClient } from 'pg';
import { domainAsync } from '../infrastructure/inference/errors.js';
import { PgModelsRepository } from '../data/repositories/inference-models.js';
import type { ModelsRepository } from '../business/ports/inference-repositories.js';
import { PgProviderLeasesRepository } from '../data/repositories/inference-provider-leases.js';
import type { ProviderLeasesRepository } from '../business/ports/inference-repositories.js';
import { PgProviderExecutionsRepository } from '../data/repositories/inference-http-provider.js';
import type { ProviderExecutionsRepository } from '../business/ports/inference-repositories.js';
import { mapRepository } from './map-repository.js';
const modelsKeys: Record<keyof ModelsRepository, true> = {
    configurations: true,
    lockConfiguration: true,
    saveProvider: true,
    lockModel: true,
    providerExists: true,
    modelExists: true,
    saveModel: true,
    available: true,
    resolve: true,
};
export function modelsRepository(connection: Database | PoolClient): ModelsRepository {
    return mapRepository<ModelsRepository>(new PgModelsRepository(connection), modelsKeys, domainAsync);
}
export function modelsUnit(db: Database) { return { repository: modelsRepository(db), transaction: <T>(run: (repo: ModelsRepository) => Promise<T>) => domainAsync(() => db.transaction(c => run(modelsRepository(c)))) }; }
const providerLeasesKeys: Record<keyof ProviderLeasesRepository, true> = {
    lockProvider: true,
    lockExecution: true,
    expire: true,
    hasLease: true,
    used: true,
    insert: true,
    renew: true,
    submit: true,
    release: true,
    releaseCompleted: true,
};
export function providerLeasesRepository(connection: Database | PoolClient): ProviderLeasesRepository {
    return mapRepository<ProviderLeasesRepository>(new PgProviderLeasesRepository(connection), providerLeasesKeys, domainAsync);
}
export function providerLeasesUnit(db: Database) { return { repository: providerLeasesRepository(db), transaction: <T>(run: (repo: ProviderLeasesRepository) => Promise<T>) => domainAsync(() => db.transaction(c => run(providerLeasesRepository(c)))) }; }
const providerExecutionsKeys: Record<keyof ProviderExecutionsRepository, true> = {
    observeGatewayUsage: true,
    prepare: true,
    execution: true,
    complete: true,
    saveResponse: true,
    fail: true,
    exists: true,
};
export function providerExecutionsRepository(connection: Database | PoolClient): ProviderExecutionsRepository {
    return mapRepository<ProviderExecutionsRepository>(new PgProviderExecutionsRepository(connection), providerExecutionsKeys, domainAsync);
}
export function providerExecutionsUnit(db: Database) { return { repository: providerExecutionsRepository(db), transaction: <T>(run: (repo: ProviderExecutionsRepository) => Promise<T>) => domainAsync(() => db.transaction(c => run(providerExecutionsRepository(c)))) }; }

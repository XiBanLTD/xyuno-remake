import { ProviderLeases } from './inference-leases.js';
import type { Database } from '../data/database.js';
import { HttpProviderInference as ProviderBusiness, InferenceService as SelectionBusiness } from '../business/inference/http-provider.js';
import { ProviderLeases as LeaseBusiness } from '../business/inference/provider-leases.js';
import { providerExecutionsRepository, providerLeasesUnit } from './inference-repositories.js';
import { HttpProviderTransport } from '../infrastructure/inference/provider-transport.js';
import { domainAsync } from '../infrastructure/inference/errors.js';
import { inferenceAsync } from '../api/inference/errors.js';
import type { ModelRegistryPort, GatewayPort, InferenceCredential, InferenceStrategy } from '../business/ports/inference.js';
interface Options {
    db: Database;
    registry: ModelRegistryPort;
    gateway: GatewayPort;
    credential: InferenceCredential;
    timeout?: number;
}
export class HttpProviderInference extends ProviderBusiness {
    readonly db: Database;
    readonly leases: ProviderLeases;
    constructor({ db, registry, gateway, credential, timeout = 180000 }: Options) { super({ repository: providerExecutionsRepository(db) }, { resolve: (...args) => domainAsync(() => registry.resolve(...args)), assertAdmission: (...args) => domainAsync(async () => { await registry.assertAdmission?.(...args); }) }, { json: (...args) => domainAsync(() => gateway.json(...args)) }, credential, new HttpProviderTransport(), new LeaseBusiness(providerLeasesUnit(db), timeout), timeout); this.db = db; this.leases = new ProviderLeases(db, timeout); }
    override policy(...args: Parameters<ProviderBusiness['policy']>) { return inferenceAsync(() => super.policy(...args)); }
    override budget(...args: Parameters<ProviderBusiness['budget']>) { return inferenceAsync(() => super.budget(...args)); }
    override generate(...args: Parameters<ProviderBusiness['generate']>) { return inferenceAsync(() => super.generate(...args)); }
    override cancel(...args: Parameters<ProviderBusiness['cancel']>) { return inferenceAsync(() => super.cancel(...args)); }
}
const strategy = (source: InferenceStrategy): InferenceStrategy => ({ budget: (...args) => domainAsync(() => source.budget(...args)), generate: (...args) => domainAsync(() => source.generate(...args)), cancel: (...args) => domainAsync(() => source.cancel(...args)) });
export class InferenceService extends SelectionBusiness {
    constructor(lingxin: InferenceStrategy, external: InferenceStrategy & {
        db: Database;
    }) { super(strategy(lingxin), strategy(external), providerExecutionsRepository(external.db)); }
    override budget(...args: Parameters<SelectionBusiness['budget']>) { return inferenceAsync(() => super.budget(...args)); }
    override generate(...args: Parameters<SelectionBusiness['generate']>) { return inferenceAsync(() => super.generate(...args)); }
    override cancel(...args: Parameters<SelectionBusiness['cancel']>) { return inferenceAsync(() => super.cancel(...args)); }
}
export { estimatedTokens, messageTokens } from '../business/inference/http-provider.js';

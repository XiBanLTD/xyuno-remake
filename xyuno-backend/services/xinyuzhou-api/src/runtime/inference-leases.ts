import type { Database } from '../data/database.js';
import { ProviderLeases as LeaseBusiness } from '../business/inference/provider-leases.js';
import { providerLeasesUnit } from './inference-repositories.js';
import { inferenceAsync } from '../api/inference/errors.js';
export class ProviderLeases extends LeaseBusiness {
    constructor(readonly db: Database, timeout: number) { super(providerLeasesUnit(db), timeout); }
    override acquire(...args: Parameters<LeaseBusiness['acquire']>) { return inferenceAsync(() => super.acquire(...args)); }
    override submit(...args: Parameters<LeaseBusiness['submit']>) { return inferenceAsync(() => super.submit(...args)); }
    override release(...args: Parameters<LeaseBusiness['release']>) { return inferenceAsync(() => super.release(...args)); }
    override releaseCompleted(...args: Parameters<LeaseBusiness['releaseCompleted']>) { return inferenceAsync(() => super.releaseCompleted(...args)); }
}

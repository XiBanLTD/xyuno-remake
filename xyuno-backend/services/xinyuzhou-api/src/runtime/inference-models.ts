import { Procurement } from '../business/inference/procurement.js';
import { PgProcurement } from '../data/repositories/procurement.js';
import { deepSeekBalance } from '../infrastructure/inference/purchase-balance.js';
import type { Database } from '../data/database.js';
import type { InferenceCredential } from '../business/ports/inference.js';
import { ModelRegistry as ModelBusiness } from '../business/inference/models.js';
import { ModelRegistryController } from '../api/inference/models.js';
import { ModelAuthorization } from '../infrastructure/inference/model-authorization.js';
import { modelsUnit } from './inference-repositories.js';
export class ModelRegistry extends ModelRegistryController {
    constructor(readonly db: Database, readonly credential: InferenceCredential, readonly management = 'http://127.0.0.1:19090') {
        const billing = db.schema === 'webapp2' ? 'billing' : db.schema.slice(0,54) + '_billing';
        const procurement = new Procurement({
            read: new PgProcurement(db, billing),
            transaction: fn => db.transaction(c => fn(new PgProcurement(c, billing))),
        }, deepSeekBalance(credential));
        super(new ModelBusiness(modelsUnit(db), credential), new ModelAuthorization(management), procurement);
    }
}

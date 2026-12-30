import { resolveProviderBindings } from './model-provider-bindings.js';
import { PgModelsRepository } from '../data/repositories/inference-models.js';
import type { InferenceCredential } from '../business/ports/inference.js';
import {gatewayModelRoute} from '../business/inference/model-admission.js';
import { inferenceAsync } from '../api/inference/errors.js';
import type { AdmissionSnapshot } from '../business/inference/model-admission.js';
import { ModelAdmission } from '../business/inference/model-admission.js';
import type { InferenceAccount } from '../business/ports/inference.js';
import type { ModelTarget } from '../business/model-sync.js';
import type { Database } from '../data/database.js';
import { readActiveModelSnapshot } from './model-sync.js';

export function runtimeModelAdmission(db: Database, target: ModelTarget, credential: InferenceCredential) {
    return new ModelAdmission(
        async () => await readActiveModelSnapshot(db.pool, db.schema, target) as AdmissionSnapshot | null,
        snapshot => resolveProviderBindings(
            snapshot,
            ids => new PgModelsRepository(db).bindingProviders(ids),
            value => credential.open(value),
        ),
    );
}

/** The gateway's reserved model has a fixed route, independent of external provider rows. */
export {gatewayModelRoute} from '../business/inference/model-admission.js';

export function admittedInference(source: import('./application.js').RuntimeInference, admission: ModelAdmission, registry: {
    resolve(account: InferenceAccount, model: unknown, configuration: string): Promise<unknown>;
}, effectiveConfiguration?: (account: InferenceAccount, configuration: string, signal?: AbortSignal) => Promise<string>): import('./application.js').RuntimeInference {
    async function check(account: InferenceAccount | null, model: string, configuration: string, request?: import('../business/ports/inference.js').InferenceRequest) {
        if (!account) throw new Error('Inference account is required');
        if (model === gatewayModelRoute.id) {
            const capabilities = ['text', ...(request?.audio?.input ? ['audio_input'] : []), ...(request?.audio?.output ? ['audio_output'] : [])];
            await admission.assert(account, gatewayModelRoute, configuration, capabilities);
        } else await registry.resolve(account, model, configuration);
    }
    return {
        moderate: source.moderate,
        review: source.review ? (account, request, options, result) => inferenceAsync(async () => {
            if (effectiveConfiguration && account) options = {...options,configuration:await effectiveConfiguration(account,options.configuration,options.signal)};
            await check(account, (request as {model?:string}).model ?? gatewayModelRoute.id, options.configuration);
            await source.review!(account,request,options,result);
        }) : undefined,
        budget: (...args) => inferenceAsync(async () => {
            if (effectiveConfiguration) args[1] = await effectiveConfiguration(args[0], args[1], args[2]);
            await check(args[0], args[3] ?? gatewayModelRoute.id, args[1]);
            return source.budget(...args);
        }),
        generate: (...args) => inferenceAsync(async () => {
            const request = args[1] as import('../business/ports/inference.js').InferenceRequest;
            if (effectiveConfiguration && args[0]) args[2] = {...args[2], configuration: await effectiveConfiguration(args[0], args[2].configuration, args[2].signal)};
            await check(args[0], request.model ?? gatewayModelRoute.id, args[2].configuration, request);
            return source.generate(...args);
        }),
        cancel: (...args) => source.cancel(...args),
    };
}

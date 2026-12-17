import { BusinessError } from '../business/rules.js';
import type {ModelAdmission} from '../business/inference/model-admission.js';
import {gatewayModelRoute} from '../business/inference/model-admission.js';
import { LingxinInference as GatewayBusiness } from '../business/inference/service.js';
import { generateMedia as mediaBusiness } from '../business/inference/media.js';
import { OggOpusOutput as OggBusiness } from '../business/inference/ogg.js';
import { GatewayJson } from '../infrastructure/inference/gateway.js';
import { mediaConnection } from '../infrastructure/inference/media-socket.js';
import { inferenceAsync, inferenceResult } from '../api/inference/errors.js';
import type { InferenceCredential, InferenceAccount, InferenceRequest, InferenceOptions } from '../business/ports/inference.js';
interface Options {
    upstream: string;
    credential: InferenceCredential;
    timeout?: number;
    admission?: ModelAdmission;
}
export function generateMedia(gateway: Options, account: InferenceAccount, request: InferenceRequest, options: InferenceOptions) { return inferenceAsync(() => mediaBusiness(mediaConnection(gateway.upstream, gateway.credential, gateway.timeout ?? 180000), account, request, options)); }
export class OggOpusOutput extends OggBusiness {
    override append(data: Buffer) { return inferenceResult(() => super.append(data)); }
    override finish() { return inferenceResult(() => super.finish()); }
    override invalid(): never { return inferenceResult(() => super.invalid()); }
}
export class LingxinInference extends GatewayBusiness {
    readonly admission?: ModelAdmission;
    readonly upstream: string;
    readonly credential: InferenceCredential;
    constructor({ upstream, credential, timeout = 180000, admission }: Options) { super(new GatewayJson(upstream, credential), { generate: (account, request, options) => mediaBusiness(mediaConnection(upstream, credential, timeout), account, request, options) }, timeout, admission ? async (account, request, configuration, signal, admissionVersion) => {
        const policy = await this.json('/internal/v1/execution-policy', account, {configuration, signal});
        await admission.assert(account, gatewayModelRoute, policy.configuration_id, ['text', ...(request.audio?.input ? ['audio_input'] : []), ...(request.audio?.output ? ['audio_output'] : [])]);
        if (admissionVersion !== undefined && (await admission.current())?.models.find(row => row.id === gatewayModelRoute.id)?.version !== admissionVersion) throw new BusinessError('conflict', 'model_not_available', '模型发布版本已更新，请重试。');
        return policy.configuration_id;
    } : undefined); this.admission = admission; this.upstream = upstream; this.credential = credential; }
    override json(...args: Parameters<GatewayBusiness['json']>) { return inferenceAsync(() => super.json(...args)); }
    override budget(...args: Parameters<GatewayBusiness['budget']>) { return inferenceAsync(async () => {
        if (this.admission) {
            const policy = await this.json('/internal/v1/execution-policy', args[0], {configuration: args[1], signal: args[2]});
            await this.admission.assert(args[0], gatewayModelRoute, policy.configuration_id);
            args[1] = policy.configuration_id;
        }
        return super.budget(...args);
    }); }
    override generate(...args: Parameters<GatewayBusiness['generate']>) { return inferenceAsync(() => super.generate(...args)); }
    override execute(...args: Parameters<GatewayBusiness['execute']>) { return inferenceAsync(() => super.execute(...args)); }
    override cancel(...args: Parameters<GatewayBusiness['cancel']>) { return inferenceAsync(() => super.cancel(...args)); }
}

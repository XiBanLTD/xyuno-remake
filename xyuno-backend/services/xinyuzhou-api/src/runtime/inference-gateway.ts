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
}
export function generateMedia(gateway: Options, account: InferenceAccount, request: InferenceRequest, options: InferenceOptions) { return inferenceAsync(() => mediaBusiness(mediaConnection(gateway.upstream, gateway.credential, gateway.timeout ?? 180000), account, request, options)); }
export class OggOpusOutput extends OggBusiness {
    override append(data: Buffer) { return inferenceResult(() => super.append(data)); }
    override finish() { return inferenceResult(() => super.finish()); }
    override invalid(): never { return inferenceResult(() => super.invalid()); }
}
export class LingxinInference extends GatewayBusiness {
    readonly upstream: string;
    readonly credential: InferenceCredential;
    constructor({ upstream, credential, timeout = 180000 }: Options) { super(new GatewayJson(upstream, credential), { generate: (account, request, options) => mediaBusiness(mediaConnection(upstream, credential, timeout), account, request, options) }, timeout); this.upstream = upstream; this.credential = credential; }
    override json(...args: Parameters<GatewayBusiness['json']>) { return inferenceAsync(() => super.json(...args)); }
    override budget(...args: Parameters<GatewayBusiness['budget']>) { return inferenceAsync(() => super.budget(...args)); }
    override generate(...args: Parameters<GatewayBusiness['generate']>) { return inferenceAsync(() => super.generate(...args)); }
    override execute(...args: Parameters<GatewayBusiness['execute']>) { return inferenceAsync(() => super.execute(...args)); }
    override cancel(...args: Parameters<GatewayBusiness['cancel']>) { return inferenceAsync(() => super.cancel(...args)); }
}

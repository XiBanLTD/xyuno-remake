import type { Procurement } from '../../business/inference/procurement.js';
import { requireValue } from '../../business/rules.js';
import type { IncomingMessage } from 'node:http';
import type { ModelRegistry } from '../../business/inference/models.js';
import type { InferenceAccount } from '../../business/ports/inference.js';
import { inferenceAsync } from './errors.js';
export class ModelRegistryController {
    constructor(readonly service: ModelRegistry, private readonly authorization: {
        authorize(value: string | undefined): Promise<unknown>;
    }, readonly procurement?: Procurement) { }
    admin(request: Pick<IncomingMessage, 'headers'>) { return inferenceAsync(async () => { requireValue(/^Bearer [^\s]{8,1024}$/.test(request.headers.authorization || ''), 'invalid_api_key', '请输入管理令牌。', 'unauthorized'); return this.service.authorize(await this.authorization.authorize(request.headers.authorization)); }); }
    async manage(request: Pick<IncomingMessage, 'headers' | 'method'>, path: string, body: unknown) { await this.admin(request);
        // Concatenate so a leading `//` stays in pathname instead of becoming a host (legacy models.mjs split the raw path).
        const url = new URL('http://localhost' + path), parts = url.pathname.split('/').filter(Boolean);
        if (parts[0] === 'models' && parts[1]) {
            // Public model IDs permit colons, which the admin client URL-encodes.
            parts[1] = parts[1].replace(/%3A/ig, ':');
        }
        if(this.procurement && ['procurement','supplier-costs'].includes(parts[0]))
            return inferenceAsync(()=>this.procurement!.handle(parts,request.method || 'GET',body,url.searchParams,request.headers['idempotency-key'] as string | undefined));
        const operation = request.method === 'GET' ? 'read' : request.method === 'POST' ? 'create' : request.method === 'PATCH' ? 'update' : 'unsupported'; return inferenceAsync(() => this.service.manage(parts, operation, body)); }
    available(account: InferenceAccount, configuration: string) { return inferenceAsync(() => this.service.available(account, configuration)); }
    resolve(account: InferenceAccount, model: unknown, configuration: string) { return inferenceAsync(() => this.service.resolve(account, model, configuration)); }
}

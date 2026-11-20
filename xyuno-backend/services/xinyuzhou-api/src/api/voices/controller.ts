import { fields } from '../../business/rules.js';
import { VoiceUseCase, uuid } from '../../business/voices/service.js';
import type { VoiceAccount } from '../../business/ports/voices.js';
export interface VoiceHandleRequest {
    account: VoiceAccount;
    method: string;
    path: string;
    body?: unknown;
    requestId?: unknown;
}
export class VoiceController {
    constructor(private readonly service: VoiceUseCase) { }
    async handle({ account, method, path, body = {}, requestId }: VoiceHandleRequest) {
        path = path.replace(/^\/api\/v1(?=\/)/, '').replace(/\/$/, '');
        if (path === '/voices' && method === 'GET')
            return this.service.list(account);
        if (path === '/voices/capabilities' && method === 'GET') {
            const { items, ...capabilities } = await this.service.list(account);
            return capabilities;
        }
        if (path === '/voices/registrations' && method === 'POST')
            return this.service.registration(account, body, requestId);
        const status = /^\/voices\/(?:jobs|registrations)\/([^/]+)$/.exec(path);
        if (status && method === 'GET')
            return this.service.call(account, { action: 'status', id: status[1] });
        const cancel = /^\/voices\/jobs\/([^/]+)\/cancel$/.exec(path);
        if (cancel && method === 'POST') {
            fields(body, []);
            return this.service.call(account, { action: 'cancel', id: cancel[1] });
        }
        const audio = /^\/voices\/jobs\/([^/]+)\/audio$/.exec(path);
        if (audio && method === 'GET')
            return this.service.call(account, { action: 'audio', id: audio[1] });
        const binding = /^\/voices\/([^/]+)\/binding$/.exec(path);
        if (binding && ['GET', 'POST', 'DELETE'].includes(method)) {
            const voice_id = decodeURIComponent(binding[1]);
            if (method === 'GET')
                return this.service.call(account, { action: 'binding_status', voice_id });
            uuid(requestId);
            fields(body, []);
            return this.service.call(account, { action: method === 'POST' ? 'binding' : 'unbinding', operation_id: requestId, voice_id });
        }
        const prepare = /^\/voices\/([^/]+)\/prepare$/.exec(path);
        if (prepare && method === 'POST') {
            fields(body, []);
            return this.service.call(account, { action: 'prepare', voice_id: decodeURIComponent(prepare[1]) });
        }
        const preview = /^\/voices\/([^/]+)\/preview$/.exec(path);
        if (preview && method === 'POST') {
            uuid(requestId);
            fields(body, []);
            return this.service.call(account, { action: 'preview', operation_id: requestId, voice_id: decodeURIComponent(preview[1]) });
        }
        const remove = /^\/voices\/([^/]+)$/.exec(path);
        if (remove && method === 'DELETE') {
            uuid(requestId);
            fields(body, []);
            return this.service.call(account, { action: 'deletion', operation_id: requestId, voice_id: decodeURIComponent(remove[1]) });
        }
        if (path === '/voices/tts' && method === 'POST')
            return this.service.tts(account, body, requestId);
        return undefined;
    }
}

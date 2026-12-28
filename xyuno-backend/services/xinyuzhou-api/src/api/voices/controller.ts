import { fields } from '../../business/rules.js';
import { VoiceUseCase, uuid } from '../../business/voices/service.js';
import type { VoiceAccount } from '../../business/ports/voices.js';
import { BusinessError } from '../errors.js';
import { runSegments, unmatched, when, type Route, type Segment } from '../route-table.js';
export interface VoiceHandleRequest {
    account: VoiceAccount;
    method: string;
    path: string;
    body?: unknown;
    requestId?: unknown;
}
interface VoiceContext extends VoiceHandleRequest {
    body: unknown;
}
const voiceId = (segment: string) => {
    try { return decodeURIComponent(segment); }
    catch { throw new BusinessError(400, 'invalid_voice_id', '音色编号编码无效。'); }
};
const methodPath = (method: string, path: string, handle: (context: VoiceContext) => unknown): Route<VoiceContext> =>
    when(context => context.method === method && context.path === path, handle);
const methodPattern = (methods: string[], pattern: RegExp, handle: (context: VoiceContext, match: RegExpExecArray) => unknown): Route<VoiceContext> =>
    when(context => methods.includes(context.method) && pattern.test(context.path), context => handle(context, pattern.exec(context.path)!));
export class VoiceController {
    private readonly segments: Segment<VoiceContext>[];
    constructor(private readonly service: VoiceUseCase) {
        this.segments = [{
            name: 'voices',
            routes: [
                methodPath('GET', '/voices', ({ account }) => this.service.list(account)),
                methodPath('GET', '/voices/capabilities', async ({ account }) => {
                    const { items, ...capabilities } = await this.service.list(account);
                    return capabilities;
                }),
                methodPath('POST', '/voices/registrations', ({ account, body, requestId }) => this.service.registration(account, body, requestId)),
                methodPattern(['GET'], /^\/voices\/(?:jobs|registrations)\/([^/]+)$/, ({ account }, status) =>
                    this.service.call(account, { action: 'status', id: status[1] })),
                methodPattern(['POST'], /^\/voices\/jobs\/([^/]+)\/cancel$/, ({ account, body }, cancel) => {
                    fields(body, []);
                    return this.service.call(account, { action: 'cancel', id: cancel[1] });
                }),
                methodPattern(['GET'], /^\/voices\/jobs\/([^/]+)\/audio$/, ({ account }, audio) =>
                    this.service.call(account, { action: 'audio', id: audio[1] })),
                methodPattern(['GET', 'POST', 'DELETE'], /^\/voices\/([^/]+)\/binding$/, ({ account, method, body, requestId }, binding) => {
                    const voice_id = voiceId(binding[1]);
                    if (method === 'GET')
                        return this.service.call(account, { action: 'binding_status', voice_id });
                    uuid(requestId);
                    fields(body, []);
                    return this.service.call(account, { action: method === 'POST' ? 'binding' : 'unbinding', operation_id: requestId, voice_id });
                }),
                methodPattern(['POST'], /^\/voices\/([^/]+)\/prepare$/, ({ account, body }, prepare) => {
                    fields(body, []);
                    return this.service.call(account, { action: 'prepare', voice_id: voiceId(prepare[1]) });
                }),
                methodPattern(['POST'], /^\/voices\/([^/]+)\/preview$/, ({ account, body, requestId }, preview) => {
                    uuid(requestId);
                    fields(body, []);
                    return this.service.call(account, { action: 'preview', operation_id: requestId, voice_id: voiceId(preview[1]) });
                }),
                methodPattern(['DELETE'], /^\/voices\/([^/]+)$/, ({ account, body, requestId }, remove) => {
                    uuid(requestId);
                    fields(body, []);
                    return this.service.call(account, { action: 'deletion', operation_id: requestId, voice_id: voiceId(remove[1]) });
                }),
                methodPath('POST', '/voices/tts', ({ account, body, requestId }) => this.service.tts(account, body, requestId)),
            ],
        }];
    }
    async handle({ account, method, path, body = {}, requestId }: VoiceHandleRequest) {
        path = path.replace(/^\/api\/v1(?=\/)/, '').replace(/\/$/, '');
        const result = await runSegments(this.segments, { account, method, path, body, requestId });
        return result === unmatched ? undefined : result;
    }
}

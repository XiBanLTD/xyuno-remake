import type { ServerResponse } from 'node:http';
import type { Database } from '../data/database.js';
import type { VoiceAccount, VoiceRequest, VoiceResult } from '../business/ports/voices.js';
import { VoiceUseCase } from '../business/voices/service.js';
import { VoiceGateway } from '../infrastructure/voices/gateway.js';
import { PgVoicesRepository } from '../data/repositories/voices.js';
import { VoiceController, type VoiceHandleRequest } from '../api/voices/controller.js';
import { HttpVoiceStream } from '../api/voices/stream.js';
import { voiceResult, voiceTemporaryFailure } from '../api/voices/failures.js';
import { requireValue } from '../business/rules.js';
import { legacyResult } from '../api/failures.js';
export interface VoiceOptions {
    upstream?: string;
    management?: string;
    tokenFile?: string;
    bridge?: (account: VoiceAccount, request: VoiceRequest) => Promise<VoiceResult>;
}
export class VoicesService {
    readonly management: string;
    readonly tokenFile: string | undefined;
    readonly bridge: VoiceOptions['bridge'];
    readonly upstream: string | undefined;
    private readonly gateway: VoiceGateway;
    private readonly service: VoiceUseCase;
    private readonly controller: VoiceController;
    constructor(readonly db: Database, { upstream, management = 'http://127.0.0.1:19090', tokenFile, bridge }: VoiceOptions = {}) {
        this.upstream = upstream;
        const target = new URL(management);
        legacyResult(() => requireValue(['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname) && target.protocol === 'http:', 'invalid_management', '音色管理桥必须使用本机地址。'));
        this.management = target.origin;
        this.tokenFile = tokenFile || process.env.WEBAPP2_MANAGEMENT_TOKEN_FILE || process.env.GATEWAY_MEDIA_TOKEN_FILE;
        this.bridge = bridge;
        const gateway = new VoiceGateway(upstream, this.management, this.tokenFile, bridge), repository = new PgVoicesRepository(db);
        this.gateway = gateway;
        this.service = new VoiceUseCase({ call: (account, request) => gateway.call(account, request), configurations: account => this.configurations(account), message: (...args) => repository.message(...args), temporaryFailure: voiceTemporaryFailure });
        this.controller = new VoiceController(this.service);
    }
    call(account: VoiceAccount, request: VoiceRequest) { return voiceResult(() => this.service.call(account, request)); }
    configurations(account: VoiceAccount) { return voiceResult(() => this.gateway.configurations(account)); }
    list(account: VoiceAccount) { return voiceResult(() => this.service.list(account)); }
    stream(account: VoiceAccount, id: unknown, res: ServerResponse) { return voiceResult(() => this.service.stream(account, id, new HttpVoiceStream(res))); }
    handle(input: VoiceHandleRequest) { return voiceResult(() => this.controller.handle(input)); }
}

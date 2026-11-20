import type { ApplicationService } from '../../business/application/service.js';
import type { ApplicationAccount } from '../../business/ports/application.js';
import { legacyAsync } from '../failures.js';
export class ApplicationController {
    constructor(private readonly service: ApplicationService) { }
    standardModels(account: ApplicationAccount, configuration: string) { return legacyAsync(() => this.service.standardModels(account, configuration)); }
    synchronousChat(account: ApplicationAccount, body: Record<string, unknown>, headers: {
        conversation?: string;
        requestId?: string;
        configuration?: string;
    }) { return legacyAsync(() => this.service.synchronousChat(account, body, headers)); }
    models(account: ApplicationAccount, configuration: string) { return legacyAsync(() => this.service.models(account, configuration)); }
    localConsent(account: ApplicationAccount, method: string, body: unknown, version: string) {
        return legacyAsync(() => this.service.localConsent(account, method, body, version));
    }
    capabilities(account: ApplicationAccount, configuration: string) { return legacyAsync(() => this.service.capabilities(account, configuration)); }
    presence(body: unknown) { return legacyAsync(() => this.service.presence(body)); }
    voicePresence(account: ApplicationAccount, playing: boolean) { return this.service.voicePresence(account, playing); }
    requestTask(account: ApplicationAccount, requestId: string) { return legacyAsync(() => this.service.requestTask(account, requestId)); }
    enqueue(account: ApplicationAccount, id: string, kind: string, body: unknown, key: unknown) { return legacyAsync(() => this.service.enqueue(account, id, kind, body, key)); }
}

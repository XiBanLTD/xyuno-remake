import type { ResourceAccount } from './resources.js';
import type { Conversation } from './conversations.js';
import type { ActionDetails } from './admin-control.js';
export interface ApplicationAccount extends ResourceAccount {
    grants: string[];
    credential: string;
    display: unknown;
    preferences: unknown;
}
export interface ModelEntry {
    pricing_ref?: string;
    id: string;
    provider?: string;
    audio_input?: boolean;
    audio_output?: boolean;
    created_at: Date | string;
    context_tokens: number;
    output_tokens: number;
}
export interface ModelPrice extends Record<string, unknown> {
    model: string;
    mode: string;
    enabled: boolean;
    unit_price: string | number;
    input_price: string | number;
    output_price: string | number;
    max_charge: string | number;
    revision: number;
}
export interface ApplicationRepository {
    localConsentVersion(accountId: string, acceptVersion?: string): Promise<string | undefined>;
    guestPresence(id: string, active: boolean, voice: boolean): Promise<void>;
    voicePresence(accountId: string, playing: boolean): Promise<void>;
    prices(models: string[]): Promise<ModelPrice[]>;
    requestJob(accountId: string, requestId: string): Promise<string | undefined>;
    findConversation(accountId: string, id: string): Promise<Conversation | undefined>;
}
export interface ApplicationPorts {
    modelSignals?(account: ApplicationAccount): Promise<Map<string, import('../inference/model-signals.js').ModelSignal> | null>;
    repository: ApplicationRepository;
    require(account: ApplicationAccount, capability: string, configuration: string): Promise<unknown>;
    enforce(account: ApplicationAccount, options?: {
        kind?: string;
        work?: Conversation['work_snapshot'];
    }): Promise<unknown>;
    policy(account: ApplicationAccount, configuration: string): Promise<{
        configuration_id: string;
    }>;
    models(account: ApplicationAccount, configuration: string): Promise<ModelEntry[]>;
    admittedModels?(account: ApplicationAccount, configuration: string): Promise<ModelEntry[]>;
    upstreamCapabilities(account: ApplicationAccount): Promise<Record<string, unknown>>;
    productCapabilities(): Record<string, unknown>;
    accountCapabilities(account: ApplicationAccount, configuration: string): Promise<unknown>;
    auditStart(details: ActionDetails): Promise<unknown>;
    auditFinish(id: string, status: string, result: unknown, error?: {
        code: unknown;
        message: unknown;
    }): Promise<unknown>;
    generate(account: ApplicationAccount, body: unknown, options: {
        requestId: string;
        configuration: string;
        signal: AbortSignal;
    }): Promise<{
        text: string;
        usage?: unknown;
    }>;
    enqueue(account: ApplicationAccount, id: string, kind: string, body: unknown, key: unknown): Promise<unknown>;
    task(account: ApplicationAccount, id: string): Promise<unknown>;
    assetsEnabled: boolean;
    emailEnabled: boolean;
}

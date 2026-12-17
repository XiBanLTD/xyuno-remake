export interface InferenceAccount extends Record<string, unknown> {
    id: string;
    tenant_id?: string;
    credential?: string;
}
export interface InferenceCredential {
    token: string;
    open(value: string): string;
    seal(value: string): string;
}
export interface InferenceMessage {
    role: string;
    content: string;
}
export interface InferenceRequest extends Record<string, unknown> {
    model: string;
    messages: InferenceMessage[];
    audio?: {
        input?: string;
        output?: boolean;
    };
}
export interface InferenceOptions {
    admissionVersion?: number;
    requestId?: string;
    signal?: AbortSignal;
    configuration?: string;
    onEvent?: (event: unknown) => Promise<void>;
    billingPurpose?: string;
    onUsage?: (usage: unknown) => Promise<void>;
    parentRequestId?: string;
    roleCardVersion?: string;
}
export interface InferenceResult extends Record<string, unknown> {
    text: string;
    request_id?: string;
    usage: unknown;
    transcript?: string;
    audio_replayed?: boolean;
}
export interface InferenceBudget extends Record<string, unknown> {
    budget: number;
    promptBudget: number;
    inputBudget: number;
    applicationCharacters: number;
    contextVersion: unknown;
    measure?: (value: string) => number;
    unit?: string;
    envelope?: number;
}
export interface GatewayOptions extends InferenceOptions {
    method?: string;
    body?: unknown;
}
export interface GatewayReply extends Record<string, unknown> {
    configuration_id: string;
    policy_hash: string;
    messages: InferenceMessage[];
    status: string;
    error?: {
        code?: string;
    };
    request: {
        status: string;
        error?: {
            code?: string;
        };
    };
    data?: Configuration[];
    configurations?: Configuration[];
    items?: Configuration[];
    default?: string;
    result?: {
        assistant_text?: unknown;
        user_text?: unknown;
    };
    text?: unknown;
    output_text?: unknown;
    response?: {
        text?: unknown;
    };
    choices?: {
        finish_reason?: unknown;
        message?: {
            content?: unknown;
        };
    }[];
    usage?: unknown;
}
export interface Configuration {
    id: string;
    application_characters?: unknown;
    context_version?: unknown;
}
export interface GatewayPort {
    json(path: string, account: InferenceAccount, options?: GatewayOptions): Promise<GatewayReply>;
}
export interface InferenceStrategy {
    budget(account: InferenceAccount, configuration: string, signal: AbortSignal, model?: string): Promise<InferenceBudget>;
    generate(account: InferenceAccount, request: InferenceRequest, options?: InferenceOptions): Promise<InferenceResult>;
    cancel(account: InferenceAccount, requestId: string, onUsage?: InferenceOptions['onUsage']): Promise<void>;
}
export interface ProviderRow extends Record<string, unknown> {
    id: string;
    credential: string;
    enabled: boolean;
    revision: number;
    concurrency_limit: number;
    concurrency_used?: string | number;
}
export interface ModelRoute extends Record<string, unknown> {
    thinking_level?: string;
    admission_version?: number;
    credential?: string;
    id: string;
    provider_id: string;
    upstream_model: string;
    context_tokens: number;
    output_tokens: number;
    output_parameter: string;
    allowed_tenants: string[];
    allowed_configurations: string[];
    revision: number;
    created_at: Date;
}
export interface ResolvedRoute extends ModelRoute {
    base_url: string;
    credential: string;
    provider_revision: number;
}
export interface ModelRegistryPort {
    assertAdmission?(account: InferenceAccount, route: ResolvedRoute, configuration: string): Promise<void>;
    resolve(account: InferenceAccount, model: unknown, configuration: string, capabilities?: string[]): Promise<ResolvedRoute>;
}
export interface Execution extends Record<string, unknown> {
    account_id: string;
    request_id: string;
    fingerprint: string;
    route_id: string;
    configuration_id: string;
    status: string;
    reservation: {
        messages: InferenceMessage[];
    };
    response: InferenceResult | null;
    error_code: string | null;
}
export interface ProviderReply {
    id?: unknown;
    choices?: {
        finish_reason?: unknown;
        message?: {
            content?: unknown;
        };
    }[];
    usage?: unknown;
}
export interface ProviderResponse {
    supplierRequestId?: string | null;
    ok: boolean;
    rateLimited: boolean;
    readErrorUsage(): Promise<unknown>;
    read(): Promise<ProviderReply>;
}
export interface ProviderTransport {
    send(url: string, token: string, body: unknown, signal: AbortSignal): Promise<ProviderResponse>;
}
export interface ProviderLeasePort {
    acquire(account: InferenceAccount, requestId: string, route: ResolvedRoute): Promise<string>;
    submit(account: InferenceAccount, requestId: string, owner: string, upstreamModel?: string): Promise<void>;
    release(account: InferenceAccount, requestId: string, owner: string): Promise<void>;
    releaseCompleted(account: InferenceAccount, requestId: string): Promise<void>;
}
export interface MediaSocket {
    readyState: number;
    send(value: string | Buffer): void;
    terminate(): void;
    pause(): void;
    resume(): void;
    on(event: 'open' | 'error' | 'close', listener: () => void): void;
    on(event: 'message', listener: (data: Buffer, binary: boolean) => void): void;
}
export interface MediaConnection {
    timeout: number;
    connect(billingPurpose: string, parentRequestId?: string): MediaSocket;
}
export interface MediaPort {
    generate(account: InferenceAccount, request: InferenceRequest, options: InferenceOptions): Promise<InferenceResult>;
}

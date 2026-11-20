export interface VoiceAccount {
    id: string;
    credential?: string;
    grants?: string[];
}
export interface VoiceConfiguration extends Record<string, unknown> {
    id: string;
    voice?: string;
    label?: string;
    name?: string;
    speech_only?: boolean;
    available?: boolean;
    preset?: boolean;
}
export interface VoiceRegistration extends Record<string, unknown> {
    id: string;
    voice_code?: string;
    name?: string;
    model?: string;
    state?: string;
    binding_status?: string;
    has_binding?: boolean;
    message?: unknown;
}
export interface VoiceResult extends Record<string, unknown> {
    message?: unknown;
    configurations?: VoiceConfiguration[];
    registrations?: VoiceRegistration[];
    models?: unknown[];
    registration_available?: boolean;
    cloning_enabled?: boolean;
    registration_reason?: unknown;
    max_browser_recording_seconds?: number;
    offset?: number;
    done?: boolean;
    data?: unknown;
}
export interface VoiceRequest extends Record<string, unknown> {
    action: string;
}
export interface VoicePorts {
    call(account: VoiceAccount, request: VoiceRequest): Promise<VoiceResult>;
    configurations(account: VoiceAccount): Promise<VoiceConfiguration[]>;
    temporaryFailure(error: unknown): boolean;
    message(accountId: string, messageId: unknown, conversationId: unknown): Promise<{
        content: string;
    } | undefined>;
}
export interface VoiceStream {
    start(): void;
    write(value: VoiceResult): Promise<void>;
    closed(): boolean;
    end(): void;
}

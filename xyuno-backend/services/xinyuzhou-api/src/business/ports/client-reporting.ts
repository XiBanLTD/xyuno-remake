/** Client-owned durable entity delivery. Network operations never run in source transactions. */
export interface ClientReportingSettings {
    revision: number;
    stats_interval_minutes: number;
    batch_items: number;
    fetched_at: string;
}
export interface ClientEntity {
    type: 'account.summary' | 'account.stats';
    schema_version: 1;
    entity_id: string;
    revision: string;
    data?: Record<string, unknown>;
    deleted?: true;
}
export interface ClientReportingKey { stream: string; seq: string; attempts: number }
export interface ClientReportingRecord extends ClientReportingKey {
    payload: ClientEntity;
    attempts: number;
}
export interface ClientReportingResult {
    index: number;
    result: 'accepted' | 'duplicate' | 'stale' | 'rejected';
    reason?: string;
    field?: string;
}
export interface ClientReportingOutcome extends ClientReportingKey {
    result: ClientReportingResult['result'];
    reason?: string;
    field?: string;
}
export interface ClientReportingCheckpoint {
    stream: string;
    acked_through_seq: string;
    acked_through_occurred_at: string | null;
    pending: number;
    blocked: number;
    oldest_pending_at: string | null;
}
export interface ClientReportingStore {
    readSettings(): Promise<ClientReportingSettings | null>;
    saveSettings(settings: ClientReportingSettings): Promise<void>;
    produceSummaries(limit: number): Promise<number>;
    produceStats(limit: number, intervalMinutes: number, now: Date): Promise<number>;
    claim(owner: string, limit: number, leaseMs: number): Promise<ClientReportingRecord[]>;
    confirm(owner: string, outcomes: ClientReportingOutcome[]): Promise<void>;
    fail(owner: string, keys: ClientReportingKey[], nextAttemptAt: Date, error: string, blocked?: boolean): Promise<void>;
    checkpoints(): Promise<ClientReportingCheckpoint[]>;
}
export class ClientReportingTransportError extends Error {
    constructor(readonly code: string, readonly status?: number, readonly retryAfterMs?: number) { super(code); }
}
export interface ClientReportingTransport {
    /** Managed transports stay closed until the receiver confirms the expected mTLS source. */
    ready?(): boolean;
    settings(): Promise<Omit<ClientReportingSettings, 'fetched_at'>>;
    entities(items: ClientEntity[]): Promise<ClientReportingResult[]>;
    checkpoints(items: ClientReportingCheckpoint[]): Promise<void>;
}

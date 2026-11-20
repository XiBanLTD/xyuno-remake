export interface ProductAccount {
    id: string;
    tenant_id?: string;
}
export interface ProductSafety {
    active: boolean;
    youth_enabled: boolean;
}
export interface SafetyRow extends Record<string, unknown> {
    account_id: string;
    age: number | null;
    youth_enabled: boolean;
    pin_hash: string | null;
    attempts: number;
    locked_until: Date | null;
}
export interface AccountAccess extends Record<string, unknown> {
    id: string;
    tenant_id: string;
    display: unknown;
    product_status: string;
}
export interface AccessState extends Record<string, unknown> {
    product_status: string;
    age?: number | null;
    youth_enabled: boolean;
}
export interface ProductPublication extends Record<string, unknown> {
    id: string;
    account_id: string;
    kind: string;
    age_rating: string;
    moderation_status: string;
    name?: string;
    content?: Record<string, unknown>;
}
export interface ProductPost extends Record<string, unknown> {
    id: string;
    account_id: string;
    visibility: string;
}
export interface DurableEvent extends Record<string, unknown> {
    seq: string;
    kind: string;
    resource_id: string;
    payload: unknown;
    created_at: Date;
}
export interface PresenceGroup extends Record<string, unknown> {
    tenant_id: string;
    logged_in_count: number;
    guest_count: number;
    active_sessions: number;
    voice_playing: number;
}
export interface ProductCoreRepository {
    account(id: string): Promise<AccountAccess | undefined>;
    access(id: string): Promise<AccessState | undefined>;
    lockEventOrder(): Promise<void>;
    appendEvent(accountId: string, kind: string, resourceId: string, payload: string | undefined): Promise<string>;
    notify(channel: string, accountId: string): Promise<void>;
    events(accountId: string, after: string | number): Promise<DurableEvent[]>;
    blocked(first: string, second: string): Promise<boolean>;
    lockContactPair(key: string): Promise<void>;
    publication(id: unknown, accountId: string, metadataOnly: boolean): Promise<ProductPublication | undefined>;
    post(id: string): Promise<ProductPost | undefined>;
    friends(first: string, second: string): Promise<boolean>;
    lockSafety(accountId: string): Promise<SafetyRow | undefined>;
    failedPin(accountId: string): Promise<void>;
    resetPinAttempts(accountId: string): Promise<void>;
    saveSafety(accountId: string, age: unknown, youth: unknown, pinHash: string | null): Promise<SafetyRow>;
    presenceGroups(): Promise<PresenceGroup[]>;
    runningTasks(): Promise<number>;
    snapshotTenant(id: string, group: PresenceGroup, running: number): Promise<void>;
    snapshotTotal(id: string, loggedIn: number, guests: number, active: number, running: number, voice: number): Promise<void>;
    heartbeatPresence(accountId: string, tenant: string | null, active: boolean): Promise<void>;
}
export interface ProductCoreUnitOfWork {
    readonly repository: ProductCoreRepository;
    transaction<T>(operation: (repository: ProductCoreRepository) => Promise<T>): Promise<T>;
    migrate(): Promise<void>;
}
export interface ProductWork {
    content?: {
        tags?: unknown[];
        categories?: unknown[];
    };
}
export interface EnforceOptions {
    kind?: string;
    work?: ProductWork;
    safety?: ProductSafety;
}
export type CommittedPinFailure = {
    failure: {
        kind: 'rate_limited' | 'forbidden';
        code: string;
        message: string;
    };
};
export interface PublicSafety {
    age: number | null;
    youth_enabled: boolean;
    pin_set: boolean;
    age_verified: false;
}

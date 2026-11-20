export interface BrowserAccount extends Record<string, unknown> {
    id: string;
    product_status: string;
}
export interface BrowserSession extends Record<string, unknown> {
    digest: string;
    account_id: string;
    credential: string | null;
    idle_until: Date;
    expires_at: Date;
    support_only: boolean;
}
export interface BrowserSessionRepository {
    readActive(digest: string): Promise<BrowserSession | undefined>;
    localAccount(id: string): Promise<BrowserAccount | undefined>;
    extendIdle(digest: string): Promise<void>;
    existsLive(digest: string): Promise<boolean>;
    accountStatusForShare(accountId: string): Promise<string | undefined>;
    remove(digest: string): Promise<void>;
    insert(digest: string, accountId: string, credential: string | null, supportOnly: boolean): Promise<void>;
    collect(): Promise<void>;
}
export interface BrowserSessionUnit {
    repository: BrowserSessionRepository;
    transaction<T>(run: (repository: BrowserSessionRepository) => Promise<T>): Promise<T>;
}
export interface BrowserCredential {
    token: string;
    open(value: string): string;
    seal(value: string): string;
}
export interface BrowserIdentity {
    authenticate(authorization: string): Promise<BrowserAccount>;
}
export interface BrowserContext {
    token: string;
    origin: unknown;
    fetchSite: unknown;
    csrfToken: unknown;
    write: boolean;
    websocket: boolean;
    supportPathAllowed: boolean;
}
export interface BrowserCookies {
    set(token: string, seconds: number): void;
}

export interface SessionSignals {
    watch(digest: string, wake: () => void): () => void;
    publish(digest: string): Promise<void>;
    close(): Promise<void>;
}

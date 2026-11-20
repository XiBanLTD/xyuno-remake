export interface IdentityAccount extends Record<string, unknown> {
    id: string;
    tenant_id: string;
    upstream_user_id: string;
    revision: number;
    product_status?: string;
}
export interface KnownIdentityAccount extends IdentityAccount {
    last_seen_at: Date;
}
export interface IdentityRepository {
    findToken(digest: string): Promise<KnownIdentityAccount | undefined>;
    touchToken(digest: string): Promise<void>;
    insertAccount(id: string, tenantId: string, userId: string): Promise<void>;
    findAccount(tenantId: string, userId: string): Promise<IdentityAccount>;
    bindToken(digest: string, accountId: string, tokenId: string): Promise<string>;
}
export interface IdentityUnitOfWork {
    readonly repository: IdentityRepository;
    transaction<T>(run: (repository: IdentityRepository) => Promise<T>): Promise<T>;
}
export type IdentityReply = {
    kind: 'identity';
    value: unknown;
} | {
    kind: 'busy' | 'expired' | 'unauthorized' | 'forbidden' | 'unavailable';
};
export interface IdentityGateway {
    identify(credential: string): Promise<IdentityReply>;
}

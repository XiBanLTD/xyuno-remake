/** Batch 4 (F3): badges. Operators create them and give them out; a player wears at most three of the ones held. */
export const badgeIcons = ['crown', 'puzzle', 'feather', 'star', 'heart', 'gem'] as const;
export const badgeColors = ['gold', 'mint', 'pink', 'blue', 'violet'] as const;
/** The creator mark is managed with creator reviews, never by hand. */
export const managedBadge = 'system_creator';
export interface BadgeRow extends Record<string, unknown> {
    id: string;
    tenant_id: string | null;
    name: string;
    icon: string;
    color: string;
    revision: number;
    created_by: string;
    created_at: string;
}
export interface BadgeListRow extends BadgeRow {
    owned: boolean;
    holders: number;
}
export interface HeldBadge extends Record<string, unknown> {
    id: string;
    name: string;
    icon: string;
    color: string;
    slot: number | null;
}
export interface BadgeTarget extends Record<string, unknown> {
    id: string;
    tenant_id: string;
    name: string | null;
}
export interface BadgeRepository {
    held(account: string): Promise<HeldBadge[]>;
    /** Locks the account row, then makes exactly `ids` the worn badges in that order. Returns how many were worn; fewer than asked means one is not held. */
    wear(account: string, ids: string[]): Promise<number>;
    /** Operator view: the managed badge is never listed. `tenant` limits to the operator's tenant, `targetTenant` to what the target account may hold. */
    list(tenant: string | null, account: string | null, targetTenant: string | null): Promise<BadgeListRow[]>;
    target(account: string, tenant: string | null, lock: boolean): Promise<BadgeTarget | undefined>;
    lockBadge(id: string, tenant: string | null): Promise<BadgeRow | undefined>;
    /** Serialises writers of one badge name in a tenant; the name check and the write then agree. */
    lockName(tenant: string | null, name: string): Promise<void>;
    nameTaken(tenant: string | null, name: string, except: string | null): Promise<boolean>;
    insert(badge: { id: string; tenant: string | null; name: string; icon: string; color: string; actor: string }): Promise<void>;
    update(id: string, name: string, icon: string, color: string): Promise<void>;
    remove(id: string): Promise<void>;
    grant(account: string, badge: string, actor: string): Promise<boolean>;
    revoke(account: string, badge: string): Promise<boolean>;
}

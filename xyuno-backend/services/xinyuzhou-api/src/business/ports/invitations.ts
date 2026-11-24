import type {ListSort} from '../list-sort.js';
export interface InvitationActor {
    id: string;
    role: string;
    registration_app_id?: string;
    tenant_id?: string | null;
}
export interface InvitationRow extends Record<string, unknown> {
    id: string;
    code: string;
    state: string;
    used_by: string | null;
    policy_tenant_id: string | null;
    share_text: string;
    revision: number;
}
export type InvitationResponse = InvitationRow | {
    items: InvitationRow[];
};
export interface InvitationListFilters {
    policy: string | null;
    keyword: string;
    status: string;
}
export interface InvitationsRepository {
    list(appId: string, cursor: string | null, tenant: string | null, filters: InvitationListFilters, limit: number,order?:ListSort): Promise<{ rows: InvitationRow[]; total: number }>;
    policies(tenant: string | null): Promise<{ tenant_id: string }[]>;
    policyEnabled(tenant: string): Promise<boolean>;
    lockAction(key: string): Promise<void>;
    previous(actorId: string, requestId: string): Promise<{
        fingerprint: string;
        response: InvitationResponse;
    } | undefined>;
    create(code: string, appId: string, actorId: string, policy: string, shareText: string | undefined): Promise<InvitationRow>;
    lockInvite(id: string, appId: string, tenant: string | null): Promise<InvitationRow | undefined>;
    update(id: string, changes: { state?: string; share_text?: string }): Promise<InvitationRow>;
    saveAction(actorId: string, requestId: string, fingerprint: string, response: InvitationResponse): Promise<void>;
}
export interface InvitationsUnit {
    namespace: string;
    repository: InvitationsRepository;
    transaction<T>(run: (repository: InvitationsRepository) => Promise<T>): Promise<T>;
}

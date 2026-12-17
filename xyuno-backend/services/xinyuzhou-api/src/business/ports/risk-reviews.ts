export type RiskReviewInput = {
    audit_record_id: string;
    tenant_id: string;
    account_id: string;
    direction: 'input' | 'output' | 'card';
};
export type RiskReview = RiskReviewInput & {
    id: string;
    evidence?: Record<string, unknown> | null;
    state: 'pending' | 'confirmed' | 'dismissed';
    revision: number;
    reason: string | null;
    reviewer_id: string | null;
    decided_at: string | null;
    created_at: string;
};
export interface RiskReviewStore {
    summary(tenant: string | null, account: string | null, auditRecord?: string): Promise<{
        pending: number;
        confirmed: number;
        dismissed: number;
        confirmed_user_violations: number;
        model_output_confirmed: number;
    }>;
    open(input: RiskReviewInput): Promise<RiskReview>;
    list(tenant: string | null, account: string | null, page: number, auditRecord?: string): Promise<RiskReview[]>;
    get(id: string, tenant: string | null): Promise<RiskReview | undefined>;
    decide(id: string, tenant: string | null, revision: number, conclusion: 'confirmed' | 'dismissed', reason: string, actor: string): Promise<RiskReview | undefined>;
    appeal?(id:string,tenant:string|null,revision:number,ticket:string,actor:string):Promise<'accepted'|'missing'|'conflict'>;
}

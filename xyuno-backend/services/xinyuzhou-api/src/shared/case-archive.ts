import {createHash} from 'node:crypto';
export const caseDomains = ['review', 'creator', 'report', 'participation', 'withdrawal', 'support', 'payment_review', 'notice_grant', 'creator_settlement'] as const;
export type CaseDomain = typeof caseDomains[number];

function canonical(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort()
        .map(key=>[key,canonical((value as Record<string, unknown>)[key])]));
    return value;
}

export const caseEvidenceDigest = (value: unknown) =>
    createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');

export interface CaseArchiveEvent {
    event_id: string;
    operation?: string | null;
    domain: CaseDomain;
    case_id: string;
    attempt_id: string;
    version: string;
    tenant_id: string;
    account_id: string;
    status: string;
    submitted_at: string;
    recorded_at: string;
    evidence: Record<string, unknown>;
    outcome: Record<string, unknown>;
    /** Supplemental review evidence. Only state events advance the archive version. */
    ai_evidence?: Record<string, unknown>;
}

/** Correlates a committed event to one exact command. The existing actor/key
 * advisory lock and idempotency row still arbitrate competing commands. */
export function caseCommandOperation(actor:{id:string;role:string;tenant_id?:string|null},key:string,method:string,path:string,body:unknown) {
    const serialized = JSON.stringify(['operator',actor.id,key,actor.role,actor.tenant_id ?? null,
        method,path.replace(/\/$/,''),body],(_name,value:unknown)=>{
        if (value && typeof value==='object' && !Array.isArray(value))
            return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0));
        return value;
    });
    return createHash('sha256').update(serialized).digest('hex');
}

/** The receiver identified a durable data conflict; an operator must reconcile it. */
export class CaseArchiveConflict extends Error {}

import { randomUUID } from 'node:crypto';
import type {PoolClient} from 'pg';
import type { Database } from '../database.js';
import type { RiskReview, RiskReviewInput, RiskReviewStore } from '../../business/ports/risk-reviews.js';
import type { AuditDashboardRecord, AuditScope } from '../../business/ports/security-audit.js';
// Fixed SQL for audit record a and review r; all request values remain query parameters.
export const reviewEvidenceMatch = `a.id=r.audit_record_id
            AND a.tenant_id=r.tenant_id
            AND COALESCE(a.account_id,a.raw->>'related_account_id')=r.account_id
            AND (a.raw->>'input_attribution' IS DISTINCT FROM 'current_user' OR a.account_id=r.account_id)
            AND (a.raw->>'direction' IS NULL OR a.raw->>'direction'=r.direction)
            AND (a.link_evidence->>'direction' IS NULL OR a.link_evidence->>'direction'=r.direction)`;

/** Fills review_state and risk_review_id on dashboard detail rows. Callers pass only the current page or export rows. */
export async function attachRiskReviews(client:PoolClient,scope:AuditScope,items:AuditDashboardRecord[]){
    type Review={audit_record_id:string;id:string;state:string};
    const reviews=(await client.query<Review>(`
     SELECT r.audit_record_id,r.id,r.state
     FROM business_archive.risk_reviews r
     JOIN business_archive.security_audit_records a ON ${reviewEvidenceMatch}
     WHERE a.id=ANY($1::text[]) AND ($2 OR a.tenant_id=$3)`,
     [items.map(item=>item.id),scope.superadmin,scope.tenant_id??null])).rows;
    // A second match makes the association ambiguous, regardless of its state.
    const uniqueReviews=new Map<string,Review|null>();
    for(const review of reviews){
     uniqueReviews.set(review.audit_record_id,uniqueReviews.has(review.audit_record_id)?null:review);
    }
    for(const item of items){
     const review=uniqueReviews.get(item.id);
     if(review){item.review_state=review.state;item.risk_review_id=review.id;}
    }
}

async function recordCaseRisk(client:PoolClient,review:RiskReview,kind:"confirmed_violation"|"violation_revoked") {
    if(review.direction!=="card") return;
    await client.query(`INSERT INTO business_archive.moderation_outcome_evidence
        (tenant_id,case_id,attempt_id,kind,occurred_at,evidence_id)
        SELECT a.tenant_id,a.link_evidence->>'case_id',a.link_evidence->>'attempt_id',$2,clock_timestamp(),$3
        FROM business_archive.security_audit_records a JOIN business_archive.risk_reviews r ON ${reviewEvidenceMatch}
        WHERE r.id=$1 AND a.raw->>'source'='case_moderation_routing'
            AND a.link_evidence ? 'case_id' AND a.link_evidence ? 'attempt_id'
        ON CONFLICT DO NOTHING`,[review.id,kind,review.id+":"+review.revision]);
}

export class PgRiskReviewStore implements RiskReviewStore {
    constructor(private readonly db: Database) { }
    summary(tenant: string | null, account: string | null, auditRecord?: string) { return this.db.transaction(async (c) => (await c.query<{
        pending: number;
        confirmed: number;
        dismissed: number;
        confirmed_user_violations: number;
        model_output_confirmed: number;
    }>(`
        SELECT count(*) FILTER(WHERE state='pending')::integer pending,
            count(*) FILTER(WHERE state='confirmed')::integer confirmed,
            count(*) FILTER(WHERE state='dismissed')::integer dismissed,
            count(*) FILTER(WHERE state='confirmed'
            AND direction='input'
            AND EXISTS(SELECT
        FROM business_archive.security_audit_records a
        WHERE a.id=r.audit_record_id
            AND a.tenant_id=r.tenant_id
            AND a.account_id=r.account_id
            AND (a.raw->>'direction' IS NULL OR a.raw->>'direction'=r.direction)
            AND (a.link_evidence->>'direction' IS NULL OR a.link_evidence->>'direction'=r.direction)
            AND a.raw->>'input_attribution'='current_user'))::integer confirmed_user_violations,
            count(*) FILTER(WHERE state='confirmed'
            AND direction='output')::integer model_output_confirmed
        FROM business_archive.risk_reviews r
        WHERE ($1::text IS NULL OR tenant_id=$1)
            AND ($2::text IS NULL OR account_id=$2)
            AND ($3::text IS NULL OR audit_record_id=$3)
    `, [tenant, account, auditRecord ?? null])).rows[0]); }
    open(input: RiskReviewInput) { return this.db.transaction(async (c) => (await c.query<RiskReview>(`
        INSERT INTO business_archive.risk_reviews(id,audit_record_id,tenant_id,account_id,direction)
        VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (tenant_id,audit_record_id,account_id,direction)
        DO UPDATE SET audit_record_id=EXCLUDED.audit_record_id
        RETURNING *
    `, [randomUUID(), input.audit_record_id, input.tenant_id, input.account_id, input.direction])).rows[0]); }
    list(tenant: string | null, account: string | null, page: number, auditRecord?: string) { return this.db.transaction(async (c) => (await c.query<RiskReview>(`
        SELECT r.*,(SELECT jsonb_build_object('input_attribution',a.raw->>'input_attribution',
                'content_source',a.raw->>'content_source')
        FROM business_archive.security_audit_records a
        WHERE ${reviewEvidenceMatch}) AS evidence
        FROM business_archive.risk_reviews r
        WHERE ($1::text IS NULL OR tenant_id=$1)
            AND ($2::text IS NULL OR account_id=$2)
            AND ($4::text IS NULL OR audit_record_id=$4)
        ORDER BY created_at DESC,id DESC
        LIMIT 25
        OFFSET $3
    `, [tenant, account, (page - 1) * 25, auditRecord ?? null])).rows); }
    get(id: string, tenant: string | null) { return this.db.transaction(async (c) => (await c.query<RiskReview>(`
        SELECT r.*,(SELECT jsonb_build_object('input_attribution',a.raw->>'input_attribution',
                'content_source',a.raw->>'content_source',
                'risk_level',a.risk_level,
                'labels',a.labels,
                'detection_request_id',a.detection_request_id,
                'request_time',a.request_time,
                'model_id',a.raw->>'model_id',
                'model_version',a.raw->>'model_version',
                'policy_ref',a.raw->>'policy_ref',
                'suggestion',a.suggestion,
                'service_code',a.service_code,
                'data_id',a.data_id,
                'card_id',a.card_id,
                'conversation_id',a.conversation_id,
                'policy_version',a.raw->>'policy_version',
                'content_sha256',a.raw->>'content_sha256',
                'direction',COALESCE(a.raw->>'direction',a.link_evidence->>'direction'),
                'mode',a.raw->>'mode',
                'status',a.raw->>'status',
                'allowed',CASE WHEN jsonb_typeof(a.raw->'allowed')='boolean' THEN a.raw->'allowed' ELSE NULL END,
                'operation_id',a.raw->>'operation_id',
                'request_id',a.raw->>'request_id',
                'case_id',a.link_evidence->>'case_id',
                'attempt_id',a.link_evidence->>'attempt_id',
                'coverage',a.raw->>'coverage')
        FROM business_archive.security_audit_records a
        WHERE ${reviewEvidenceMatch}) AS evidence
        ,(SELECT coalesce(jsonb_agg(to_jsonb(history) ORDER BY history.linked_at),'[]'::jsonb)
          FROM business_archive.risk_review_appeals history WHERE history.review_id=r.id) AS appeals
        FROM business_archive.risk_reviews r
        WHERE id=$1
            AND ($2::text IS NULL OR tenant_id=$2)
    `, [id, tenant])).rows[0]); }
    decide(id: string, tenant: string | null, revision: number, conclusion: 'confirmed' | 'dismissed', reason: string, actor: string) { return this.db.transaction(async (c) => {
        const row=(await c.query<RiskReview>(`
        UPDATE business_archive.risk_reviews SET state=$4,reason=$5,reviewer_id=$6,decided_at=now(),revision=revision+1
        WHERE id=$1
            AND ($2::text IS NULL OR tenant_id=$2)
            AND revision=$3
            AND state='pending'
        RETURNING *
    `, [id, tenant, revision, conclusion, reason, actor])).rows[0];
        if(row && conclusion==="confirmed") await recordCaseRisk(c,row,"confirmed_violation");
        return row;
    }); }
    appeal(id:string,tenant:string|null,revision:number,ticket:string,actor:string) {
        return this.db.transaction(async c=>{
            const {rows:[review]}=await c.query<RiskReview>(`
              SELECT * FROM business_archive.risk_reviews WHERE id=$1
                AND ($2::text IS NULL OR tenant_id=$2) FOR UPDATE`,[id,tenant]);
            if(!review) return 'missing' as const;
            const {rows:[linked]}=await c.query(`SELECT 1 FROM business_archive.risk_review_appeals
              WHERE review_id=$1 AND support_case_id=$2`,[id,ticket]);
            if(linked) return 'accepted' as const;
            const {rows:[support]}=await c.query<{attempt_id:string}>(`
              SELECT attempt_id FROM business_archive.case_files WHERE domain='support' AND case_id=$1
                AND tenant_id=$2 AND account_id=$3 ORDER BY source_version DESC LIMIT 1`,
              [ticket,review.tenant_id,review.account_id]);
            if(!support) return 'missing' as const;
            if(review.revision!==revision || review.state==='pending') return 'conflict' as const;
            const prior={state:review.state,reason:review.reason,reviewer_id:review.reviewer_id,decided_at:review.decided_at};
            await c.query(`INSERT INTO business_archive.risk_review_appeals
              (review_id,support_case_id,support_attempt_id,prior_decision,linked_by) VALUES($1,$2,$3,$4,$5)`,
              [id,ticket,support.attempt_id,prior,actor]);
            await c.query(`UPDATE business_archive.risk_reviews SET state='pending',revision=revision+1,
              reason=NULL,reviewer_id=NULL,decided_at=NULL WHERE id=$1`,[id]);
            if(review.state==="confirmed") await recordCaseRisk(c,{...review,revision:review.revision+1},"violation_revoked");
            return 'accepted' as const;
        });
    }
}

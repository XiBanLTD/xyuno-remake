import type {Database} from '../database.js';
import type {AccountHistoryStore,AccountHistoryItem} from '../../business/ports/account-history.js';
export class PgAccountHistory implements AccountHistoryStore {
 constructor(private readonly db:Database){}
 async list(tenant:string,account:string,viewer:string|null,after:string,limit:number){
  // accounts.id is globally primary-keyed; report ownership follows its target tenant.
  // Only the superadmin scope (null viewer) may follow an exact reporter ID across tenants.
  const result=await this.db.query<AccountHistoryItem>(`SELECT
   f.domain AS kind, jsonb_build_array(f.domain,f.case_id,f.attempt_id)::text AS id,
   jsonb_build_array(f.submitted_at::text,f.domain,f.case_id,f.attempt_id)::text AS cursor,
   f.tenant_id,$2::text AS account_id,f.submitted_at::text AS created_at,f.status,f.source_version::text,
   f.evidence->'snapshot'->>'name' AS title,f.evidence->>'publication_id' AS publication_id,
   CASE WHEN f.domain='review' THEN f.attempt_id END AS review_id,
   o.id AS work_order_id,o.conclusion,
   CASE WHEN f.domain='report' THEN f.account_id END AS reporter_id,
   CASE WHEN f.domain='report' THEN f.evidence->>'target_account_id' END AS target_account_id
   FROM business_archive.case_files f LEFT JOIN business_archive.work_orders o
    ON o.tenant_id=f.tenant_id AND o.domain=f.domain AND o.case_id=f.case_id AND o.attempt_id=f.attempt_id
   WHERE (f.tenant_id=$1 OR ($3::text IS NULL AND f.domain='report' AND f.account_id=$2))
    AND f.domain IN ('review','report')
    AND (f.account_id=$2 OR (f.domain='report' AND f.evidence->>'target_account_id'=$2))
    AND ($3::text IS NULL OR o.assignee=$3 OR (o.config->'reviewers') ? $3)
    AND ($4::jsonb IS NULL OR (f.submitted_at,f.domain,f.case_id,f.attempt_id) < (($4::jsonb->>0)::timestamptz,$4::jsonb->>1,$4::jsonb->>2,$4::jsonb->>3))
   ORDER BY f.submitted_at DESC,f.domain DESC,f.case_id DESC,f.attempt_id DESC LIMIT $5`,[tenant,account,viewer,after||null,limit]);
  return result.rows;
 }
}

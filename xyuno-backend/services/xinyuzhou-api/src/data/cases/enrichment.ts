import type { ImageContent } from '../../business/ports/case-archive.js';
import { sql } from 'drizzle-orm';
import type { Database } from '../database.js';
import { withOrm } from '../orm.js';
import type { CaseDomain } from '../../business/ports/case-archive.js';

const resources = {
    review:['product_reviews','account_id'],creator:['product_creators','account_id'],
    report:['product_reports','target_account_id'],participation:['product_participations','account_id'],
    withdrawal:['product_withdrawals','account_id'], support:['product_tickets','account_id'],
    payment_review:['payment_reviews','account_id'],
    // The applicant is an operator identity, so no account joins: nothing in this domain is read through the account directory.
    notice_grant:['notice_batches','account_id'],
    // Same: the applicant is an operator identity.
    creator_settlement:['creator_adjustments','account_id'],
} as const;
export class PgCaseEnrichment {
    constructor(private readonly db:Database) {}
    accounts(domain:CaseDomain,ids:string[],tenant:string|null) {
        const [table,owner]=resources[domain];
        return withOrm(this.db,async orm=>(await orm.execute<{id:string; account_name:string|null;upstream_user_id:string|null}>(
            sql`SELECT x.id,a.display->>'name' AS account_name,a.upstream_user_id FROM ${sql.identifier(table)} x
                JOIN accounts a ON a.id=x.${sql.identifier(owner)}
                WHERE x.id=ANY(${sql.param(ids)}::text[]) AND (${tenant}::text IS NULL OR a.tenant_id=${tenant})
                ${domain==='review'?sql`UNION ALL SELECT g.id,a.display->>'name',a.upstream_user_id FROM generation_reviews g
                    JOIN accounts a ON a.id=g.account_id WHERE g.id=ANY(${sql.param(ids)}::text[]) AND (${tenant}::text IS NULL OR a.tenant_id=${tenant})`:sql.empty()}`)).rows);
    }
    /** Candidate ids by current name; the caller's JS toLowerCase check on the names it then loads decides the final match. */
    accountsByName(domain:CaseDomain,text:string,tenant:string|null,limit:number) {
        const [table,owner]=resources[domain];
        return withOrm(this.db,async orm=>(await orm.execute<{id:string}>(
            sql`SELECT a.id FROM accounts a
                WHERE (${tenant}::text IS NULL OR a.tenant_id=${tenant}) AND strpos(lower(coalesce(a.display->>'name','')),lower(${text}::text))>0
                AND a.id IN (SELECT x.${sql.identifier(owner)} FROM ${sql.identifier(table)} x)
                ORDER BY a.id LIMIT ${limit}`)).rows.map(row=>row.id));
    }
    previews(ids:string[],tenant:string|null,mediaOwner?:string) {
        // The exact review references and the private retention mapping both bind the asset to this case.
        return withOrm(this.db,async orm=>(await orm.execute<{review_id:string;id:string;width:number;height:number;bytes:number;object_key:string;content:ImageContent}>(
            sql`SELECT r.id AS review_id,s.id,s.width,s.height,s.bytes,s.object_key,r.snapshot->'content' AS content
                FROM product_reviews r JOIN accounts a ON a.id=r.account_id
                JOIN LATERAL (
                    SELECT ar.asset_id FROM asset_references ar WHERE ar.account_id=r.account_id AND ar.kind='publication' AND ar.resource_id=r.id
                    UNION SELECT ar.asset_id FROM case_archive_assets ar WHERE ar.review_id=r.id
                ) eligible ON true JOIN assets s ON s.id=eligible.asset_id AND s.status='ready'
                WHERE r.id=ANY(${sql.param(ids)}::text[]) AND (${tenant}::text IS NULL OR a.tenant_id=${tenant})
                AND (${mediaOwner??null}::text IS NULL OR r.account_id=${mediaOwner??null})
                UNION ALL SELECT g.id,s.id,s.width,s.height,s.bytes,s.object_key,jsonb_build_object('imageId',s.id)
                FROM generation_reviews g JOIN accounts a ON a.id=g.account_id
                JOIN case_archive_assets ref ON ref.review_id=g.id JOIN assets s ON s.id=ref.asset_id AND s.status='ready'
                WHERE g.id=ANY(${sql.param(ids)}::text[]) AND (${tenant}::text IS NULL OR a.tenant_id=${tenant})
                AND (${mediaOwner??null}::text IS NULL OR g.account_id=${mediaOwner??null})
                AND s.id=ANY(g.input_images || g.generated_images || g.generated_audio)`)).rows);
    }
}

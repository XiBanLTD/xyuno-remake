import type { AuditRecord } from "../../business/ports/security-audit.js";
import { auditResultEvidence, type AuditDimensionId } from "../../shared/security-audit-results.js";
import type { Database } from "../database.js";
import { dashboardLabels } from "./dashboard-filter.js";

type Projection = {
    metadata: Record<string, unknown>;
    dimensions: Array<[AuditDimensionId, boolean | null]>;
    dimension_labels: Array<[AuditDimensionId, string[]]>;
    invalid_scan_result: boolean;
    labels: string[];
};
export type DashboardProjectionRow = AuditRecord & {dashboard_revision: string | null; dashboard_projection: Projection | null};
type Pending = {id: string; revision: string; evidence: Projection};

const metadataKeys = ["source","direction","status","failure_reason","modality","model_id","model_version","policy_ref","policy_version"];
export const dashboardProjectionJoin = `LEFT JOIN LATERAL (
    SELECT evidence FROM business_archive.security_audit_dashboard_projection c
    WHERE c.record_id=security_audit_records.id AND c.revision=security_audit_records.dashboard_revision
) dashboard_cache ON true`;
export const dashboardProjectionColumns = `id,request_time::text,service_code,risk_level,suggestion,account_id,tenant_id,card_id,conversation_id,
    CASE WHEN content IS NOT NULL AND content<>'' THEN '1' END AS content,
    CASE WHEN dashboard_cache.evidence IS NULL THEN scan_result END AS scan_result,
    CASE WHEN dashboard_cache.evidence IS NULL THEN labels END AS labels,
    COALESCE(dashboard_cache.evidence->'metadata',raw) AS raw,
    dashboard_revision,dashboard_cache.evidence AS dashboard_projection`;

export class DashboardEvidenceProjection {
    private readonly changes: Pending[] = [];
    read(row: DashboardProjectionRow) {
        const cached = row.dashboard_projection;
        if (cached) return {
            dimensions: new Map(cached.dimensions.map(([id,risk])=>[id,risk===null?undefined:risk])),
            dimension_labels: new Map(cached.dimension_labels.map(([id,labels])=>[id,new Set(labels)])),
            invalid_scan_result: cached.invalid_scan_result,
            labels: cached.labels,
        };
        const evidence = auditResultEvidence(row);
        const labels = dashboardLabels(row,evidence.labels);
        if (row.dashboard_revision && this.changes.length < 10000) this.changes.push({
            id:row.id,revision:row.dashboard_revision,
            evidence:{
                metadata:Object.fromEntries(metadataKeys.map(key=>[key,row.raw[key]])),
                dimensions:[...evidence.dimensions].map(([id,risk])=>[id,risk??null]),
                dimension_labels:[...evidence.dimension_labels].map(([id,values])=>[id,[...values]]),
                invalid_scan_result:evidence.invalid_scan_result,
                labels,
            },
        });
        return {...evidence,labels};
    }
    async persist(db: Database) {
        for (let start=0;start<this.changes.length;start+=1000) {
            await db.query(`
                INSERT INTO business_archive.security_audit_dashboard_projection AS p(record_id,revision,evidence)
                SELECT c.id,c.revision,c.evidence FROM jsonb_to_recordset($1::jsonb) AS c(id text,revision bigint,evidence jsonb)
                JOIN business_archive.security_audit_records r ON r.id=c.id AND r.dashboard_revision=c.revision
                ORDER BY c.id ON CONFLICT(record_id) DO UPDATE SET revision=EXCLUDED.revision,evidence=EXCLUDED.evidence
                WHERE p.revision<EXCLUDED.revision`,
                [JSON.stringify(this.changes.slice(start,start+1000))]);
        }
    }
}

import { requireValue } from "../rules.js";
import type { AuditMetricFilter, AuditMetricName, AuditMetricStore } from "../ports/audit-metrics.js";
import { mayReviewSafetyRisk } from "./risk-reviews.js";
import { auditExportLimit } from "./csv.js";

type Actor = { id: string; role: string; tenant_id?: string | null; capabilities?: unknown; permissions?: unknown };
export const auditMetricMinSegment = 10;

export class AuditMetrics {
    constructor(private readonly store: AuditMetricStore) {}
    private scope(actor: Actor, filter: AuditMetricFilter) {
        requireValue(actor.role === "superadmin" || ["admin", "dealer", "reviewer"].includes(actor.role) && !!actor.tenant_id,
            "permission_denied", "没有安全审计读取权限。", "forbidden");
        requireValue(!filter.tenant_id || actor.role === "superadmin" || actor.tenant_id === filter.tenant_id,
            "permission_denied", "没有该租户的读取权限。", "forbidden");
        return {superadmin: actor.role === "superadmin" && !filter.tenant_id, tenant_id: filter.tenant_id ?? actor.tenant_id ?? undefined, include_risk_profile: mayReviewSafetyRisk(actor)};
    }
    async summary(actor: Actor, filter: AuditMetricFilter) {
        const result = await this.store.summary(this.scope(actor, filter), filter);
        return {period:{from:filter.from,to:filter.to,time_zone:"Asia/Shanghai"},minimum_segment_size:auditMetricMinSegment,...result};
    }
    async records(actor: Actor, filter: AuditMetricFilter, metric: AuditMetricName, page: number, size: number, exporting: boolean) {
        const scope = this.scope(actor, filter);
        const result = await this.store.records(scope, filter, metric, exporting ? 0 : (page - 1) * size, exporting ? auditExportLimit : size);
        if (!exporting) return {...result,page,page_size:size,protected:result.total===null};
        requireValue(result.total!==null, "audit_small_sample", "样本量不足，无法导出明细。", "forbidden");
        requireValue(result.total<=auditExportLimit, "export_limit_exceeded", "导出最多支持 5000 条，请缩小筛选范围。", "unprocessable");
        const keys = ["id","occurred_at","source","scene","direction","channel","model_id","model_version","role_card_version","policy_version","risk_level","categories","coverage"] as const;
        const cell = (value: unknown) => '"' + String(value ?? "").replace(/^[\s\u0000-\u001f]*[=+@-]/, match => "'" + match).replaceAll('"', '""') + '"';
        const lines = [keys.join(","), ...result.items.map(item => keys.map(key => cell(item[key])).join(","))];
        return {filename:"防护统计明细.csv",csv:"\uFEFF" + lines.join("\r\n") + "\r\n",record_count:result.total,
            content_type:"text/csv;charset=utf-8",limit:auditExportLimit};
    }
}

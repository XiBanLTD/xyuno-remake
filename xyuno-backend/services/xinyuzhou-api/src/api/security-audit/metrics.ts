import { auditMetricCategories, auditMetricNames, type AuditMetricFilter, type AuditMetricName } from "../../business/ports/audit-metrics.js";
import type { AuditMetrics } from "../../business/security-audit/metrics.js";
import { BusinessError, requireValue } from "../errors.js";
import { legacyAsync } from "../failures.js";
import type { AdminRequest } from "../router.js";

export const auditMetricsPath = /^\/admin\/v1\/product\/security-audit\/dashboard\/metrics(?:\/|$)/;
export function auditMetricsAdmin(service: AuditMetrics, input: AdminRequest) {
    return legacyAsync(async () => {
        const path = input.path.replace(auditMetricsPath, "").replace(/\/$/, "");
        if (input.method !== "GET" || (path !== "" && path !== "records" && path !== "records/export"))
            throw new BusinessError(404, "not_found", "防护统计接口不存在。");
        const params = input.url.searchParams;
        const from = params.get("from"), to = params.get("to");
        const date = (parameter: string) => /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(parameter) ? Date.parse(parameter) : NaN;
        const end = to === null ? Date.now() : date(to);
        const start = from === null ? end - 86400000 : date(from);
        requireValue((from===null)===(to===null) && Number.isFinite(start) && Number.isFinite(end) &&
            start<end && end-start<=90*86400000 && end<=Date.now()+60000,
            "invalid_date_range", "请选择有效的统计区间，最长 90 天。");
        const filter = {from:new Date(start).toISOString(),to:new Date(end).toISOString()} as AuditMetricFilter;
        for (const name of ["tenant_id","model_id","model_version","policy_ref","policy_version","role_card_version","channel","scene","audit_source","risk_category","risk_level"] as const) {
            const value = params.get(name);
            if (value===null) continue;
            requireValue(value.length>0 && value.length<=160 && !value.includes("\0"),"invalid_query","防护统计筛选无效。");
            Object.assign(filter,{[name]:value});
        }
        requireValue((!filter.audit_source || ["all","realtime","cloud","card"].includes(filter.audit_source)) &&
            (!filter.risk_category || (auditMetricCategories as readonly string[]).includes(filter.risk_category)) &&
            (!filter.risk_level || /^R[0-4]$/.test(filter.risk_level)),
            "invalid_query","防护统计筛选无效。");
        if (!path) return service.summary(input.actor, filter);
        const metric = params.get("metric") ?? "eligible";
        const page = Number(params.get("page") ?? 1), size = Number(params.get("page_size") ?? 25);
        requireValue((auditMetricNames as readonly string[]).includes(metric) && Number.isSafeInteger(page) && page>=1 && page<=100000 &&
            Number.isSafeInteger(size) && size>=1 && size<=100,"invalid_query","防护统计指标或分页无效。");
        return service.records(input.actor,filter,metric as AuditMetricName,page,size,path==="records/export");
    });
}

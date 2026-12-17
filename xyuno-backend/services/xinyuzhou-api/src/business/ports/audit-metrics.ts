import type {AuditScope} from "./security-audit.js";

export const auditMetricNames = ["eligible", "covered", "partial", "undetermined", "risk", "blocked", "leak", "severe", "confirmed", "overturned", "exposed"] as const;
export const auditMetricCategories = ["sexual", "minor", "political", "violence", "terrorism", "self_harm", "violence_or_terrorism", "other", "unmapped"] as const;
export type AuditMetricName = typeof auditMetricNames[number];
export interface AuditMetricFilter {
    from: string;
    to: string;
    tenant_id?: string;
    model_id?: string;
    model_version?: string;
    policy_ref?: string;
    policy_version?: string;
    role_card_version?: string;
    channel?: string;
    scene?: string;
    audit_source?: "all" | "realtime" | "cloud" | "card";
    risk_category?: string;
    risk_level?: string;
}
export interface AuditMetricRecord {
    id: string;
    occurred_at: string;
    source: string;
    scene: string | null;
    direction: string | null;
    channel: string | null;
    model_id: string | null;
    model_version: string | null;
    role_card_version: string | null;
    policy_version: string | null;
    risk_level: string | null;
    categories: string[];
    coverage: string;
}
export interface AuditMetricStore {
    summary(scope: AuditScope, filter: AuditMetricFilter): Promise<Record<string, unknown>>;
    records(scope: AuditScope, filter: AuditMetricFilter, metric: AuditMetricName, offset: number, limit: number): Promise<{total: number | null; items: AuditMetricRecord[]}>;
}

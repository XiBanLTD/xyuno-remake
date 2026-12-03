export type AuditScope = { kind: "account" | "device"; id: string };
export const platformAuditSources = ['access_audit', 'sync_jobs', 'voice_registrations', 'voice_deletions', 'voice_previews'] as const;
export type PlatformAuditSource = typeof platformAuditSources[number];
export interface AuditItem {
  id: string;
  actor_id: string;
  action: string;
  target: string;
  status: string;
  created_at: string;
  result: unknown;
}
export interface AuditRepository {
  sourceItems(
    actorId: string | undefined,
    scope: AuditScope | undefined,
    limit: number,
  ): Promise<AuditItem[]>;
  detail(scope: AuditScope): Promise<Record<string, unknown> | undefined>;
}

export const auditSortFields = ['created_at','action','target','actor_id','status'] as const;
export type AuditOrder = { field: typeof auditSortFields[number]; direction: 'asc' | 'desc' };
export interface AuditRange {
  order?: AuditOrder;
  from: string;
  to: string;
  status?: string;
  statuses?: string[];
  target?: string;
  q?: string;
}
export interface AuditCursor {
  sort?: string;
  value?: string;
  created_at: string;
  sort_key: string;
}
export interface AuditRangeItem extends AuditItem {
  sort_key: string;
}
export interface AuditAggregate {
  kind: "day" | "target";
  day: string | null;
  status: string | null;
  target: string | null;
  count: number;
}
export interface AuditRangeRepository {
  aggregate(
    actorId: string | undefined,
    range: AuditRange,
  ): Promise<AuditAggregate[]>;
  page(
    actorId: string | undefined,
    range: AuditRange,
    cursor: AuditCursor | undefined,
    limit: number,
  ): Promise<AuditRangeItem[]>;
}

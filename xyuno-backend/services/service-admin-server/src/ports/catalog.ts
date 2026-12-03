export interface CatalogOwner {
    sn: string;
    code: string;
    config: unknown;
}
export interface CatalogDraft {
    revision: number | bigint;
    fields: Record<string, unknown>;
    state: string;
    message: string;
}
export interface CatalogRepository {
    owners(creatorId?: string): Promise<CatalogOwner[]>;
    draft(sn: string, code: string): Promise<CatalogDraft | null>;
}
export interface CloudSnapshot {
    data: Record<string, unknown>;
    checked_at: string;
}
export interface SnapshotRepository {
    get(kind: string, identity: string): Promise<CloudSnapshot | null>;
}
export interface CatalogConfiguration {
    configuredSns: readonly string[];
    defaultAppCode?: string;
}

export interface AnnouncementContent {
    title: string;
    content: string;
    expires_at: string | null;
}
export interface Announcement extends AnnouncementContent {
    id: string;
    tenant_id: string;
    revision: number;
    online: boolean;
    published: (AnnouncementContent & {
        published_at: string;
        revision: number;
    }) | null;
    /** A planned publish of the draft at `revision`; any later draft change invalidates it. */
    schedule?: AnnouncementSchedule | null;
    created_at: string;
    updated_at: string;
}
export interface AnnouncementSchedule {
    publish_at: string;
    revision: number;
    actor_id: string;
    state: 'pending' | 'done' | 'failed';
    error?: string;
    published_at?: string;
}
export interface AnnouncementOperation {
    fingerprint: string;
    result: Record<string, unknown>;
}
export interface AnnouncementStore {
    list(tenant: string | null, query: {
        page: number;
        page_size: number;
        status: string;
        q: string;
        now: string;
        client: boolean;
    }): Promise<{
        items: Announcement[];
        total: number;
    }>;
    /** Totals per derived status under the same tenant and search predicates as list(). */
    counts(tenant: string | null, query: { q: string; now: string }): Promise<Record<'all' | 'draft' | 'published' | 'offline' | 'expired', number>>;
    get(tenant: string | null, id: string): Promise<Announcement | undefined>;
    /** Pending schedules due by `now`, oldest first. */
    dueSchedules(now: string, limit: number): Promise<{ tenant_id: string; id: string }[]>;
    put(row: Announcement): Promise<void>;
    remove(tenant: string, id: string): Promise<void>;
    operation(tenant: string, actor: string, key: string): Promise<AnnouncementOperation | undefined>;
    saveOperation(tenant: string, actor: string, key: string, operation: AnnouncementOperation): Promise<void>;
    audit(tenant: string, actor: string, action: string, row: Announcement): Promise<void>;
}
export interface AnnouncementRepository {
    transaction<T>(tenant: string | null, write: boolean, run: (store: AnnouncementStore) => Promise<T>): Promise<T>;
}

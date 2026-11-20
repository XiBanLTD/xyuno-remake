export interface SyncJob {
    id: string;
    actor_id: string;
    target: string;
    state: string;
    message: string;
    created_at: string;
    finished_at: string | null;
    [key: string]: unknown;
}
export interface SyncRepository {
    latest(jobId: string | undefined, actorId: string | undefined): Promise<SyncJob | undefined>;
}
export interface BenchmarkReportRepository {
    // undefined means the configured historical report does not exist.
    read(): Promise<unknown>;
}

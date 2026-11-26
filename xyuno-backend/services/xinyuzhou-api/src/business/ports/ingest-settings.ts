export interface IngestSettings {
    stats_interval_minutes: number;
    revision: number;
    updated_by: string | null;
    updated_at: string;
}
export interface IngestSettingsStore {
    read(): Promise<IngestSettings>;
    /** Saves when the stored revision still equals `revision`; undefined when another change won. */
    change(minutes: number, revision: number, actor: string): Promise<IngestSettings | undefined>;
}

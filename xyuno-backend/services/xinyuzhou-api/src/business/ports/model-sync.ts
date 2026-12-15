export type ModelTarget = {tenant_id: string; node_id: string};
export type ReleaseNotice = {event_id: string; sequence: string; digest: string; emergency: boolean};
export type AppliedRelease = {
    sequence: string;
    digest: string;
    payload: string;
    acked: boolean;
    target_sequence: string;
    target_digest: string | null;
};
export type FailureCode = 'digest_conflict' | 'invalid_snapshot' | 'apply_failed';
export interface SnapshotStore {
    current(): Promise<AppliedRelease | undefined>;
    activate(event: ReleaseNotice, payload: string): Promise<AppliedRelease | undefined>;
    observe(event: ReleaseNotice): Promise<void>;
    invalidate(): Promise<void>;
    confirm(event: ReleaseNotice, lease: string, payload: string): Promise<void>;
}
export interface ModelPeer {
    failure?(event: ReleaseNotice, code: FailureCode): Promise<unknown>;
    latest(): Promise<{event: ReleaseNotice | null}>;
    snapshot(event: ReleaseNotice): Promise<{payload: string}>;
    acknowledge(event: ReleaseNotice): Promise<{ok: boolean; lease_expires_at?: string}>;
}

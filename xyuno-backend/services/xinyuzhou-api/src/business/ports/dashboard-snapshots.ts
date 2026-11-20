import type { DashboardQuery } from './product-dashboard.js';

export interface DashboardSpec { scope: string | null; query: DashboardQuery }
export type DashboardPayload = Record<string, unknown>;
export interface RefreshSettings { interval_minutes: number; revision: number }

export interface DashboardSnapshots {
    settings(): Promise<RefreshSettings>;
    changeSettings(minutes: number, expectedRevision: number): Promise<RefreshSettings | undefined>;
    read(spec: DashboardSpec): Promise<DashboardPayload | null>;
    lockCold(spec: DashboardSpec): Promise<DashboardPayload | null>;
    save(spec: DashboardSpec, payload: DashboardPayload): Promise<void>;
    claimDue(spec: DashboardSpec): Promise<boolean>;
}

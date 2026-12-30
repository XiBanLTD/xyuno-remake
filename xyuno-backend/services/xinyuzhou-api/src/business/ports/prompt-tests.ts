import type { JobModelTarget } from './jobs.js';
/** Batch 6 (C11, H8): the operator's prompt test runs as a durable task of a configured test account, never of a player. */
export interface PromptTestAccount {
    id: string;
    tenant_id: string;
    credential: string;
    grants: string[];
}
export interface PromptTestHost {
    /** The test account (authenticated from its configured SK), or a business error when none is configured. */
    account(): Promise<PromptTestAccount>;
    /** Seals the account's credential for the task row, as player tasks do. */
    seal(credential: string): string;
    /** The model the test runs on: the snapshot's `prompt_test` purpose, else the Lingxin route. */
    model(): Promise<string>;
    modelTarget?: JobModelTarget;
}
export interface PromptTestRow extends Record<string, unknown> {
    id: string;
    status: string;
    result: { text?: string } | null;
    error: { code?: string; message?: string } | null;
    input: { prompt_test?: { actor_id: string; prompt_id: string; version: number }; conversation?: { model?: string } };
    created_at: string;
    updated_at: string;
}
export interface PromptTestRepository {
    /** Registers the task in the caller's transaction; the account and request id are unique together. */
    insert(row: { id: string; account_id: string; request_id: string; fingerprint: string; input: unknown; credential: string }): Promise<void>;
    find(id: string): Promise<PromptTestRow | undefined>;
}
export interface PromptTestScope {
    host: PromptTestHost;
    jobs: PromptTestRepository;
}

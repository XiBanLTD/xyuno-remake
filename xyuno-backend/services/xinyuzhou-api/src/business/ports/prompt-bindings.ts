/** Batch 6 (C10, H9): the text of a published prompt version bound to a purpose, frozen into the tasks that use it. */
export const bindingPurposes = ['role', 'memory_short', 'memory_long', 'lingxin_lite', 'agent', 'support'] as const;
export type BindingPurpose = typeof bindingPurposes[number];
export interface BindingRow extends Record<string, unknown> {
    purpose: BindingPurpose;
    /** '' for the platform-wide binding. */
    tenant_id: string;
    prompt_id: string;
    version: number;
    checksum: string;
    revision: number;
    updated_by: string;
    updated_at: string;
    length: number;
}
export interface BindingText extends BindingRow { content: string }
export interface BindingHistoryRow extends Record<string, unknown> {
    id: string;
    purpose: BindingPurpose;
    tenant_id: string;
    action: 'bind' | 'unbind';
    prompt_id: string;
    version: number;
    revision: number;
    actor_id: string;
    created_at: string;
}
export interface PromptBindingRepository {
    /** `tenant` limits to that tenant's rows plus the platform-wide ones; null lists all. */
    list(tenant: string | null): Promise<BindingRow[]>;
    history(tenant: string | null, limit: number): Promise<BindingHistoryRow[]>;
    /** Locks the row of one scope (or reports it absent). */
    lock(purpose: BindingPurpose, tenant: string): Promise<BindingRow | undefined>;
    /** The binding in force for a tenant: its own, else the platform-wide one. */
    resolve(purpose: BindingPurpose, tenant: string): Promise<BindingText | undefined>;
    save(row: { purpose: BindingPurpose; tenant: string; prompt_id: string; version: number; checksum: string; content: string; revision: number; actor: string }): Promise<void>;
    remove(purpose: BindingPurpose, tenant: string): Promise<void>;
    append(entry: { purpose: BindingPurpose; tenant: string; action: 'bind' | 'unbind'; prompt_id: string; version: number; checksum: string; revision: number; actor: string }): Promise<void>;
}

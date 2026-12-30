import { randomUUID } from 'node:crypto';
import { BusinessError } from '../rules.js';
import type { JobsScope, Job, JobConversation, JobAccount } from '../ports/jobs.js';
export const id = (prefix: string) => `${prefix}_${randomUUID()}`;
export function problem(value: unknown): Error & {
    code?: string;
    details?: Record<string, unknown>;
} {
    // A structural view for inspecting caught failures; rethrow preserves identity.
    return value as Error & {
        code?: string;
        details?: Record<string, unknown>;
    };
}
export async function owned(scope: JobsScope, account: JobAccount | null, table: 'generation_jobs', resource: unknown, lock?: boolean): Promise<Job>;
export async function owned(scope: JobsScope, account: JobAccount | null, table: 'conversations', resource: unknown, lock?: boolean): Promise<JobConversation>;
export async function owned(scope: JobsScope, account: JobAccount | null, table: 'generation_jobs' | 'conversations', resource: unknown, lock = false) {
    if (!account)
        throw new TypeError('Missing authorized job account');
    const row = table === 'generation_jobs' ? await scope.jobs.findOwnedJob(account.id, resource, lock) : await scope.jobs.findOwnedConversation(account.id, resource, lock);
    if (!row)
        throw new BusinessError('missing', 'not_found', '内容不存在或无权访问。');
    return row;
}
export function publicTask(row: Job) {
    const statuses: Record<string, string> = { pending: 'queued', running: 'running', unknown: 'unknown', completed: 'completed', failed: 'failed', cancelled: 'cancelled', expired: 'expired' };
    const state = statuses[row.status] || 'unknown';
    const action = !row.kind ? null : row.kind === 'support' ? 'support.assistant' : row.kind === 'prompt_test' ? 'prompt.test' : ['polish', 'character-draft', 'reply-hints', 'status-preview'].includes(row.kind) ? `assist.${row.kind}` : `conversation.${row.kind}`;
    return { id: row.id, task_id: row.id, conversation_id: row.conversation_id, status: row.status, task_status: state, action: row.action || action, phase: row.phase || null, action_id: row.action_id || null, request_id: row.request_id, result: row.result, error: row.error, next_poll_ms: state === 'queued' ? 2000 : state === 'running' ? 1000 : null };
}

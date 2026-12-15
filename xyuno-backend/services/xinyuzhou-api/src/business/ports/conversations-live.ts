import type { ConversationSnapshot } from './conversations.js';
export interface LiveAccount {
    id: string;
    grants: string[];
    [key: string]: unknown;
}
export interface LiveTask extends Record<string, unknown> {
    id: string;
    status: string;
    task_status?: string;
    result?: unknown;
    error?: unknown;
}
export interface LiveEvent extends Record<string, unknown> {
    seq: string | number;
    payload: Record<string, unknown> & {
        type?: string;
        data?: string;
    };
}
export interface LiveRepository {
    conversationWork(id: unknown, accountId: string): Promise<{
        kind: string;
        work_snapshot: ConversationSnapshot;
    } | undefined>;
    conversationExists(id: unknown, accountId: string): Promise<boolean>;
    requestTask(accountId: string, requestId: unknown): Promise<{
        id: string;
    } | undefined>;
    subscribedTask(accountId: string, requestId: string): Promise<LiveTask | undefined>;
    events(jobId: string, after: number): Promise<LiveEvent[]>;
}
export interface LiveProduct {
    enforce(account: LiveAccount, options?: {
        kind?: string;
        work?: ConversationSnapshot;
    }): Promise<unknown>;
}
export interface LiveScope {
    repository: LiveRepository;
    product?: LiveProduct;
}
export interface LiveUnit extends LiveScope {
    transaction<T>(run: (scope: LiveScope) => Promise<T>): Promise<T>;
}
export interface LiveJobs {
    get?(account: LiveAccount, id: string): Promise<LiveTask>;
    enqueue(account: LiveAccount, id: unknown, kind: 'turn', input: {
        expected_revision: unknown;
        input: unknown;
        audio: boolean;
    }, requestId: unknown): Promise<LiveTask>;
    cancel(account: LiveAccount, id: string, requestId: string): Promise<LiveTask>;
    watch(accountId: string, requestId: string, wake: () => void): () => void;
}
export interface LiveSubmission {
    conversation_id?: unknown;
    expected_revision?: unknown;
    audio?: unknown;
    request_id?: unknown;
}

import type { ConversationAccount, Conversation } from './conversations.js';
export interface ConversationShare extends Record<string, unknown> {
    id: string;
    account_id: string;
    conversation_id: string;
    title: string;
    messages: unknown;
    created_at: Date;
    active: boolean;
}
export interface ConversationShareHeader extends Record<string, unknown> {
    id: string;
    title: string;
    created_at: Date;
}
export interface ConversationRead extends Record<string, unknown> {
    account_id: string;
    conversation_id: string;
    through_seq: number;
}
export interface SharedMessage extends Record<string, unknown> {
    id: string;
    role: string;
    content: string;
    created_at: Date;
}
export interface ConversationsProductRepository {
    findShare(id: string): Promise<ConversationShare | undefined>;
    withdrawShare(id: string): Promise<void>;
    findConversation(accountId: string, id: string): Promise<Conversation | undefined>;
    findMessage(id: unknown, conversationId: string): Promise<{
        seq: number;
    } | undefined>;
    markRead(accountId: string, conversationId: string, seq: number): Promise<ConversationRead>;
    /** Newest first, strictly after the boundary share when `cursor` is given (the boundary may since have been withdrawn). */
    listShares(accountId: string, conversationId: string, cursor: string | null, limit: number): Promise<ConversationShareHeader[]>;
    shareExists(accountId: string, conversationId: string, id: string): Promise<boolean>;
    sharedMessages(conversationId: string, ids: unknown[]): Promise<SharedMessage[]>;
    createShare(id: string, accountId: string, conversationId: string, title: string, messages: unknown): Promise<ConversationShareHeader>;
}
export interface ConversationsProductScope {
    repository: ConversationsProductRepository;
    product: {
        account(id: string): Promise<unknown>;
        enforce(account: ConversationAccount, options?: {
            kind?: string;
        }): Promise<{
            youth_enabled: boolean;
        }>;
        blocked(accountId: string, otherId: string): Promise<boolean>;
    };
}
export interface ConversationsProductUnit {
    transaction<T>(run: (scope: ConversationsProductScope) => Promise<T>): Promise<T>;
    mutation(account: ConversationAccount, key: unknown, request: unknown, run: (scope: ConversationsProductScope) => Promise<unknown>): Promise<unknown>;
}
export interface ConversationsProductInput {
    account: ConversationAccount;
    method: string;
    path: string;
    body: unknown;
    requestId: unknown;
    /** Raw `limit` / `cursor` query values of the share listing. */
    listing: {
        limit: string | null;
        cursor: string | null;
    };
    target: {
        kind: 'share';
        id: string;
    } | {
        kind: 'read' | 'shares';
        id: string;
    };
}

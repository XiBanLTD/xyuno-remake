import type { Work, Publication } from './works.js';
import type { BoundedPaging } from '../pagination.js';
import type { Conversation, ConversationMessageQuery } from './conversations.js';
export interface ResourceAccount extends Record<string, unknown> {
    id: string;
    tenant_id: string;
    tokenHash: string;
    revision: number;
    profile_settings: {
        injection_enabled?: boolean;
    };
    applicationId?: string;
}
export interface ResourceQuery {
    operation: string;
    keys?: string[];
    directory?: boolean;
    id: string;
    childId: string;
    limit: string | null;
    cursor: string | null;
    kind: string | null;
    q: string;
    candidates: string;
    /** Raw `facts_limit` / `facts_cursor` of `/profile`. */
    facts: { limit: string | null; cursor: string | null };
    messages: ConversationMessageQuery;
}
export interface ResourceCommand {
    operation: string;
    id: string;
    childId: string;
    method: string;
    path: string;
    body: unknown;
}
export interface ResourceScope {
    enforce(account: ResourceAccount, options?: {
        kind?: string;
        work?: Work;
    }): Promise<unknown>;
    requireCapability(account: ResourceAccount, capability: string, configuration: unknown, appId: string): Promise<unknown>;
    findWork(account: ResourceAccount, id: unknown): Promise<Work | undefined>;
    findPublication(account: ResourceAccount, id: string): Promise<Publication | undefined>;
    findConversation(account: ResourceAccount, id: string): Promise<Conversation | undefined>;
    directoryList(kind: 'works' | 'conversations' | 'publications', accountId: string, cursor: string, limit: number, workKind: string | null): Promise<({ id: string } & Record<string, unknown>)[]>;
    publications(accountId: string, cursor: string, limit: number): Promise<Publication[]>;
    summary(conversationId: string): Promise<unknown | undefined>;
    memoryBlocks(conversationId: string): Promise<Record<string, unknown>[]>;
    diagnostics(account: ResourceAccount, conversation: Conversation): Promise<unknown>;
    workList(account: ResourceAccount, paging: {
        limit: number;
        cursor: string;
    }, kind: string | null): Promise<unknown>;
    discovery(account: ResourceAccount, paging: {
        limit: number;
        cursor: string;
    }, q: string): Promise<unknown>;
    publicWork(account: ResourceAccount, id: string): Promise<unknown>;
    personasList(accountId: string, limit: number, cursor: string): Promise<unknown>;
    persona(accountId: string, id: string): Promise<unknown>;
    accountDetails(accountId: string): Promise<Record<string, unknown> & { preferences: Record<string, unknown>; revision: number }>;
    profile(account: ResourceAccount, paging: BoundedPaging): Promise<unknown>;
    conversationList(account: ResourceAccount, paging: {
        limit: number;
        cursor: string;
    }): Promise<unknown>;
    conversationView(account: ResourceAccount, id: string, latest: boolean): Promise<unknown>;
    conversationDetail(account: ResourceAccount, id: string): Promise<unknown>;
    conversationWorkPreview(account: ResourceAccount, id: string): Promise<unknown>;
    conversationMessages(account: ResourceAccount, id: string, query: ConversationMessageQuery): Promise<unknown>;
    conversationMemories(account: ResourceAccount, id: string, memoryId: string | null, method: string, body: unknown, paging?: BoundedPaging): Promise<unknown>;
    conversationState(account: ResourceAccount, id: string, method: string, body: unknown): Promise<unknown>;
    conversationCandidates(account: ResourceAccount, id: string, paging: BoundedPaging): Promise<unknown>;
    conversationSaves(account: ResourceAccount, id: string): Promise<unknown>;
    removeAsset(account: ResourceAccount, id: string, body: unknown): Promise<unknown>;
    migrationReport(account: ResourceAccount, source: string): Promise<{
        report: unknown;
    } | undefined>;
    importWorkspace(account: ResourceAccount, snapshot: unknown): Promise<unknown>;
    updatePreferences(account: ResourceAccount, body: unknown): Promise<unknown>;
    createWork(account: ResourceAccount, body: unknown): Promise<unknown>;
    updateWork(account: ResourceAccount, id: string, body: unknown): Promise<unknown>;
    removeWork(account: ResourceAccount, id: string, body: unknown): Promise<unknown>;
    publish(account: ResourceAccount, body: unknown): Promise<unknown>;
    updatePublication(account: ResourceAccount, id: string, body: unknown): Promise<Publication>;
    copyPublication(account: ResourceAccount, id: string, body: unknown): Promise<unknown>;
    createPersona(account: ResourceAccount, body: unknown): Promise<unknown>;
    changePersona(account: ResourceAccount, id: string, method: string, body: unknown): Promise<unknown>;
    updateProfileSettings(account: ResourceAccount, body: unknown): Promise<unknown>;
    changeProfileFact(account: ResourceAccount, id: string, method: string, body: unknown): Promise<unknown>;
    createConversation(account: ResourceAccount, body: unknown): Promise<unknown>;
    updateConversation(account: ResourceAccount, id: string, body: unknown): Promise<unknown>;
    removeConversation(account: ResourceAccount, id: string, body: unknown): Promise<unknown>;
    conversationAppearance(account: ResourceAccount, id: string, body: unknown): Promise<unknown>;
    saveConversation(account: ResourceAccount, id: string, body: unknown): Promise<unknown>;
    deleteSave(account: ResourceAccount, id: string, saveId: string, body: unknown): Promise<unknown>;
    restoreSave(account: ResourceAccount, id: string, saveId: string, body: unknown): Promise<unknown>;
    selectCandidate(account: ResourceAccount, id: string, candidateId: string, body: unknown): Promise<unknown>;
    rollbackConversation(account: ResourceAccount, id: string, body: unknown): Promise<unknown>;
}
export interface ResourceUnit {
    legacyAbsent: boolean;
    readLegacy?: (tokenHash: string) => Promise<unknown>;
    read<T>(run: (scope: ResourceScope) => Promise<T>, readOnlySnapshot: boolean): Promise<T>;
    mutate(account: ResourceAccount, key: unknown, fingerprint: {
        method: string;
        path: string;
        body: unknown;
    }, run: (scope: ResourceScope) => Promise<unknown>): Promise<unknown>;
}

import type { WorkContent } from './works.js';
export interface LegacyMessage {
    id: string;
    role: string;
    text: string;
    requestId?: string;
    stateSnapshot?: Record<string, unknown>;
    candidates?: unknown[];
}
export interface LegacyWork extends WorkContent {
    id: string;
    name: string;
    castIds?: string[];
}
export interface LegacySession {
    id: string;
    kind?: string;
    contentId: string;
    maskId?: string;
    roleSnapshot?: LegacyWork;
    title?: string;
    prompt?: string;
    configurationId?: string;
    messages?: LegacyMessage[];
    pending?: string;
    checkpoint?: unknown;
    summary?: string;
}
export interface LegacyState {
    version: number;
    roles?: LegacyWork[];
    stories?: LegacyWork[];
    masks?: {
        id: string;
        name?: string;
        description?: string;
    }[];
    sessions?: LegacySession[];
    memories?: {
        id: string;
        roleId: string;
        text?: string;
        enabled?: boolean;
        sourceMessageIds?: string[];
    }[];
    preferences?: Record<string, unknown>;
    profile?: unknown;
    albums?: unknown[];
    collections?: {
        contentId: string;
        [key: string]: unknown;
    }[];
    drafts?: unknown;
}
export interface LegacyWorkspace {
    state?: LegacyState;
    revision?: unknown;
}
export interface ImportReport {
    source_revision: unknown;
    source_digest: string;
    counts: {
        works: number;
        personas: number;
        conversations: number;
        messages: number;
        memories: number;
        summaries: number;
    };
    mapping: {
        roles: Record<string, string>;
        stories: Record<string, string>;
        sessions: Record<string, string>;
        masks: Record<string, string>;
        messages: Record<string, Record<string, string>>;
    };
    unresolved: Record<string, unknown>[];
    preferences: Record<string, unknown> | null;
}
export interface ImportRow {
    source_digest: string;
    report: ImportReport;
}
export interface ExportConversation extends Record<string, unknown> {
    id: string;
}
export interface ExportMessage extends Record<string, unknown> {
    conversation_id: string;
}
export interface WorkspaceRepository {
    findImport(values: [accountId: string, source: string]): Promise<{
        rows: ImportRow[];
    }>;
    retainClientRef(table: 'personal_works' | 'personas' | 'conversations', values: [id: string, legacyId: string, accountId: string]): Promise<unknown>;
    snapshot(values: [accountId: string, source: string, digest: string, encodedSnapshot: string]): Promise<unknown>;
    insertWork(values: [id: string, accountId: string, kind: string, name: string, encodedContent: string]): Promise<unknown>;
    insertPersona(values: [id: string, accountId: string, name: string, description: string]): Promise<unknown>;
    findWork(values: [id: string]): Promise<{
        rows: {
            name: string;
            content: WorkContent;
        }[];
    }>;
    insertConversation(values: [id: string, accountId: string, workId: string | null, title: string, kind: string, encodedWork: string, encodedPersona: string, configurationId: string]): Promise<unknown>;
    insertState(values: [conversationId: string, encodedData: string]): Promise<unknown>;
    insertMessage(values: [id: string, conversationId: string, seq: number, role: string, content: string, requestId: string | null, encodedState: string, active: boolean]): Promise<unknown>;
    updateState(values: [conversationId: string, encodedData: string]): Promise<unknown>;
    updateSequence(values: [conversationId: string, nextSeq: number]): Promise<unknown>;
    insertSummary(values: [conversationId: string, text: string, coveredSeq: number]): Promise<unknown>;
    insertMemory(values: [id: string, conversationId: string, text: string, enabled: boolean, encodedSources: string, encodedOrigin: string]): Promise<unknown>;
    preserveAccount(values: [accountId: string, encodedDisplay: string, encodedPreferences: string]): Promise<unknown>;
    recordImport(values: [accountId: string, source: string, digest: string, encodedReport: string]): Promise<unknown>;
    snapshotRead(): Promise<unknown>;
    exportAccount(values: [accountId: string]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    exportWorks(values: [accountId: string]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    exportPersonas(values: [accountId: string]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    exportConversations(values: [accountId: string]): Promise<{
        rows: ExportConversation[];
    }>;
    exportMessages(values: [accountId: string]): Promise<{
        rows: ExportMessage[];
    }>;
    exportMemories(values: [accountId: string]): Promise<{
        rows: ExportMessage[];
    }>;
}
export interface WorkspaceUnit {
    transaction<T>(run: (repository: WorkspaceRepository) => Promise<T>): Promise<T>;
}

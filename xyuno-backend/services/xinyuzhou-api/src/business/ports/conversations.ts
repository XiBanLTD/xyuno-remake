import type { Summary } from './jobs.js';
import type { WorkContent } from './works.js';
export interface ConversationSnapshot extends Record<string, unknown> {
    kind: string;
    name: string;
    content: WorkContent;
    context_policy?: unknown;
}
export interface ConversationPersona extends Record<string, unknown> {
    id?: string;
    client_ref?: string | null;
    name?: string;
    description?: string;
    avatar_asset_id?: string | null;
    revision?: number;
}
export interface Conversation extends Record<string, unknown> {
    id: string;
    account_id: string;
    work_id: string | null;
    title: string;
    kind: string;
    work_snapshot: ConversationSnapshot;
    persona_snapshot: ConversationPersona;
    configuration_id: string;
    model: string;
    next_seq: number;
    revision: number;
    created_at: Date;
    updated_at: Date;
    appearance: Record<string, unknown>;
    appearance_revision: number;
    chat_options?: Record<string, unknown>;
    player_defaults?: Record<string, unknown>;
}
export interface ConversationState extends Record<string, unknown> {
    conversation_id: string;
    data: Record<string, unknown>;
    revision: number;
    invalidated: boolean;
    saved_at: Date | null;
}
export interface ConversationMemory extends Record<string, unknown> {
    id: string;
    conversation_id: string;
    text: string;
    enabled: boolean;
    source_message_ids: string[];
    revision: number;
    origin: Record<string, unknown>;
    client_ref: string | null;
}
export interface ConversationSummary extends Record<string, unknown> {
    conversation_id: string;
    text: string;
    covered_through_seq: number;
    source_revision: number;
    revision: number;
    memory_notice_id: string | null;
    compression_notice_id: string | null;
    memory_notice_reason: string | null;
}
export interface ConversationMessage extends Record<string, unknown> {
    id: string;
    conversation_id: string;
    seq: number;
    role: string;
    content: string;
    request_id: string | null;
    state_snapshot: Record<string, unknown>;
    active: boolean;
    created_at: Date;
}
export interface ConversationCandidate extends Record<string, unknown> {
    id: string;
    conversation_id: string;
    anchor_message_id: string;
    content: string;
    created_at: Date;
    state_snapshot: Record<string, unknown>;
    job_id: string | null;
}
export interface ConversationSaveSnapshot {
    conversation: Conversation;
    messages: string[];
    memories: ConversationMemory[];
    summary: ConversationSummary | null;
    state: ConversationState;
}
export interface ConversationSave extends Record<string, unknown> {
    id: string;
    conversation_id: string;
    name: string;
    created_at: Date;
    snapshot: ConversationSaveSnapshot;
}
export interface ConversationTask extends Record<string, unknown> {
    id: string;
    request_id: string;
    kind: string;
    status: string;
    result: Record<string, unknown> | null;
    error: unknown;
}
export interface ConversationSaveStats extends Record<string, unknown> {
    id: string;
    conversation_id: string;
    name: string;
    created_at: Date;
    total_count: number;
    turns: number;
    branches: number;
    later_turns: number;
}
export interface ConversationAccount {
    id: string;
    [key: string]: unknown;
}
export interface ConversationSourceWork extends Record<string, unknown> {
    id: string;
    source_publication_id: string | null;
}
export interface ConversationSourcePublication {
    id: string;
    revision: number;
    updated_at?: unknown;
    name: string;
    content: WorkContent;
}
export interface ConversationBudget extends Record<string, unknown> {
    applicationCharacters: number;
    measure?: (text: string) => number;
    unit?: string;
    budget: number;
    promptBudget?: number;
    inputBudget?: number;
}
export interface ConversationInference {
    budget(account: ConversationAccount, configuration: string, signal: AbortSignal, model: string): Promise<ConversationBudget>;
}
export interface ConversationAlgorithms {
    assemble(input: {
        conversation: unknown;
    } & Record<string, unknown>): unknown;
    compressionPlan(context: unknown, budget: Record<string, unknown>): unknown;
    chapterSelection(snapshot: ConversationSnapshot, state: unknown): {
        chapter: {
            id?: unknown;
        };
        index: number;
    } | null;
}
export interface ConversationWorks {
    snapshot(account: ConversationAccount, id: unknown): Promise<ConversationSnapshot>;
    publicGet(account: ConversationAccount, id: string, lock: boolean): Promise<ConversationSourcePublication>;
}
export interface ConversationAssets {
    privateAccess(account: ConversationAccount, id: string): Promise<unknown>;
    grant(account: ConversationAccount, id: string, kind: string, resourceId: string): Promise<unknown>;
    references(account: ConversationAccount, kind: string, id: string, content: WorkContent, options: {
        additionalIds: string[];
    }): Promise<unknown>;
}
export interface ConversationScope {
    conversations: ConversationsRepository;
    works: ConversationWorks;
    assets: ConversationAssets;
}
export interface IdRow extends Record<string, unknown> {
    id: string;
}
export type EmptyRow = Record<string, unknown>;
export interface AppearanceRow extends Record<string, unknown> {
    appearance: Record<string, unknown>;
    appearance_revision: number;
}
export interface ScreenCandidate extends Record<string, unknown> {
    id: string;
    anchor_message_id: string;
    content: string;
    created_at: Date;
}
export interface PlayerPreferences extends Record<string, unknown> {
    preferences: {
        player?: Record<string, unknown>;
    };
}
export interface StateData extends Record<string, unknown> {
    data: Record<string, unknown>;
}
export interface CountRow extends Record<string, unknown> {
    total: number;
}
export interface MessageContent extends Record<string, unknown> {
    id: string;
    content: string;
}
export interface AssetIdRow extends Record<string, unknown> {
    asset_id: string;
}
export interface SaveHeader extends Record<string, unknown> {
    id: string;
    conversation_id: string;
    name: string;
    created_at: Date;
}
export interface CandidateSource extends Record<string, unknown> {
    request_id: string;
    source_revision: number | null;
    result: {
        candidate_summary?: Summary;
    } | null;
}
export interface SummaryBoundary extends Record<string, unknown> {
    covered_through_seq: number;
}
export interface StateSnapshot extends Record<string, unknown> {
    state_snapshot: Record<string, unknown>;
}
export interface ConversationsRepository {
    activeJobs(values: [
        id: string,
        queueBehindAutomatic: boolean
    ]): Promise<{
        rows: IdRow[];
    }>;
    deleteSummary(values: [
        id: string
    ]): Promise<{
        rows: EmptyRow[];
    }>;
    touch(values: [
        id: string
    ]): Promise<{
        rows: Conversation[];
    }>;
    deleteAppearanceReferences(values: [
        accountId: string,
        resourceId: string
    ]): Promise<{
        rows: EmptyRow[];
    }>;
    updateAppearance(values: [
        id: string,
        appearance: string
    ]): Promise<{
        rows: AppearanceRow[];
    }>;
    recentTasks(values: [
        id: string
    ]): Promise<{
        rows: ConversationTask[];
    }>;
    summary(values: [
        id: string
    ]): Promise<{
        rows: ConversationSummary[];
    }>;
    screenCandidates(values: [
        id: string,
        anchorId: string
    ]): Promise<{
        rows: ScreenCandidate[];
    }>;
    list(values: [
        accountId: string,
        cursor: string,
        limit: number
    ]): Promise<{
        rows: Conversation[];
    }>;
    personalExists(values: [
        workId: string,
        accountId: string
    ]): Promise<{
        rows: EmptyRow[];
    }>;
    playerPreferences(values: [
        accountId: string
    ]): Promise<{
        rows: PlayerPreferences[];
    }>;
    create(values: [
        id: string,
        accountId: string,
        workId: unknown,
        title: string,
        kind: string,
        work: string,
        persona: string,
        configuration: string,
        model: string,
        nextSeq: number,
        clientRef: string | null,
        playerDefaults: string,
        chatOptions: string
    ]): Promise<{
        rows: Conversation[];
    }>;
    setInitialAppearance(values: [
        id: string,
        appearance: string
    ]): Promise<{
        rows: EmptyRow[];
    }>;
    insertOpening(values: [
        id: string,
        conversationId: string,
        opening: string,
        state: string
    ]): Promise<{
        rows: EmptyRow[];
    }>;
    insertState(values: [
        id: string,
        state: string
    ]): Promise<{
        rows: EmptyRow[];
    }>;
    state(values: [
        id: string
    ]): Promise<{
        rows: ConversationState[];
    }>;
    updateAppliedState(values: [
        id: string,
        state: string
    ]): Promise<{
        rows: EmptyRow[];
    }>;
    stateData(values: [
        id: string
    ]): Promise<{
        rows: StateData[];
    }>;
    enabledMemories(values: [
        id: string
    ]): Promise<{
        rows: ConversationMemory[];
    }>;
    updateSettings(values: [
        id: string,
        title: string,
        configuration: string,
        persona: string,
        work: string,
        model: string,
        chatOptions: string
    ]): Promise<{
        rows: EmptyRow[];
    }>;
    deleteResourceReferences(values: [
        accountId: string,
        conversationId: string
    ]): Promise<{
        rows: EmptyRow[];
    }>;
    remove(values: [
        id: string,
        accountId: string
    ]): Promise<{
        rows: EmptyRow[];
    }>;
    messagePage(values: [
        id: string,
        boundary: number,
        limit: number
    ], backwards: boolean): Promise<{
        rows: ConversationMessage[];
    }>;
    /** Every memory of the conversation; the save snapshot needs all of them. */
    memories(values: [
        id: string
    ]): Promise<{
        rows: ConversationMemory[];
    }>;
    memoryPage(values: [
        conversationId: string,
        after: string | null,
        limit: number
    ]): Promise<{
        rows: ConversationMemory[];
    }>;
    lockMemory(values: [
        id: string,
        conversationId: string
    ]): Promise<{
        rows: ConversationMemory[];
    }>;
    deleteMemory(values: [
        id: string | null
    ]): Promise<{
        rows: EmptyRow[];
    }>;
    activeMessageIds(values: [
        id: string,
        sources: string[]
    ]): Promise<{
        rows: IdRow[];
    }>;
    saveMemory(values: [
        id: string,
        conversationId: string,
        text: string,
        enabled: boolean,
        sources: string,
        clientRef: string | null
    ]): Promise<{
        rows: ConversationMemory[];
    }>;
    saveState(values: [
        id: string,
        data: string
    ]): Promise<{
        rows: ConversationState[];
    }>;
    saveStats(values: [
        id: string
    ]): Promise<{
        rows: ConversationSaveStats[];
    }>;
    saveCount(values: [
        id: string
    ]): Promise<{
        rows: CountRow[];
    }>;
    activeMessageContents(values: [
        id: string
    ]): Promise<{
        rows: MessageContent[];
    }>;
    conversationAssetIds(values: [
        accountId: string,
        id: string
    ]): Promise<{
        rows: AssetIdRow[];
    }>;
    insertSave(values: [
        id: string,
        conversationId: string,
        name: string,
        snapshot: string
    ]): Promise<{
        rows: SaveHeader[];
    }>;
    deleteSave(values: [
        id: string,
        conversationId: string
    ]): Promise<{
        rows: IdRow[];
    }>;
    deleteSaveReferences(values: [
        accountId: string,
        id: string
    ]): Promise<{
        rows: EmptyRow[];
    }>;
    save(values: [
        id: string,
        conversationId: string
    ]): Promise<{
        rows: ConversationSave[];
    }>;
    summaryMessages(values: [
        id: string,
        seq: number,
        messages: string[]
    ]): Promise<{
        rows: EmptyRow[];
    }>;
    saveAssetIds(values: [
        accountId: string,
        id: string
    ]): Promise<{
        rows: AssetIdRow[];
    }>;
    restoreActiveMessages(values: [
        id: string,
        messages: string[]
    ]): Promise<{
        rows: EmptyRow[];
    }>;
    deleteMemories(values: [
        id: string
    ]): Promise<{
        rows: EmptyRow[];
    }>;
    restoreMemory(values: [
        id: string,
        conversationId: string,
        text: string,
        sources: string,
        enabled: boolean,
        revision: number,
        origin: string,
        clientRef: string | null
    ]): Promise<{
        rows: EmptyRow[];
    }>;
    restoreState(values: [
        id: string,
        data: string,
        invalidated: boolean,
        savedAt: Date | string | null
    ]): Promise<{
        rows: EmptyRow[];
    }>;
    restoreSettings(values: [
        id: string,
        work: string,
        persona: string,
        configuration: string
    ]): Promise<{
        rows: EmptyRow[];
    }>;
    insertSummary(values: [
        id: string,
        text: string,
        covered: number,
        revision: number,
        notice: string | null | undefined,
        compression: string | null,
        reason: string | null
    ]): Promise<{
        rows: EmptyRow[];
    }>;
    candidatePage(values: [
        conversationId: string,
        cursor: string | null,
        limit: number
    ]): Promise<{
        rows: ConversationCandidate[];
    }>;
    candidateExists(values: [
        conversationId: string,
        id: string
    ]): Promise<boolean>;
    candidate(values: [
        id: string,
        conversationId: string
    ]): Promise<{
        rows: ConversationCandidate[];
    }>;
    recentMessages(values: [
        id: string
    ]): Promise<{
        rows: ConversationMessage[];
    }>;
    candidateSource(values: [
        id: string,
        accountId: string,
        conversationId: string
    ]): Promise<{
        rows: CandidateSource[];
    }>;
    deactivateMessage(values: [
        id: string
    ]): Promise<{
        rows: EmptyRow[];
    }>;
    insertCandidateMessage(values: [
        id: string,
        conversationId: string,
        seq: number,
        content: string,
        requestId: string | null,
        state: string,
        generationRequestId: string | null
    ]): Promise<{
        rows: EmptyRow[];
    }>;
    advanceSequence(values: [
        id: string
    ]): Promise<{
        rows: EmptyRow[];
    }>;
    disableMemoryForMessage(values: [
        id: string,
        messageId: string
    ]): Promise<{
        rows: EmptyRow[];
    }>;
    setLiveState(values: [
        id: string,
        state: string
    ]): Promise<{
        rows: EmptyRow[];
    }>;
    summaryBoundary(values: [
        id: string
    ]): Promise<{
        rows: SummaryBoundary[];
    }>;
    advanceProfileWatermark(values: [
        id: string,
        covered: number
    ]): Promise<{
        rows: EmptyRow[];
    }>;
    activeMessage(values: [
        id: unknown,
        conversationId: string
    ]): Promise<{
        rows: ConversationMessage[];
    }>;
    rollbackMessages(values: [
        id: string,
        seq: number
    ]): Promise<{
        rows: IdRow[];
    }>;
    disableMemoriesForMessages(values: [
        id: string,
        messageIds: string[]
    ]): Promise<{
        rows: EmptyRow[];
    }>;
    previousState(values: [
        id: string,
        seq: number
    ]): Promise<{
        rows: StateSnapshot[];
    }>;
    deleteOverlappingSummary(values: [
        id: string,
        seq: number
    ]): Promise<{
        rows: EmptyRow[];
    }>;
    findOwned(accountId: string, id: unknown, lock: boolean): Promise<Conversation | undefined>;
    findPersona(accountId: string, id: unknown, lock: boolean): Promise<ConversationPersona | undefined>;
    findWork(accountId: string, id: unknown, lock: boolean): Promise<ConversationSourceWork | undefined>;
}
export interface ConversationMessageQuery {
    limit: string | null;
    after_seq: string | null;
    before_seq: string | null;
    latest: string | null;
    has_after_seq: boolean;
    has_before_seq: boolean;
    has_latest: boolean;
}

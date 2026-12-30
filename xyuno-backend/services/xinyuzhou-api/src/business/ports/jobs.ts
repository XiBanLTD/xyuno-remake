import type { JobsAlgorithms } from './jobs-algorithms.js';
import type { WorkContent } from './works.js';
export type State = Record<string, unknown>;
export type Empty = Record<string, unknown>;
export interface JobAccount extends Record<string, unknown> {
    id: string;
    tenant_id: string;
    credential: string;
    grants: string[];
    profile_settings: {
        injection_enabled: boolean;
        extraction_enabled: boolean;
    };
    display?: {
        name?: string;
    };
}
export interface JobConversation extends Record<string, unknown> {
    id: string;
    account_id: string;
    kind: string;
    configuration_id: string;
    model: string;
    revision: number;
    next_seq: number;
    work_snapshot: {
        kind: string;
        name: string;
        content: WorkContent & {
            contextPolicy?: unknown;
        };
    };
    persona_snapshot?: {
        name?: string;
        avatar_asset_id?: string;
    };
    player_defaults?: {
        name?: string;
    };
    chat_options?: Record<string, unknown>;
}
export interface Message extends Record<string, unknown> {
    id: string;
    conversation_id: string;
    seq: number;
    role: string;
    content: string;
    state_snapshot: State;
    generation_request_id?: string | null;
    request_id: string | null;
}
export interface ModelMessage {
    role: string;
    content: string;
}
export interface ModelRequest extends Record<string, unknown> {
    model: string;
    messages: ModelMessage[];
    audio?: {
        input?: string;
        output?: boolean;
    };
}
export interface ModelResult extends Record<string, unknown> {
    text: string;
    transcript?: string;
    usage?: unknown;
    summary_discarded?: boolean;
    summary_discard_reason?: string;
    skipped?: string;
    creator_fallback?: boolean;
}
export interface JobModelTarget { tenant_id: string; node_id: string; }
export interface JobInput {
    model_target?: JobModelTarget;
    text: string;
    conversation: JobConversation;
    target?: Message;
    anchor?: Message;
    state_snapshot?: State;
    instruction?: string;
    audio_input?: string;
    audio_output?: boolean;
    automatic?: boolean;
    summary_triggered?: boolean;
    creator_mode?: string;
    /** The support assistant (batch 6): the lines the player sent and the template text frozen when the task was queued. */
    history?: string[];
    template?: { text: string; source: unknown };
    /** The Agent template frozen when a turn of a long card was queued (batch 6, C5). */
    panel_template?: { text: string; source: unknown };
    /** An operator's prompt test (batch 6, C11): who started it, the card and dialogue under test, and the template text frozen when it was queued. */
    prompt_test?: { actor_id: string; tenant: string; prompt_id: string; version: number };
    character?: { name: string; content: WorkContent };
    test_history?: { role: 'user' | 'assistant'; content: string }[];
    /** One block of memory to write (batch 6, C4): the range, what it read when it was planned, and the template frozen then. */
    memory?: { kind: 'short' | 'long'; from_seq: number; through_seq: number; source_hash: string; interval: number; source_block_ids?: string[]; template: { text: string; source: unknown } };
}
/** A stored block of conversation memory; `current` says whether its range still reads as it did when the block was made. */
export interface MemoryBlockRow extends Record<string, unknown> {
    id: string;
    kind: 'short' | 'long';
    from_seq: number;
    through_seq: number;
    status: 'ok' | 'skipped';
    text: string;
    skip_reason: string;
    created_at: string;
    current: boolean;
}
export interface MemoryMessageRow extends Record<string, unknown> { id: string; seq: number; role: string; content: string }
export interface JobProblem {
    code: string;
    message: string;
    details?: Record<string, unknown>;
}
export interface JobResult extends Record<string, unknown> {
    candidate_summary?: Summary;
    conversation_id?: string;
    revision?: number;
    message?: {
        id: string;
        role: string;
        text: string;
        request_id: string;
        inner_os?: string;
    };
    user_message?: {
        id: string;
        role: string;
        text: string;
        request_id: string;
    };
    inner_os?: string;
}
export interface Job extends Record<string, unknown> {
    id: string;
    account_id: string;
    conversation_id: string | null;
    request_id: string;
    kind: string;
    status: string;
    source_revision: number | null;
    attempts: number;
    credential: string | null;
    input: JobInput;
    result: JobResult | null;
    error: JobProblem | null;
    lease_owner: string | null;
    action?: string | null;
    phase?: string | null;
    action_id?: string | null;
}
export interface Step extends Record<string, unknown> {
    job_id: string;
    name: string;
    request_id: string;
    request: ModelRequest;
    result: ModelResult | null;
    metadata: Record<string, unknown>;
}
export interface Summary extends Record<string, unknown> {
    text: string;
    covered_through_seq: number;
    source_revision?: number | null;
    memory_notice_id?: string | null;
    memory_notice_reason?: string | null;
    compression_notice_id?: string | null;
}
export interface Budget {
    budget: number;
    applicationCharacters: number;
    promptBudget: number;
    inputBudget: number;
    measure?: (value: string) => number;
    unit?: string;
    contextVersion?: unknown;
}
export interface ContextData {
    conversation: JobConversation;
    historyBefore: number;
    historyHasMore: boolean;
    availableAssetIds: string[];
    input: string;
    applicationCharacters: number;
    measure?: (value: string) => number;
    unit?: string;
    contextBudget: number;
    promptBudget: number;
    inputBudget: number;
    profileInput: string;
    memories: Record<string, unknown>[];
    /** Memory blocks that stand in for the messages they cover (batch 6, C4). */
    blocks?: string[];
    profile: Record<string, unknown>[];
    messages: Message[];
    state: State;
    summary: Summary | null;
    variableOutput?: {
        state: State;
        changed: boolean;
        text: string;
        error?: string;
    };
    innerOs?: string;
}
export interface RunningEntry {
    controller: AbortController;
    promise: Promise<void> | null;
    requestId: string | null;
    account: JobAccount | null;
    accountId: string;
    stage?: string;
}
export interface StepOptions {
    optional?: boolean;
    timeoutMs?: number;
    metadata?: Record<string, unknown>;
    reuseKey?: string | null;
    validateResult?: (result: ModelResult) => void;
    discardRejectedSummary?: boolean;
}
export interface ProfileFact {
    category: string;
    fact: string;
    source_message_id: string;
    quote: string;
}
export interface JobsScope {
    jobs: JobsRepository;
    conversations: {
        idle(account: JobAccount, id: string, options: {
            queueBehindAutomatic: boolean;
        }): Promise<JobConversation>;
        touch(id: string): Promise<{
            revision: number;
        }>;
        history(conversation: JobConversation, summary: Summary | null, before?: number): Promise<{
            messages: Message[];
            hasMore: boolean;
        }>;
    };
    assets: {
        references(account: JobAccount, kind: string, id: string, content: Record<string, unknown>, options: {
            additionalIds: string[];
        }): Promise<unknown>;
    };
    actions: {
        record(data: Record<string, unknown>): Promise<unknown>;
        update(jobId: string, status: string, result: JobResult | null, error: JobProblem | null): Promise<unknown>;
    };
}
export interface JobsUnitOfWork extends JobsScope {
    transaction<T>(run: (scope: JobsScope) => Promise<T>): Promise<T>;
    mutation<T>(account: JobAccount, key: unknown, request: unknown, run: (scope: JobsScope) => Promise<T>): Promise<T>;
}
/** The order of one billed turn (batch 2). Absent, or answering null while billing is not published, means the turn is not billed. */
export interface TurnBilling {
    /** The order of one block of memory, or null when it costs nothing (billing not published, no price for the use, or a free interval). A refusal throws. */
    admitMemory?(account: JobAccount, request: { key: string; model: string; operation: 'short' | 'long' | 'regenerate'; interval: number }): Promise<{ action_id: string; state: string } | null>;
    /** The interval and the charge line of short memory, as the operator published them. */
    memorySettings?(): Promise<{ charge_below: number; default_interval: number }>;
    admit(account: JobAccount, request: { kind: 'turn' | 'candidate'; key: string; model: string; instruction?: string; quote?: unknown }): Promise<{ action_id: string; model: string; state: string; replay: boolean } | null>;
    finish(account: { id: string }, key: string, outcome: 'completed' | 'failed' | 'cancelled'): Promise<unknown>;
    release(account: { id: string }, key: string, why: string): Promise<unknown>;
}
/** The text bound to a purpose for a tenant, or the built-in text (batch 6). */
export interface JobTemplates { resolve(purpose: 'support' | 'agent' | 'memory_short' | 'memory_long' | 'role' | 'lingxin_lite', tenant: string, builtin: string): Promise<{ text: string; source: unknown }> }
export interface JobsOptions {
    turnBilling?: TurnBilling;
    templates?: JobTemplates;
    /** Tidied history (batch 6, C4) is kept and used: only where the schema has its table, so the composition root turns it on. */
    memoryBlocks?: boolean;
    /** The model Platform names for a non-chat use, else `fallback` (batch 6). */
    executionModel?: (purpose: string, fallback: string | null) => Promise<string | null>;
    modelTarget?: JobModelTarget;
    provenance?: import('../content-provenance/record.js').ProducerConfig;
    signals?: { watch(key: string, wake: () => void): () => void; publish(key: string): Promise<void>; close(): Promise<void> };
    executionEnabled?: boolean;
    algorithms: JobsAlgorithms;
    unit: JobsUnitOfWork;
    identity: {
        authenticateCredential(credential: string): Promise<JobAccount>;
    };
    credential: {
        seal(value: string): string;
        open(value: string | null): string;
    };
    inference: {
        review?(account: JobAccount | null, request: ModelRequest, options: {requestId: string; configuration: string; signal: AbortSignal; conversationId?: string; messageId?: string; roleCardVersion?: string}, result: ModelResult): Promise<void>;
        budget(account: JobAccount, configuration: string, signal: AbortSignal, model: string): Promise<Budget>;
        cancel(account: JobAccount | null, requestId: string): Promise<unknown>;
        generate(account: JobAccount | null, request: ModelRequest, options: {
            requestId: string;
            parentRequestId: string;
            conversationId?: string;
            messageId?: string;
            roleCardVersion?: string;
            billingPurpose: string;
            configuration: string;
            signal: AbortSignal;
            onEvent?: (event: unknown) => Promise<void>;
        }): Promise<ModelResult>;
    };
    product?: {
        enforce(account: JobAccount, options: {
            kind: string;
            work?: JobConversation['work_snapshot'];
        }): Promise<unknown>;
    };
    control?: {
        require(account: JobAccount | null, capability: string, configuration: string): Promise<unknown>;
    };
    pollMs?: number;
    idleMs?: number;
    maxRunning?: number;
}
export interface JobsRepository {
    claimCandidate(values: [
        runningAccountIds: unknown
    ]): Promise<{
        rows: Job[];
    }>;
    checkOtherRunning(values: [
        accountId: unknown,
        jobId: unknown,
        pending: unknown
    ]): Promise<{
        rows: {
            "?column?": number;
        }[];
    }>;
    claimLease(values: [
        jobId: unknown,
        owner: string | null
    ]): Promise<{
        rows: Job[];
    }>;
    conversationConfiguration(values: [
        conversationId: unknown,
        accountId: unknown
    ]): Promise<{
        rows: {
            configuration_id: string;
            model: string;
        }[];
    }>;
    cancelAutomaticCloses(values: [
        conversationId: unknown
    ]): Promise<{
        rows: Empty[];
    }>;
    recentMessages(values: [
        conversationId: unknown
    ]): Promise<{
        rows: Message[];
    }>;
    preserveCandidate(values: [
        candidateId: unknown,
        conversationId: unknown,
        anchorMessageId: unknown,
        content: unknown,
        sourceRevision: unknown,
        encodedState: string | null | undefined
    ]): Promise<{
        rows: Empty[];
    }>;
    insertConversationJob(values: [
        jobId: string,
        accountId: string,
        conversationId: string | null,
        requestId: unknown,
        kind: string,
        fingerprint: string,
        encodedInput: string | null | undefined,
        sourceRevision: number | null,
        credential: string | null,
        actionId: string | null
    ]): Promise<{
        rows: Job[];
    }>;
    deleteExpiredEvents(values: [
    ]): Promise<{
        rows: Empty[];
    }>;
    removeAudioInputs(values: [
    ]): Promise<{
        rows: Empty[];
    }>;
    removeStepAudio(values: [
    ]): Promise<{
        rows: Empty[];
    }>;
    insertAssistJob(values: [
        jobId: string,
        accountId: string,
        requestId: unknown,
        kind: string,
        fingerprint: string,
        encodedInput: string | null | undefined,
        credential: string | null,
        actionId: string | null
    ]): Promise<{
        rows: Job[];
    }>;
    cancelJob(values: [
        jobId: unknown
    ]): Promise<{
        rows: Job[];
    }>;
    unfinishedSteps(values: [
        jobId: unknown
    ]): Promise<{
        rows: {
            request_id: string;
        }[];
    }>;
    summary(values: [
        conversationId: unknown
    ]): Promise<{
        rows: Summary[];
    }>;
    conversationAssets(values: [
        accountId: unknown,
        conversationId: unknown
    ]): Promise<{
        rows: {
            asset_id: string;
        }[];
    }>;
    memories(values: [
        conversationId: unknown
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    profiles(values: [
        accountId: unknown
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    conversationState(values: [
        conversationId: unknown
    ]): Promise<{
        rows: {
            data: State;
            invalidated: boolean;
        }[];
    }>;
    anchorState(values: [
        conversationId: unknown,
        messageId: unknown
    ]): Promise<{
        rows: {
            state_snapshot: State;
        }[];
    }>;
    lockLease(values: [
        jobId: unknown
    ]): Promise<{
        rows: {
            status: string;
            lease_owner: string | null;
        }[];
    }>;
    reusableStep(values: [
        reuseKey: unknown,
        accountId: unknown,
        conversationId: unknown,
        sourceRevision: unknown
    ]): Promise<{
        rows: {
            result: ModelResult;
            request_id: string;
        }[];
    }>;
    insertStep(values: [
        jobId: string,
        name: string,
        requestId: string,
        encodedRequest: string | null | undefined,
        encodedMetadata: string | null | undefined,
        reuseKey: string | null,
        encodedResult: string | null | undefined
    ]): Promise<{
        rows: Empty[];
    }>;
    step(values: [
        jobId: unknown,
        name: unknown
    ]): Promise<{
        rows: Step[];
    }>;
    resetAudio(values: [
        jobId: unknown,
        owner: unknown
    ]): Promise<{
        rows: Empty[];
    }>;
    appendEvent(values: [
        jobId: unknown,
        owner: unknown,
        encodedEvent: string | null | undefined
    ]): Promise<{
        rows: {
            seq: string;
        }[];
    }>;
    lockLeaseForRenewal(values: [
        jobId: unknown
    ]): Promise<{
        rows: {
            status: string;
            lease_owner: string | null;
        }[];
    }>;
    archiveCapacityRejection(values: [
        jobId: unknown,
        name: unknown,
        requestId: unknown
    ]): Promise<{
        rows: Empty[];
    }>;
    rotateRejectedRequest(values: [
        jobId: unknown,
        name: unknown,
        requestId: unknown,
        replacementId: string
    ]): Promise<{
        rows: Empty[];
    }>;
    saveStep(values: [
        jobId: unknown,
        name: unknown,
        encodedResult: string | null | undefined,
        owner: unknown
    ]): Promise<{
        rows: {
            job_id: string;
        }[];
    }>;
    profileWatermark(values: [
        conversationId: unknown
    ]): Promise<{
        rows: {
            covered_through_seq: number;
        }[];
    }>;
    profileSource(values: [
        conversationId: unknown,
        afterSequence: unknown
    ]): Promise<{
        rows: {
            id: string;
            seq: number;
            text: string;
        }[];
    }>;
    renewLease(values: [
        jobId: unknown,
        owner: unknown
    ]): Promise<{
        rows: {
            id: string;
        }[];
    }>;
    refreshAutomaticInput(values: [
        jobId: unknown,
        sourceRevision: number | null,
        encodedInput: string | null | undefined,
        owner: unknown
    ]): Promise<{
        rows: Empty[];
    }>;
    completeAssist(values: [
        jobId: unknown,
        owner: unknown,
        encodedResult: string | null | undefined
    ]): Promise<{
        rows: Empty[];
    }>;
    memoryBlocks(values: [
        conversationId: unknown
    ]): Promise<{
        rows: MemoryBlockRow[];
    }>;
    /** Active messages after `afterSeq`, oldest first, role and number only. */
    memoryCandidates(values: [
        conversationId: unknown,
        afterSeq: unknown
    ]): Promise<{
        rows: { seq: number; role: string }[];
    }>;
    memoryRange(values: [
        conversationId: unknown,
        fromSeq: unknown,
        throughSeq: unknown
    ]): Promise<{
        rows: MemoryMessageRow[];
    }>;
    memoryBlockTexts(values: [
        conversationId: unknown,
        ids: unknown
    ]): Promise<{
        rows: MemoryBlockRow[];
    }>;
    pendingMemory(values: [
        conversationId: unknown
    ]): Promise<{
        rows: { id: string }[];
    }>;
    insertMemoryBlock(values: [
        id: string,
        conversationId: string,
        accountId: string,
        kind: string,
        fromSeq: number,
        throughSeq: number,
        sourceHash: string,
        text: string,
        status: string,
        skipReason: string,
        taskId: string,
        actionId: string
    ]): Promise<{
        rows: { id: string }[];
    }>;
    scheduleMemory(values: [
        jobId: string,
        accountId: string,
        conversationId: string,
        requestId: string,
        fingerprint: string,
        encodedInput: string,
        sourceRevision: number,
        credential: string | null
    ]): Promise<{
        rows: Empty[];
    }>;
    lockJob(values: [
        jobId: unknown
    ]): Promise<{
        rows: Job[];
    }>;
    saveSummary(values: [
        conversationId: string,
        text: unknown,
        throughSequence: number,
        sourceRevision: number | null,
        memoryNoticeId: string | null,
        compressionNoticeId: string | null,
        memoryNoticeReason: string | null
    ]): Promise<{
        rows: Empty[];
    }>;
    advanceDiscardedWatermark(values: [
        conversationId: string,
        throughSequence: number
    ]): Promise<{
        rows: Empty[];
    }>;
    saveState(values: [
        conversationId: unknown,
        encodedState: string | null | undefined
    ]): Promise<{
        rows: Empty[];
    }>;
    insertCandidate(values: [
        candidateId: string,
        conversationId: string,
        anchorMessageId: string,
        content: string,
        sourceRevision: number,
        jobId: string | null,
        encodedState: string | null | undefined
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    insertTurnMessages(values: [
        userMessageId: unknown,
        conversationId: unknown,
        userSequence: unknown,
        userText: unknown,
        requestId: unknown,
        encodedUserState: string | null | undefined,
        assistantMessageId: unknown,
        assistantSequence: unknown,
        assistantText: unknown,
        encodedAssistantState: string | null | undefined
    ]): Promise<{
        rows: Empty[];
    }>;
    advanceSequence(values: [
        conversationId: unknown
    ]): Promise<{
        rows: Empty[];
    }>;
    lockProfileSettings(values: [
        accountId: unknown
    ]): Promise<{
        rows: {
            profile_settings: {
                extraction_enabled: boolean;
            };
        }[];
    }>;
    insertProfile(values: [
        factId: unknown,
        accountId: unknown,
        category: unknown,
        fact: unknown,
        encodedSourceIds: string | null | undefined,
        sourceId: unknown
    ]): Promise<{
        rows: Empty[];
    }>;
    saveProfileWatermark(values: [
        conversationId: string,
        throughSequence: number
    ]): Promise<{
        rows: Empty[];
    }>;
    completeJob(values: [
        jobId: unknown,
        encodedResult: string | null | undefined
    ]): Promise<{
        rows: Empty[];
    }>;
    scheduleClose(values: [
        jobId: string,
        accountId: string,
        conversationId: string | null,
        requestId: string,
        fingerprint: string,
        encodedInput: string | null | undefined,
        sourceRevision: number | null | undefined,
        credential: string | null,
        delayMs: unknown
    ]): Promise<{
        rows: Empty[];
    }>;
    awaitConfiguration(values: [
        jobId: unknown,
        owner: unknown,
        encodedError: string | null | undefined
    ]): Promise<{
        rows: Empty[];
    }>;
    awaitCapacity(values: [
        jobId: unknown,
        owner: unknown,
        delayMs: unknown,
        encodedError: string | null | undefined
    ]): Promise<{
        rows: Empty[];
    }>;
    awaitUpstream(values: [
        jobId: unknown,
        owner: unknown,
        encodedError: string | null | undefined
    ]): Promise<{
        rows: Empty[];
    }>;
    failJob(values: [
        jobId: unknown,
        owner: unknown,
        encodedError: string | null | undefined
    ]): Promise<{
        rows: Empty[];
    }>;
    jobOutcome(values: [
        jobId: unknown
    ]): Promise<{
        rows: {
            status: string;
            result: JobResult | null;
            error: JobProblem | null;
        }[];
    }>;
    expireOwnedLeases(values: [
        owner: unknown
    ]): Promise<{
        rows: Empty[];
    }>;
    innerOsTarget(values: [
        conversationId: unknown,
        messageId: unknown
    ]): Promise<{
        rows: Message[];
    }>;
    innerOsPreviousUser(values: [
        conversationId: unknown,
        beforeSequence: unknown
    ]): Promise<{
        rows: {
            "?column?": number;
        }[];
    }>;
    innerOsCached(values: [
        accountId: unknown,
        conversationId: unknown,
        messageId: unknown,
        content: unknown
    ]): Promise<{
        rows: Job[];
    }>;
    restoreInnerOs(values: [
        messageId: unknown,
        text: unknown
    ]): Promise<{
        rows: Empty[];
    }>;
    innerOsCurrent(values: [
        conversationId: unknown,
        messageId: unknown
    ]): Promise<{
        rows: Message[];
    }>;
    innerOsOriginal(values: [
        accountId: unknown,
        conversationId: unknown,
        requestId: unknown
    ]): Promise<{
        rows: {
            request: ModelRequest;
            result: ModelResult | null;
            metadata: Record<string, unknown>;
            job_result: JobResult | null;
        }[];
    }>;
    innerOsHistory(values: [
        conversationId: unknown,
        beforeSequence: unknown
    ]): Promise<{
        rows: {
            role: string;
            content: string;
        }[];
    }>;
    applyInnerOs(values: [
        conversationId: unknown,
        messageId: unknown,
        text: unknown,
        expectedContent: unknown
    ]): Promise<{
        rows: {
            id: string;
        }[];
    }>;
    completeInnerOs(values: [
        jobId: unknown,
        encodedResult: string | null | undefined
    ]): Promise<{
        rows: Empty[];
    }>;
    findOwnedJob(accountId: string, id: unknown, lock: boolean): Promise<Job | undefined>;
    findOwnedConversation(accountId: string, id: unknown, lock: boolean): Promise<JobConversation | undefined>;
}

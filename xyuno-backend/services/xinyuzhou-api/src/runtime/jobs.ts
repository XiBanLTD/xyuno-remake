import {contentProvenanceConfig} from './content-provenance-config.js';
import { DurableSignals } from '../data/repositories/durable-signals.js';
import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
import { PgJobsRepository } from '../data/repositories/jobs.js';
import { JobsController } from '../api/jobs/controller.js';
import { jobResult, jobAsync } from '../api/jobs/errors.js';
import { asHttpFailure } from '../api/failures.js';
import type { JobsOptions, JobsScope, JobsUnitOfWork, JobsRepository, JobAccount, JobConversation } from '../business/ports/jobs.js';
import type { JobsAlgorithms } from '../business/ports/jobs-algorithms.js';
import { mutation } from './transactions.js';
import { idleConversation, touch } from './conversations.js';
import { contextHistory } from './context-history.js';
import { recordAction, updateAction } from '../business/admin/control.js';
import { PgControlRepository } from '../data/repositories/admin-control.js';
import { inferenceState } from '../business/context/story.js';
import { assemble, compressionPlan } from '../business/context/planner.js';
import { requestAccounting, requestFits } from '../business/context/request-budget.js';
import { summaryRequest, summaryText, summaryRepairRequest } from '../business/context/summary.js';
import { automaticSummaryContext, shouldSummarizeAfterTurn } from '../business/context/automatic-summary.js';
import { innerOsRequest, innerOsDecision } from '../business/context/inner-os.js';
import { mapRepository } from './map-repository.js';
type Connection = Database | PoolClient;
interface LegacyOptions {
    modelTarget?: JobsOptions['modelTarget'];
    executionEnabled?: boolean;
    db: Database;
    assets?: {
        references(connection: Connection, ...args: Parameters<JobsScope['assets']['references']>): Promise<unknown>;
    };
    identity?: {
        authenticate(request: {
            headers: {
                authorization: string;
            };
        }): Promise<JobAccount>;
    };
    inference?: JobsOptions['inference'];
    credential?: JobsOptions['credential'];
    product?: JobsOptions['product'];
    control?: JobsOptions['control'];
    turnBilling?: JobsOptions['turnBilling'];
    templates?: JobsOptions['templates'];
    memoryBlocks?: JobsOptions['memoryBlocks'];
    executionModel?: JobsOptions['executionModel'];
    pollMs?: number;
    idleMs?: number;
    maxRunning?: number;
}
const algorithms: JobsAlgorithms = {
    inferenceState: inferenceState, assemble: assemble, compressionPlan: compressionPlan,
    requestAccounting: requestAccounting, requestFits: requestFits,
    summaryRequest: summaryRequest, summaryText: summaryText, summaryRepairRequest: summaryRepairRequest,
    automaticSummaryContext: data => automaticSummaryContext(data), shouldSummarizeAfterTurn: shouldSummarizeAfterTurn,
    innerOsRequest: innerOsRequest, innerOsDecision: innerOsDecision,
};
const jobsKeys: Record<keyof JobsRepository, true> = {
    claimCandidate: true,
    checkOtherRunning: true,
    claimLease: true,
    conversationConfiguration: true,
    cancelAutomaticCloses: true,
    recentMessages: true,
    preserveCandidate: true,
    insertConversationJob: true,
    deleteExpiredEvents: true,
    removeAudioInputs: true,
    removeStepAudio: true,
    insertAssistJob: true,
    cancelJob: true,
    unfinishedSteps: true,
    summary: true,
    conversationAssets: true,
    memories: true,
    profiles: true,
    conversationState: true,
    anchorState: true,
    lockLease: true,
    reusableStep: true,
    insertStep: true,
    step: true,
    resetAudio: true,
    appendEvent: true,
    lockLeaseForRenewal: true,
    archiveCapacityRejection: true,
    rotateRejectedRequest: true,
    saveStep: true,
    profileWatermark: true,
    profileSource: true,
    renewLease: true,
    refreshAutomaticInput: true,
    completeAssist: true,
    memoryBlocks: true,
    memoryCandidates: true,
    memoryRange: true,
    memoryBlockTexts: true,
    pendingMemory: true,
    insertMemoryBlock: true,
    scheduleMemory: true,
    lockJob: true,
    saveSummary: true,
    advanceDiscardedWatermark: true,
    saveState: true,
    insertCandidate: true,
    insertTurnMessages: true,
    advanceSequence: true,
    lockProfileSettings: true,
    insertProfile: true,
    saveProfileWatermark: true,
    completeJob: true,
    scheduleClose: true,
    awaitConfiguration: true,
    awaitCapacity: true,
    awaitUpstream: true,
    failJob: true,
    jobOutcome: true,
    expireOwnedLeases: true,
    innerOsTarget: true,
    innerOsPreviousUser: true,
    innerOsCached: true,
    restoreInnerOs: true,
    innerOsCurrent: true,
    innerOsOriginal: true,
    innerOsHistory: true,
    applyInnerOs: true,
    completeInnerOs: true,
    findOwnedJob: true,
    findOwnedConversation: true,
};
function repository(connection: Connection): JobsRepository {
    return mapRepository<JobsRepository>(new PgJobsRepository(connection), jobsKeys, jobAsync);
}
function bind(options: LegacyOptions, connection: Connection): JobsScope {
    return { jobs: repository(connection), conversations: {
            idle: (account, id, settings) => jobAsync(() => idleConversation(connection, account, id, settings)) as Promise<JobConversation>,
            touch: id => jobAsync(() => touch(connection, id)),
            history: (conversation, summary, before) => jobAsync(() => contextHistory(connection, conversation, summary, before)),
        }, assets: { references: (...args) => jobAsync(() => options.assets!.references(connection, ...args)) },
        actions: { record: data => jobAsync(() => recordAction(new PgControlRepository(connection), data)), update: (...args) => jobAsync(() => updateAction(new PgControlRepository(connection), ...args)) } };
}
async function withLegacySignal<T>(signal: AbortSignal, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    // Legacy inference adapters classify BusinessError with instanceof. Preserve
    // their original abort reason while the business service uses transport-free errors.
    const controller = new AbortController();
    const abort = () => controller.abort(asHttpFailure(signal.reason));
    if (signal.aborted)
        abort();
    else
        signal.addEventListener('abort', abort, { once: true });
    try {
        return await run(controller.signal);
    }
    finally {
        signal.removeEventListener('abort', abort);
    }
}
function compose(options: LegacyOptions, signals: DurableSignals): JobsOptions {
    const scope = bind(options, options.db);
    const unit: JobsUnitOfWork = { ...scope,
        transaction: run => jobAsync(() => options.db.transaction(connection => run(bind(options, connection)))),
        mutation: async <T>(account: JobAccount, key: unknown, request: unknown, run: (scope: JobsScope) => Promise<T>): Promise<T> => {
            // Stored replay is the result of this exact request fingerprint and use case.
            return await jobAsync(() => mutation(options.db, account, key, request, (connection: PoolClient) => run(bind(options, connection)))) as T;
        },
    };
    return { turnBilling: options.turnBilling, templates: options.templates, memoryBlocks: options.memoryBlocks, executionModel: options.executionModel, modelTarget: options.modelTarget, provenance:contentProvenanceConfig(), unit, algorithms, signals, executionEnabled: options.executionEnabled, pollMs: options.pollMs, idleMs: options.idleMs, maxRunning: options.maxRunning,
        credential: { seal: value => options.credential!.seal(value), open: value => options.credential!.open(value) },
        identity: { authenticateCredential: credential => jobAsync(() => options.identity!.authenticate({ headers: { authorization: `Bearer ${credential}` } })) },
        inference: {
            review: options.inference?.review ? (...args) => jobAsync(() => options.inference!.review!(...args)) : undefined,
            budget: (account, configuration, signal, model) => jobAsync(() => withLegacySignal(signal, mapped => options.inference!.budget(account, configuration, mapped, model))), cancel: (...args) => jobAsync(() => options.inference!.cancel(...args)),
            generate: (account, request, settings) => jobAsync(() => withLegacySignal(settings.signal, mapped => options.inference!.generate(account, request, { ...settings, signal: mapped,
                onEvent: settings.onEvent ? async (event) => {
                    try {
                        await settings.onEvent!(event);
                    }
                    catch (error) {
                        throw asHttpFailure(error);
                    }
                } : undefined,
            }))),
        },
        product: options.product ? { enforce: (...args) => jobAsync(() => options.product!.enforce(...args)) } : undefined,
        control: options.control ? { require: (...args) => jobAsync(() => options.control!.require(...args)) } : undefined,
    };
}
export class JobsFacade extends JobsController {
    readonly db: Database;
    constructor(options: LegacyOptions) {
        super(compose(options, new DurableSignals(options.db, 'jobs')));
        this.db = options.db;
    }
    override async close() {
        try { await super.close(); }
        finally { await this.signals?.close(); }
    }
}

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
function repository(connection: Connection): JobsRepository {
    const source = new PgJobsRepository(connection);
    return {
        claimCandidate: (...args) => jobAsync(() => source.claimCandidate(...args)),
        checkOtherRunning: (...args) => jobAsync(() => source.checkOtherRunning(...args)),
        claimLease: (...args) => jobAsync(() => source.claimLease(...args)),
        conversationConfiguration: (...args) => jobAsync(() => source.conversationConfiguration(...args)),
        cancelAutomaticCloses: (...args) => jobAsync(() => source.cancelAutomaticCloses(...args)),
        recentMessages: (...args) => jobAsync(() => source.recentMessages(...args)),
        preserveCandidate: (...args) => jobAsync(() => source.preserveCandidate(...args)),
        insertConversationJob: (...args) => jobAsync(() => source.insertConversationJob(...args)),
        deleteExpiredEvents: (...args) => jobAsync(() => source.deleteExpiredEvents(...args)),
        removeAudioInputs: (...args) => jobAsync(() => source.removeAudioInputs(...args)),
        removeStepAudio: (...args) => jobAsync(() => source.removeStepAudio(...args)),
        insertAssistJob: (...args) => jobAsync(() => source.insertAssistJob(...args)),
        cancelJob: (...args) => jobAsync(() => source.cancelJob(...args)),
        unfinishedSteps: (...args) => jobAsync(() => source.unfinishedSteps(...args)),
        summary: (...args) => jobAsync(() => source.summary(...args)),
        conversationAssets: (...args) => jobAsync(() => source.conversationAssets(...args)),
        memories: (...args) => jobAsync(() => source.memories(...args)),
        profiles: (...args) => jobAsync(() => source.profiles(...args)),
        conversationState: (...args) => jobAsync(() => source.conversationState(...args)),
        anchorState: (...args) => jobAsync(() => source.anchorState(...args)),
        lockLease: (...args) => jobAsync(() => source.lockLease(...args)),
        reusableStep: (...args) => jobAsync(() => source.reusableStep(...args)),
        insertStep: (...args) => jobAsync(() => source.insertStep(...args)),
        step: (...args) => jobAsync(() => source.step(...args)),
        resetAudio: (...args) => jobAsync(() => source.resetAudio(...args)),
        appendEvent: (...args) => jobAsync(() => source.appendEvent(...args)),
        lockLeaseForRenewal: (...args) => jobAsync(() => source.lockLeaseForRenewal(...args)),
        archiveCapacityRejection: (...args) => jobAsync(() => source.archiveCapacityRejection(...args)),
        rotateRejectedRequest: (...args) => jobAsync(() => source.rotateRejectedRequest(...args)),
        saveStep: (...args) => jobAsync(() => source.saveStep(...args)),
        profileWatermark: (...args) => jobAsync(() => source.profileWatermark(...args)),
        profileSource: (...args) => jobAsync(() => source.profileSource(...args)),
        renewLease: (...args) => jobAsync(() => source.renewLease(...args)),
        refreshAutomaticInput: (...args) => jobAsync(() => source.refreshAutomaticInput(...args)),
        completeAssist: (...args) => jobAsync(() => source.completeAssist(...args)),
        lockJob: (...args) => jobAsync(() => source.lockJob(...args)),
        saveSummary: (...args) => jobAsync(() => source.saveSummary(...args)),
        advanceDiscardedWatermark: (...args) => jobAsync(() => source.advanceDiscardedWatermark(...args)),
        saveState: (...args) => jobAsync(() => source.saveState(...args)),
        insertCandidate: (...args) => jobAsync(() => source.insertCandidate(...args)),
        insertTurnMessages: (...args) => jobAsync(() => source.insertTurnMessages(...args)),
        advanceSequence: (...args) => jobAsync(() => source.advanceSequence(...args)),
        lockProfileSettings: (...args) => jobAsync(() => source.lockProfileSettings(...args)),
        insertProfile: (...args) => jobAsync(() => source.insertProfile(...args)),
        saveProfileWatermark: (...args) => jobAsync(() => source.saveProfileWatermark(...args)),
        completeJob: (...args) => jobAsync(() => source.completeJob(...args)),
        scheduleClose: (...args) => jobAsync(() => source.scheduleClose(...args)),
        awaitConfiguration: (...args) => jobAsync(() => source.awaitConfiguration(...args)),
        awaitCapacity: (...args) => jobAsync(() => source.awaitCapacity(...args)),
        awaitUpstream: (...args) => jobAsync(() => source.awaitUpstream(...args)),
        failJob: (...args) => jobAsync(() => source.failJob(...args)),
        jobOutcome: (...args) => jobAsync(() => source.jobOutcome(...args)),
        expireOwnedLeases: (...args) => jobAsync(() => source.expireOwnedLeases(...args)),
        innerOsTarget: (...args) => jobAsync(() => source.innerOsTarget(...args)),
        innerOsPreviousUser: (...args) => jobAsync(() => source.innerOsPreviousUser(...args)),
        innerOsCached: (...args) => jobAsync(() => source.innerOsCached(...args)),
        restoreInnerOs: (...args) => jobAsync(() => source.restoreInnerOs(...args)),
        innerOsCurrent: (...args) => jobAsync(() => source.innerOsCurrent(...args)),
        innerOsOriginal: (...args) => jobAsync(() => source.innerOsOriginal(...args)),
        innerOsHistory: (...args) => jobAsync(() => source.innerOsHistory(...args)),
        applyInnerOs: (...args) => jobAsync(() => source.applyInnerOs(...args)),
        completeInnerOs: (...args) => jobAsync(() => source.completeInnerOs(...args)),
        findOwnedJob: (...args) => jobAsync(() => source.findOwnedJob(...args)),
        findOwnedConversation: (...args) => jobAsync(() => source.findOwnedConversation(...args)),
    };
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
    return { modelTarget: options.modelTarget, provenance:contentProvenanceConfig(), unit, algorithms, signals, executionEnabled: options.executionEnabled, pollMs: options.pollMs, idleMs: options.idleMs, maxRunning: options.maxRunning,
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

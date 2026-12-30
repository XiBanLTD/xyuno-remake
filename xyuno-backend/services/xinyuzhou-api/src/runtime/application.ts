import {ModerationUnavailableDelivery} from "./moderation-unavailable.js";
import { LegacyModerationTokenService } from '../business/moderation/legacy-token.js';
import { AliyunLegacyModerationIssuer } from '../infrastructure/moderation/legacy-token.js';
import { legacyModerationReport, parseLegacyModerationTemplates, LEGACY_MODERATION_TEMPLATE_KEY } from '../business/moderation/legacy-report.js';
import { PgLegacyModerationTemplates } from '../data/repositories/legacy-moderation.js';
import { modelSignalReaderForDatabase } from './model-signals.js';
import { pricedInference } from './inference-pricing.js';
import { moderatedInference, type ModerationConnectConfig } from './inference-moderation.js';
import { runtimeModelAdmission, admittedInference } from './model-admission.js';
import { PromptTemplates } from '../business/prompts/bindings.js';
import { PgPromptBindingRepository } from '../data/repositories/prompt-bindings.js';
import { PgLabelPromptRepository } from '../data/repositories/guardrail-label-prompts.js';
import { executionModel } from '../business/inference/model-admission.js';
import { promptTestHost } from './prompt-test.js';
import { createMediaJobs } from './media-jobs.js';
import type { VisualProvider } from '../business/ports/media-jobs.js';
import { jobHttpAsync } from '../api/jobs/errors.js';
import type {ModelTarget} from '../business/model-sync.js';
import {createContentProvenance,createCompletionRetention} from './content-provenance.js';
import { taxonomyReader, taxonomySnapshotReader } from '../infrastructure/taxonomy/http.js';
import { upstreamJson } from '../infrastructure/http/gateway-capabilities.js';
import { moderationReportErrors } from '../api/moderation/report-errors.js';
import { archivedUserWritePath } from '../api/cases/archive-paths.js';
import { AnnouncementsService } from '../business/announcements/service.js';
import { PgAnnouncementRepository } from '../data/announcements/repository.js';
import { createAnnouncementDispatcher } from '../api/announcements.js';
import {legacyAsync as generationHttpResult} from '../api/failures.js';
import {GenerationReviews} from '../business/product/generation-reviews.js';
import {PgGenerationStore} from '../data/repositories/generation-reviews.js';
import {caseCommandOperation} from '../shared/case-archive.js';
import {ClientCaseDelivery,archiveRequestId} from './case-delivery.js';
import type {CasePeer} from '../infrastructure/case-delivery/http.js';
import {generationArchiveReader} from '../infrastructure/case-delivery/generation-results.js';
import { assertMigrations, withMigrationLock } from '../data/migrations/runner.js';
import type { PoolConfig, PoolClient } from 'pg';
import type { IncomingMessage } from 'node:http';
import type { ApplicationAccount } from '../business/ports/application.js';
import type { JobAccount, Budget, ModelResult } from '../business/ports/jobs.js';
import type { BrowserAccount } from '../business/ports/browser-sessions.js';
type RuntimeAccount = ApplicationAccount & JobAccount & BrowserAccount;
export interface RuntimeInference {
    /** Runs the guardrail's input check over one text a player wrote for a model that does not chat (batch 6, C7); throws when it is not allowed or cannot be confirmed. */
    moderate?(account: {id: string; credential?: string} | null, request: {model: string}, text: string, options: {requestId: string; configuration: string; signal: AbortSignal; conversationId?: string}): Promise<void>;
    review?(account: {id: string; credential?: string} | null, request: unknown, options: {requestId: string; configuration: string; signal: AbortSignal; conversationId?: string; messageId?: string; roleCardVersion?: string}, result: ModelResult): Promise<void>;
    budget(account: {
        id: string;
        credential?: string;
    }, configuration: string, signal: AbortSignal, model: string): Promise<Budget & Record<string, unknown>>;
    generate(account: {
        id: string;
        credential?: string;
    } | null, request: unknown, options: {
        requestId: string;
        configuration: string;
        signal: AbortSignal;
        parentRequestId?: string;
        conversationId?: string;
        messageId?: string;
        roleCardVersion?: string;
        billingPurpose?: string;
        admissionVersion?: number;
        onEvent?: (event: unknown) => Promise<void>;
    }): Promise<ModelResult>;
    cancel(account: {
        id: string;
        credential?: string;
    } | null, requestId: string): Promise<unknown>;
}
import { createAdminAuthorization } from './admin-authorization.js';
import { createAdminDispatcher, createApiRouter, type AdminRequest } from '../api/router.js';
import { createApplicationController } from './application-services.js';
import { createResourceController } from './resources.js';
import { Database } from '../data/database.js';
import { createIdentity } from './identity.js';
import { createEmail } from './email.js';
import { createBrowserSessions } from './browser-sessions.js';
import { WorksFacade as WorksService } from './works.js';
import { ConversationsFacade as ConversationsService } from './conversations.js';
import { serviceCredential } from '../infrastructure/inference/credentials.js';
import { LingxinInference } from './inference-gateway.js';
import { ModelRegistry } from './inference-models.js';
import { HttpProviderInference, InferenceService } from './inference-provider.js';
import { JobsFacade as JobsService } from './jobs.js';
import { exportWorkspace } from './workspace.js';
import { AssetsService } from './assets.js';
import { businessSockets } from './conversations-live.js';
import { BillingService } from './billing.js';
import { createCreatorRevenue } from './creator-revenue.js';
import { ProductService } from './product.js';
import { SupportOperatorAuthorization } from '../business/auth/support-operator.js';
import { PgSupportOperatorStore } from '../data/repositories/support-operator.js';
import { supportSockets } from '../api/product/support-socket.js';
import { supportEventReaders } from '../api/product/support-events.js';
import { productSockets } from '../api/product/socket.js';
import { conversationProduct } from './conversations-product.js';
import { VoicesService } from './voices.js';
import { ControlService } from './admin-control.js';
import { startDashboardRefresh } from './dashboard-refresh.js';
import { recordUsage } from './product-dashboard.js';
import type { RuntimeRole } from './role.js';
import { WorkerLease } from './worker-lease.js';
import { ClientReportingRuntime } from './client-reporting.js';
import { createPayments, paymentSetup } from './payments.js';
import { createApple, unavailableNotify } from './apple.js';
import { BusinessError } from '../business/rules.js';
import { registrationEffects } from './registration-effects.js';
import type { PayAccount } from '../business/ports/payments.js';
export interface BusinessApiOptions {
    /** The image provider for images made in a conversation (batch 6, C7); none by default. */
    visual?: VisualProvider;
    modelTarget?: ModelTarget;
    caseArchivePeer?:CasePeer;
    caseDelivery?:{batch:number;concurrency:number};
    inferenceModerationPeer?:CasePeer;
    inferenceModerationConnect?: ModerationConnectConfig;
    workerMode?: 'full' | 'ingest-only';
    clientIngestEnabled?: boolean;
    clientReportingNodeId?: string;
    role?: RuntimeRole;
    postgres: string | PoolConfig;
    schema?: string;
    upstream: string;
    credentialFile: string;
    inference?: RuntimeInference;
    readLegacy?: Parameters<typeof createResourceController>[0]['readLegacy'];
    legacyAbsent?: boolean;
    assetStorage: ConstructorParameters<typeof AssetsService>[1];
    management?: string;
    adminAuthOrigin?: string;
    registrationAppId?: string;
    emailAuth?: Parameters<typeof createEmail>[2] | null;
    browserSession?: Parameters<typeof createBrowserSessions>[3];
}
// Connection budget aligned with the 1212 reference (fddef8b7): eight connections for the main pool, four for the email pool.
const mainPoolMax = 8, emailPoolMax = 4;
const withPoolMax = (postgres: string | PoolConfig, max: number): PoolConfig =>
    typeof postgres === 'string' ? { connectionString: postgres, max } : { ...postgres, max };
// Resources acquired while the runtime is being assembled. If assembly throws, the caller never receives close(),
// so the steps run newest first and the original error is rethrown.
type Rollback = Array<() => unknown>;
export function createBusinessApi(options: BusinessApiOptions) {
    const rollback: Rollback = [];
    try {
        return buildBusinessApi(options, rollback);
    } catch (error) {
        void (async () => {
            for (const step of rollback.reverse()) {
                try { await step(); } catch (failure) {
                    console.error('Business runtime startup cleanup failed', failure instanceof Error ? failure.name : 'unknown error');
                }
            }
        })();
        throw error;
    }
}
function buildBusinessApi({
    postgres,
    schema = 'webapp2',
    upstream,
    credentialFile,
    inference,
    readLegacy,
    legacyAbsent = false,
    assetStorage,
    management,
    adminAuthOrigin = management,
    registrationAppId,
    emailAuth,
    browserSession,
    caseArchivePeer,
    caseDelivery,
    inferenceModerationPeer = caseArchivePeer,
    inferenceModerationConnect,
    workerMode = 'full',
    clientIngestEnabled = true,
    clientReportingNodeId,
    role = 'legacy',
    modelTarget,
    visual,
}: BusinessApiOptions, rollback: Rollback) {
    if (role === 'worker' && workerMode === 'ingest-only' && clientIngestEnabled && !caseArchivePeer) throw new Error('ingest-only worker requires a Business peer');
    const maxRunning = Number(process.env.XINYUZHOU_JOB_CONCURRENCY || 16);
    if (!Number.isSafeInteger(maxRunning) || maxRunning < 1 || maxRunning > 100)
        throw new Error('Job execution concurrency must be between 1 and 100');
    // Validate local credentials before constructing any pool or periodic owner.
    const credential = serviceCredential(credentialFile);
    const db = new Database(withPoolMax(postgres, mainPoolMax), schema);
    rollback.push(() => db.close());
    const identitySource = createIdentity(db, upstream);
    const provenance=createContentProvenance(db),completionRetention=createCompletionRetention(db,postgres);
    // Authentication enriches the same durable account row for HTTP, jobs and WS.
    // Existing header-only internal requests deliberately keep their shape.
    const identity = {
        get browserSessions() { return identitySource.browserSessions; },
        set browserSessions(value: typeof identitySource.browserSessions) { identitySource.browserSessions = value; },
        authenticate: (request: Pick<IncomingMessage, 'headers'>) => identitySource.authenticate(request as IncomingMessage) as Promise<RuntimeAccount>,
    };
    const assets = new AssetsService(db, assetStorage, upstream);
    const generation=new GenerationReviews(new PgGenerationStore(db),assetStorage?key=>assetStorage.sign(key):undefined,
        caseArchivePeer?generationArchiveReader(caseArchivePeer):undefined);
    const references = assets.references.bind(assets);
    const assetPorts = { references, privateAccess: assets.privateAccess.bind(assets), grant: assets.grant.bind(assets), remove: assets.remove.bind(assets) };
    const works = new WorksService(db, assets, caseArchivePeer ? taxonomySnapshotReader(caseArchivePeer) : undefined);
    const billing = new BillingService(db, { schema: schema === 'webapp2' ? 'billing' : `${schema.slice(0, 54)}_billing` });
    // Real payments exist only for the merchants the environment names. Opening them closes the sandbox, as in V4.
    const paymentConfig = paymentSetup(process.env);
    const product = new ProductService(db, { modelTarget: role === 'client' ? modelTarget : undefined, taxonomySnapshot: caseArchivePeer ? taxonomySnapshotReader(caseArchivePeer) : undefined, billing, works, background: role === 'legacy',
        sandboxPayments: paymentConfig.newOrders.size === 0 });
    rollback.push(() => product.stopBackground());
    const creators = createCreatorRevenue(db, billing.schema);
    const payments = createPayments(db, billing, paymentConfig, (account, connection) => product.enforce(account as unknown as Parameters<typeof product.enforce>[0], { kind: 'commerce', client: connection as PoolClient }));
    product.payments = payments;
    // Apple in-app purchase exists only when the environment configures it; without it no order can be made and the notification path answers 503.
    const apple = createApple(db, billing, process.env, (account, connection) => product.enforce(account as unknown as Parameters<typeof product.enforce>[0], { kind: 'commerce', client: connection as PoolClient }));
    product.apple = apple ?? null;
    const control = new ControlService(db, { onlineMigration: role === 'legacy' });
    works.product = {
        // These facade result types describe selected columns; SELECT * preserves
        // the full publication row consumed by Works. No data conversion occurs.
        submitPublication: (connection, account, input) => product.submitPublication(connection as PoolClient, account, input) as unknown as ReturnType<NonNullable<typeof works.product>['submitPublication']>,
        publication: (connection, account, id, options) => product.publication(connection, account, id, options as Parameters<typeof product.publication>[3]) as unknown as ReturnType<NonNullable<typeof works.product>['publication']>,
        enforce: (account, options) => product.enforce(account, options as Parameters<typeof product.enforce>[1]),
    };
    Object.assign(assets, { product });
    const voices = new VoicesService(db, { ...{ upstream, management } });
    const sessions = createBrowserSessions(db, credential, identity, browserSession || emailAuth);
    identity.browserSessions = sessions;
    // Slow mail/control-plane requests must not exhaust the business query pool.
    // This bounded pool uses the same durable schema and shared rate counters.
    const legacyModerationToken = new LegacyModerationTokenService(new AliyunLegacyModerationIssuer());
    const legacyModerationTemplates = new PgLegacyModerationTemplates(db);
    const emailDb = new Database(withPoolMax(postgres, emailPoolMax), schema);
    rollback.push(() => emailDb.close());
    const email = createEmail(emailDb, credential, emailAuth ?? {
        appId: registrationAppId || '', legalVersion: '', loginOnly: true, publicOrigin: browserSession?.publicOrigin ?? '',
        management, managementTokenFile:process.env.WEBAPP2_MANAGEMENT_TOKEN_FILE,
    }, registrationEffects(billing, product));
    const admission = modelTarget ? runtimeModelAdmission(db, modelTarget, credential) : undefined;
    const registry = new ModelRegistry(db, credential, adminAuthOrigin, admission);
    const gateway = new LingxinInference({ upstream, credential, admission });
    const rawExecutor: RuntimeInference = inference ||
        new InferenceService(gateway, new HttpProviderInference({ db, registry, gateway, credential }));
    const moderationDelivery = admission && inferenceModerationPeer
        ? new ModerationUnavailableDelivery(db, inferenceModerationPeer)
        : undefined;
    const moderatedExecutor = admission ? moderatedInference(pricedInference(rawExecutor, db, modelTarget!, admission, registry), admission, inferenceModerationPeer, role === 'worker' ? 'worker' : 'direct',
        moderationDelivery?.outbox.record.bind(moderationDelivery.outbox), inferenceModerationConnect, () => new PgLabelPromptRepository(db).current()) : rawExecutor;
    const executor = admission ? admittedInference(moderatedExecutor, admission, registry, async (account, configuration, signal) => (await gateway.json('/internal/v1/execution-policy', account, {configuration, signal})).configuration_id) : rawExecutor;
    const conversations = new ConversationsService(db, { scope: works.scope.bind(works), publicGet: works.publicGet.bind(works), assets: assetPorts }, executor);
    const jobs = new JobsService({
        modelTarget,
        executionEnabled: role === 'legacy',
        db,
        assets: assetPorts,
        identity,
        credential,
        inference: executor,
        product,
        control: { require: (account, capability, configuration) => control.require(account as JobAccount, capability, configuration) },
        turnBilling: billing.wallets.turns,
        templates: new PromptTemplates(new PgPromptBindingRepository(db)),
        memoryBlocks: true,
        executionModel: admission ? (purpose, fallback) => executionModel(admission, purpose, fallback) : undefined,
        maxRunning,
    });
    // Images made in a conversation run on their own small worker: one slow image must not hold a player's chat turn (jobs run one task per account).
    const media = createMediaJobs({ db, admission, executor, assets, generation, identity, credential, product: product as never, visual });
    // Operator prompt tests run as tasks of a configured test account; the admin API queues them, a worker runs them.
    product.promptTest = promptTestHost({ identity, credential, modelTarget, executionModel: admission ? (purpose, fallback) => executionModel(admission, purpose, fallback) : undefined });
    const archive = role === 'client' ? new ClientCaseDelivery(db,caseArchivePeer,caseDelivery) : undefined;
    const reporting = role === 'worker' && clientIngestEnabled && caseArchivePeer ? new ClientReportingRuntime(db, caseArchivePeer, clientReportingNodeId) : undefined;

    let readiness = 'starting';
    let stopDashboardRefresh: (() => Promise<void>) | undefined;
    let assetTimer: NodeJS.Timeout | undefined, likeTimer: NodeJS.Timeout | undefined;
    let assetSweep: Promise<unknown> = Promise.resolve(), likeSweep: Promise<unknown> | undefined;
    let closing: Promise<void> | undefined;
    const workerLease = role === 'worker' ? new WorkerLease(postgres, schema, () => {
        readiness = 'failed';
        reporting?.stop();
        jobs.executionEnabled = false;
        jobs.stopped = true;
        clearInterval(assetTimer);
        clearInterval(likeTimer);
        void payments.recovery.stop();
        void apple?.service.stop();
        void product.stopBackground();
        void close().catch(() => { });
    }) : undefined;
    const migrate = async (checkOwnership: () => Promise<void>) => {
        await checkOwnership();
        await db.migrate();
        if (email) {
            await checkOwnership();
            await email.migrate();
        }
        await checkOwnership();
        await billing.migrate();
        await checkOwnership();
        await product.migrate();
        await checkOwnership();
        await sessions.migrate();
        await checkOwnership();
        await control.migrate();
    };
    const ready = (async () => {
        if (role === 'legacy' || role === 'migration') await withMigrationLock(db, migrate);
        else {
            await assertMigrations(db, { email: !!email, billing: billing.schema });
        }
        if (readiness === 'closing') return;
        await completionRetention.recover();
        if (workerLease) {
            await workerLease.acquire();
            if (readiness === 'closing' || !workerLease.held) return;
            if (workerMode === 'full') {
            jobs.executionEnabled = true;
            product.startBackground();
            likeTimer = setInterval(() => {
                if (likeSweep) return;
                likeSweep = product.flushLikeNotifications().catch(() => { }).finally(() => { likeSweep = undefined; });
            }, 1500);
            likeTimer.unref();
            }
        }
        if (role === 'legacy' || role === 'worker' && workerMode === 'full') {
        stopDashboardRefresh = startDashboardRefresh(db);
        jobs.start();
        media.start();
        // Recovery of unsettled payments belongs to the one worker that holds the lease (or to the single legacy process).
        payments.recovery.start();
        assetTimer = setInterval(() => {
            if (!assets.collecting)
                assetSweep = Promise.allSettled([
                    assetSweep,
                    assets.collect(),
                    jobs.collectMedia(),
                    billing.reconcile(),
                    billing.wallets.sweep(),
                    creators.settleNext(),
                    completionRetention.recover(),
                    registry.procurement?.syncDue(),
                    email?.collect(),
                    sessions.collect(),
                    announcements.publishDue(),
                ]);
        }, 60000);
        assetTimer.unref();
        }
        await archive?.start();
        reporting?.start();
        moderationDelivery?.start();
        if (readiness === 'starting')
            readiness = 'ready';
    })();
    ready.catch(() => {
        if (readiness !== 'closing')
            readiness = 'failed';
        void close().catch(() => { });
    });
    // From here the migration and start-up work is already running, so rollback means the whole shutdown path. The sockets are
    // built in the next lines and are closed only once they exist: `closing` is set first, so the handler above returns it
    // instead of reaching sockets that are still in their temporal dead zone.
    rollback.splice(0, rollback.length, () => { stopWork(); return closing = releaseAll(async () => { }); });
    const sockets = businessSockets({ db, identity: { authenticate: identity.authenticate, browserSessions: sessions }, jobs, ready, product, managed: Boolean(admission) });
    const socialSockets = productSockets({ identity: { authenticate: identity.authenticate, browserSessions: sessions }, product, ready, background: role === 'legacy' });
    rollback.splice(0, rollback.length, () => { stopWork(); sockets.close(); socialSockets.close(); return closing = releaseAll(() => socialSockets.drain()); });
    const modelSignals = modelSignalReaderForDatabase(db);
    const application = createApplicationController(db, billing.schema, {
        require: (account, capability, configuration) => control.require(account, capability, configuration),
        enforce: (account, options) => product.enforce(account, options),
        policy: (account, configuration) => gateway.json('/internal/v1/execution-policy', account, { ...{ configuration, signal: AbortSignal.timeout(10000) } }),
        models: (account, configuration) => registry.available(account, configuration),
        modelSignals: async account => { const details = await modelSignals.read(account.tenant_id); return details && new Map([...details].map(([id, value]) => [id, value.signal])); },
        admittedModels: admission ? (account, configuration) => registry.service.admittedAvailable(account, configuration) : undefined,
        upstreamCapabilities: account => upstreamJson(upstream, account, '/gateway/v1/capabilities'),
        productCapabilities: () => product.capabilities(),
        accountCapabilities: (account, configuration) => control.forAccount(account, configuration),
        generate: async (account, body, options) => {
            const result=await executor.generate(account,body,options);
            await completionRetention.retain(provenance.completionRecord(account,options.requestId,String((body as {model?:string}).model??''),result.text));
            void completionRetention.recover();
            return result;
        },
        enqueue: (account, id, kind, body, key) => jobs.enqueue(account as RuntimeAccount, id, kind, body, key),
        task: (account, id) => jobs.get(account as RuntimeAccount, id),
        assetsEnabled: !!assetStorage, emailEnabled: !!email,
    });
    const resources = createResourceController({ db, works, conversations, control, product, assets: assetPorts, executor, readLegacy, legacyAbsent });
    const announcementRepository = new PgAnnouncementRepository(db);
    const announcements = new AnnouncementsService(announcementRepository);
    const adminProduct = { adminHandle: (input: AdminRequest) => product.adminHandle(input as Parameters<typeof product.adminHandle>[0]) };
    const adminControl = { adminHandle: (input: AdminRequest) => control.adminHandle(input as Parameters<typeof control.adminHandle>[0]) };
    const existingAdmin = createAdminDispatcher(adminProduct, adminControl, email);
    const executeAdmin = createAnnouncementDispatcher(announcements, existingAdmin);
    const dispatchAdmin = (input:AdminRequest) => archive && input.method !== 'GET'
        ? archive.request(()=>typeof input.requestId==='string' ? caseCommandOperation(input.actor,input.requestId,input.method,input.path,input.body) : undefined,()=>executeAdmin(input))
        : executeAdmin(input);
    const adminAuthorization=createAdminAuthorization(adminAuthOrigin || 'http://127.0.0.1:19090',token=>generationHttpResult(()=>new SupportOperatorAuthorization(new PgSupportOperatorStore(db)).authenticate(token)));
    const restrictedSupport=new SupportOperatorAuthorization(new PgSupportOperatorStore(db));
    const supportEvents=supportEventReaders({ready,restrictedSupport,adminAuthorization,dispatchAdmin});
    const supportEventsForToken=supportEvents.forToken;
    const support=supportSockets(supportEvents.forSocket,1);
    rollback.splice(0, rollback.length, close);
    const publicRoute = createApiRouter({
        adminAuthorization,
        ready,
        management,
        upstream,
        application,
        resources,
        sessions,
        email,
        identity,
        product: { ...adminProduct, handle: input => product.handle(input as Parameters<typeof product.handle>[0]), enforcesRequestAccess: product.enforcesRequestAccess.bind(product), enforce: product.enforce.bind(product), routes: product.routes },
        control: { ...adminControl, require: (account, capability, configuration) => control.require(account, capability, configuration as string) },
        registry,
        voices: { stream: voices.stream.bind(voices), handle: input => voices.handle(input as Parameters<typeof voices.handle>[0]) },
        works,
        assets,
        media: { create: (account, conversation, body, key) => jobHttpAsync(() => media.create(account as RuntimeAccount, conversation, body, key)), list: (account, conversation) => jobHttpAsync(() => media.list(account as RuntimeAccount, conversation)), get: (account, conversation, id) => jobHttpAsync(() => media.get(account as RuntimeAccount, conversation, id)) },
        jobs: { assist: (account, kind, body, key) => jobs.assist(account as RuntimeAccount, kind, body, key), support: (account, body, key) => jobs.support(account as RuntimeAccount, body, key), cancel: (account, id, key) => jobs.cancel(account as RuntimeAccount, id, key), get: (account, id) => jobs.get(account as RuntimeAccount, id) },
        taxonomy: query => generationHttpResult(() => taxonomyReader(caseArchivePeer)(query)),
        moderation: {
            enabled: legacyModerationToken.enabled,
            token: account => generationHttpResult(() => legacyModerationToken.token(account)),
            report: body => moderationReportErrors(() => legacyModerationReport(body, async () => {
                const row = await legacyModerationTemplates.read(LEGACY_MODERATION_TEMPLATE_KEY);
                return parseLegacyModerationTemplates(row?.template, row?.revision ?? 0);
            })),
        },
        payments: { action: (account, id, action) => generationHttpResult(async () => {
            // An App Store order has no merchant to ask: its purchase is submitted, not queried.
            if (apple && await apple.unit.transaction(s => s.apple.ownerOf(id))) throw new BusinessError('conflict', 'payment_unavailable', 'App Store 订单请提交交易凭证核对。');
            return action === 'checkout' ? payments.service.checkout(account as unknown as PayAccount, id) : payments.service.sync(account as unknown as PayAccount, id);
        }) },
        apple: apple && { submit: (account, id, body) => generationHttpResult(() => apple.service.submit(account as unknown as PayAccount, id, body)) },
        announcements: (account, id, query) => generationHttpResult(() => announcements.forClient(account.tenant_id!, id, new Map(query))),
        generationInbox:(account,query)=>generationHttpResult(()=>generation.inbox(account,query)),
        exportAccount: id => exportWorkspace(db, id),
        conversationExtraRoute: async (input) => conversationProduct({ db, product, ...input }),
        recordRequestUsage: input => recordUsage(db, input),
    }, dispatchAdmin);
    const route = (...args:Parameters<typeof publicRoute>) => {
        const [req,url] = args;
        const affected = archivedUserWritePath.test(url.pathname);
        return archive && affected && req.method!=='GET'
            ? archive.request(()=>archiveRequestId('user',req.__dashboardAccount?.id,req.headers['idempotency-key']),()=>publicRoute(...args))
            : publicRoute(...args);
    };
    function stopWork() {
        readiness = 'closing';
        void payments.recovery.stop();
        void apple?.service.stop();
        reporting?.stop();
        jobs.executionEnabled = false;
        jobs.stopped = true;
        clearInterval(assetTimer);
        clearInterval(likeTimer);
    }
    function close(): Promise<void> {
        if (closing) return closing;
        stopWork();
        sockets.close();
        socialSockets.close();
        support.close();
        return closing = releaseAll(() => socialSockets.drain());
    }
    function releaseAll(drainSockets: () => Promise<unknown>): Promise<void> {
        return (async () => {
            await ready.catch(() => { });
            await Promise.allSettled([assetSweep, likeSweep, stopDashboardRefresh?.(), product.stopBackground(), drainSockets()]);
            const failures: unknown[] = [];
            const release = async (operation: () => Promise<unknown>) => {
                try { await operation(); } catch (error) { failures.push(error); }
            };
            await release(() => payments.recovery.stop());
            await release(async () => { await apple?.service.stop(); });
            await release(async () => reporting?.close());
            await release(async () => archive?.close());
            await release(async () => moderationDelivery?.close());
            await release(() => media.stop());
            await release(() => jobs.close());
            await release(() => product.events.close());
            await release(() => sessions.close());
            await release(async () => workerLease?.close());
            await release(async () => email?.db.close());
            await release(() => db.close());
            if (failures.length) throw new AggregateError(failures, 'Runtime cleanup failed');
        })();
    }
    return {
        paymentNotify: new Map([...payments.notify, ...(apple?.notify ?? unavailableNotify)]),
        payments,
        observeCaseExposure:(path:string,result:unknown)=>archive?.observeExposure(path,result),
        db,
        supportEventsForToken,
        lookupGeneration:(tenant:string,ids:unknown)=>generation.lookup(tenant,ids),
        submitGeneration:(tenant:string,body:unknown)=>generation.submit(tenant,body,
            archive?(id,run)=>archive.request(()=>archiveRequestId('generation',tenant,id),run):undefined),
        assets,
        product,
        billing,
        ready,
        health: async () => readiness === 'ready' &&
            (!(role === 'legacy' || role === 'worker' && workerMode === 'full') || (!jobs.stopped && !!jobs.timer && (!workerLease || workerLease.held))) &&
            await db.ping() && readiness === 'ready',
        route, dispatchAdmin,
        upgrade: sockets.upgrade,
        upgradeSupport:support.upgrade,
        upgradeSocial: socialSockets.upgrade,
        closeSockets: () => { sockets.close(); socialSockets.close(); support.close(); },
        close,
    };
}

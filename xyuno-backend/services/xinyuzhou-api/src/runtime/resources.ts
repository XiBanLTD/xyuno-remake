import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
import { readAccountDetails } from '../data/repositories/account-details.js';
import { PgResourcesRepository } from '../data/repositories/resources.js';
import { PgWorksRepository } from '../data/repositories/works.js';
import { PgConversationsRepository } from '../data/repositories/conversations.js';
import { ResourceService } from '../business/resources/service.js';
import { ResourceController } from '../api/resources/controller.js';
import type { ResourceUnit, ResourceScope, ResourceAccount } from '../business/ports/resources.js';
import { ConversationDiagnostics, type DiagnosticsBudget } from '../business/context/diagnostics.js';
import type { WorksFacade } from './works.js';
import type { ConversationsFacade } from './conversations.js';
import type { ControlService } from './admin-control.js';
import type { LegacyProductCore } from './product-core.js';
interface ResourceAssets {
    privateAccess(client: PoolClient, account: ResourceAccount, id: string): Promise<unknown>;
    references(client: PoolClient, account: ResourceAccount, kind: string, id: string, content: Record<string, unknown>, options: {
        additionalIds: string[];
    }): Promise<unknown>;
    remove(client: PoolClient, account: ResourceAccount, id: string, body: unknown): Promise<unknown>;
}
import { mutation } from './transactions.js';
import { importWorkspace } from './workspace.js';
import { assemble, compressionPlan } from '../api/context/legacy.js';
import { inferenceState } from '../api/context/legacy.js';
import { ruleResult, ruleAsync } from '../api/conversations/legacy-errors.js';
import { personaService, personaResult } from './persona-bridge.js';
import { accountService, accountResult } from './account-bridge.js';
interface ResourceOptions {
    db: Database;
    works: WorksFacade;
    conversations: ConversationsFacade;
    control: ControlService;
    product: Pick<LegacyProductCore, 'enforce'>;
    assets: ResourceAssets;
    executor: DiagnosticsBudget;
    readLegacy?: ResourceUnit['readLegacy'];
    legacyAbsent: boolean;
}
export function createResourceController(options: ResourceOptions) {
    const { db, works, conversations, control, product, assets, executor } = options;
    const scope = (client: PoolClient): ResourceScope => {
        const repository = new PgResourcesRepository(client), workRepository = new PgWorksRepository(client), conversationRepository = new PgConversationsRepository(client);
        const persona = (account: Pick<ResourceAccount, 'id'>) => personaService(client, { requirePrivateAccess: async (id) => { await assets.privateAccess(client, account as ResourceAccount, id); }, replaceReferences: async (id, ids) => { await assets.references(client, account as ResourceAccount, 'persona', id, {}, { additionalIds: ids }); } });
        const diagnostics = new ConversationDiagnostics(repository, { assemble: input => ruleResult(() => assemble(input)), compressionPlan: (context, budget) => ruleResult(() => compressionPlan(context, budget)), inferenceState: state => inferenceState(state) }, { budget: (...args) => ruleAsync(() => executor.budget(...args)) });
        return {
            enforce: (account, options) => product.enforce(account, { ...options, client }),
            requireCapability: (account, capability, configuration, appId) => control.require(account, capability, configuration as string, appId, client),
            findWork: (account, id) => workRepository.findPersonal(account.id, id, false),
            findPublication: (account, id) => workRepository.findPublication(account.id, id, false),
            findConversation: (account, id) => conversationRepository.findOwned(account.id, id, false),
            directoryList: (...args) => repository.directoryList(...args),
            publications: (...args) => repository.publications(...args), summary: id => repository.summary(id), memoryBlocks: id => repository.memoryBlocks(id), diagnostics: (account, conversation) => diagnostics.inspect(account, conversation),
            workList: (account, paging, kind) => works.list(account, paging, kind, client), discovery: (account, paging, q) => works.discovery(account, paging, q, client), publicWork: (account, id) => works.publicGet(client, account, id),
            personasList: (accountId, limit, cursor) => personaResult(() => persona({ id: accountId }).list(accountId, limit, cursor)), persona: (accountId, id) => personaResult(() => persona({ id: accountId }).get(accountId, id)),
            accountDetails: id => readAccountDetails(client, id),
            profile: (account, paging) => accountResult(() => accountService(client).profile(account.id, account.profile_settings, account.revision, paging)),
            conversationList: (account, paging) => conversations.list(account, paging, client), conversationView: (account, id, latest) => conversations.view(client, account, id, latest), conversationDetail: (account, id) => conversations.detail(client, account, id), conversationWorkPreview: (account, id) => conversations.workPreview(client, account, id),
            conversationMessages: (account, id, query) => { const bound = conversations.scope(client); return conversations.service(bound).messages(bound, account, id, query); },
            conversationMemories: (account, id, memoryId, method, body, paging) => conversations.memory(client, account, id, memoryId, method, body, paging), conversationState: (account, id, method, body) => conversations.state(client, account, id, method, body), conversationCandidates: (account, id, paging) => conversations.candidates(client, account, id, paging), conversationSaves: (account, id) => conversations.listSaves(client, account, id),
            removeAsset: (account, id, body) => assets.remove(client, account, id, body), migrationReport: (account, source) => repository.migrationReport(account.id, source), importWorkspace: (account, snapshot) => importWorkspace(client, account, snapshot),
            updatePreferences: (account, body) => accountResult(() => accountService(client).preferences(account.id, body)),
            createWork: (account, body) => works.create(client, account, body), updateWork: (account, id, body) => works.update(client, account, id, body), removeWork: (account, id, body) => works.remove(client, account, id, body), publish: (account, body) => works.publish(client, account, body), updatePublication: (account, id, body) => works.publicationUpdate(client, account, id, body), copyPublication: (account, id, body) => works.copy(client, account, id, body),
            createPersona: (account, body) => personaResult(() => persona(account).create(account.id, body)), changePersona: (account, id, method, body) => personaResult(() => persona(account).change(account.id, id, method, body)),
            updateProfileSettings: (account, body) => accountResult(() => accountService(client).settings(account.id, body)), changeProfileFact: (account, id, method, body) => accountResult(() => accountService(client).changeFact(account.id, id, method, body)),
            createConversation: (account, body) => conversations.create(client, account, body), updateConversation: (account, id, body) => conversations.patch(client, account, id, body), removeConversation: (account, id, body) => conversations.remove(client, account, id, body), conversationAppearance: (account, id, body) => conversations.appearance(client, account, id, body), saveConversation: (account, id, body) => conversations.save(client, account, id, body), deleteSave: (account, id, child, body) => conversations.deleteSave(client, account, id, child, body), restoreSave: (account, id, child, body) => conversations.restore(client, account, id, child, body), selectCandidate: (account, id, child, body) => conversations.selectCandidate(client, account, id, child, body), rollbackConversation: (account, id, body) => conversations.rollback(client, account, id, body),
        };
    };
    const unit: ResourceUnit = { legacyAbsent: options.legacyAbsent, readLegacy: options.readLegacy, read: (run, readOnlySnapshot) => db.transaction(client => run(scope(client)), { readOnlySnapshot }), mutate: async (account, key, payload, run) => await mutation(db, account, key, payload, (client: PoolClient) => run(scope(client))) };
    return new ResourceController(new ResourceService(unit));
}

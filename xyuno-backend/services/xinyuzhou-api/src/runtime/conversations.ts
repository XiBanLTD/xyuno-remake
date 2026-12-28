import { conversationMessageQuery } from '../api/conversations/message-query.js';
import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
import { PgConversationsRepository } from '../data/repositories/conversations.js';
import { ConversationsService, idleConversation as idle, touch as touchConversation } from '../business/conversations/service.js';
import type { BoundedPaging } from '../business/pagination.js';
import { WorksService } from '../business/works/service.js';
import type { WorkScope } from '../business/ports/works.js';
import type { ConversationAssets, ConversationSourcePublication } from '../business/ports/conversations.js';
import type { ConversationScope, ConversationAccount, ConversationAlgorithms, ConversationInference, Conversation } from '../business/ports/conversations.js';
import { assemble, compressionPlan } from '../api/context/legacy.js';
import { chapterSelection } from '../api/context/legacy.js';
import { legacyAsync } from '../api/failures.js';
import { ruleResult, ruleAsync } from '../api/conversations/legacy-errors.js';
type Connection = Database | PoolClient;
interface LegacyConversationWorks {
    scope(connection: Connection): WorkScope;
    publicGet(connection: Connection, account: ConversationAccount, id: string, lock: boolean): Promise<ConversationSourcePublication>;
    assets: {
        privateAccess(connection: Connection, ...args: Parameters<ConversationAssets['privateAccess']>): ReturnType<ConversationAssets['privateAccess']>;
        grant(connection: Connection, ...args: Parameters<ConversationAssets['grant']>): ReturnType<ConversationAssets['grant']>;
        references(connection: Connection, ...args: Parameters<ConversationAssets['references']>): ReturnType<ConversationAssets['references']>;
    };
}
const algorithms: ConversationAlgorithms = {
    assemble: input => ruleResult(() => assemble(input as Parameters<typeof assemble>[0])),
    compressionPlan: (context, budget) => ruleResult(() => compressionPlan(context as Parameters<typeof compressionPlan>[0], budget)),
    chapterSelection: (snapshot, state) => ruleResult(() => chapterSelection(snapshot, state as object)),
};
export class ConversationsFacade {
    constructor(readonly db: Database, readonly works: LegacyConversationWorks, readonly inference?: ConversationInference) { }
    scope(connection: Connection = this.db): ConversationScope {
        const workScope = this.works.scope(connection), workService = new WorksService(workScope);
        return { conversations: new PgConversationsRepository(connection), works: {
                snapshot: (account, id) => workService.snapshot(workScope, account, id),
                publicGet: (account, id, lock) => ruleAsync(() => this.works.publicGet(connection, account, id, lock)),
            }, assets: {
                privateAccess: (account, id) => ruleAsync(() => this.works.assets.privateAccess(connection, account, id)),
                grant: (account, id, kind, resource) => ruleAsync(() => this.works.assets.grant(connection, account, id, kind, resource)),
                references: (account, kind, id, content, options) => ruleAsync(() => this.works.assets.references(connection, account, kind, id, content, options)),
            } };
    }
    service(scope: ConversationScope = this.scope()) { return new ConversationsService(scope, algorithms, this.inference); }
    validateFixedContext(account: ConversationAccount, conversation: Conversation, state: Record<string, unknown> = {}, memories: {
        text: string;
        enabled?: boolean;
    }[] = []) { return legacyAsync(() => this.service().validateFixedContext(account, conversation, state, memories)); }
    list(account: ConversationAccount, page: {
        limit: number;
        cursor: string;
    }, connection: Connection = this.db) { const scope = this.scope(connection); return legacyAsync(() => this.service(scope).list(account, page, scope)); }
    appearance(connection: Connection, account: ConversationAccount, id: string, body: unknown) { const scope = this.scope(connection); return legacyAsync(() => this.service(scope).appearance(scope, account, id, body)); }
    detail(connection: Connection, account: ConversationAccount, id: string) { const scope = this.scope(connection); return legacyAsync(() => this.service(scope).detail(scope, account, id)); }
    view(connection: Connection, account: ConversationAccount, id: string, latest = false) { const scope = this.scope(connection); return legacyAsync(() => this.service(scope).view(scope, account, id, latest)); }
    workPreview(connection: Connection, account: ConversationAccount, id: string) { const scope = this.scope(connection); return legacyAsync(() => this.service(scope).workPreview(scope, account, id)); }
    create(connection: Connection, account: ConversationAccount, body: unknown) { const scope = this.scope(connection); return legacyAsync(() => this.service(scope).create(scope, account, body)); }
    patch(connection: Connection, account: ConversationAccount, id: string, body: unknown) { const scope = this.scope(connection); return legacyAsync(() => this.service(scope).patch(scope, account, id, body)); }
    remove(connection: Connection, account: ConversationAccount, id: string, body: unknown) { const scope = this.scope(connection); return legacyAsync(() => this.service(scope).remove(scope, account, id, body)); }
    messages(connection: Connection, account: ConversationAccount, id: string, search: URLSearchParams) { const scope = this.scope(connection); return legacyAsync(() => this.service(scope).messages(scope, account, id, conversationMessageQuery(search))); }
    memory(connection: Connection, account: ConversationAccount, id: string, memoryId: string | null, method: string, body: unknown, paging?: BoundedPaging) { const scope = this.scope(connection); return legacyAsync(() => this.service(scope).memory(scope, account, id, memoryId, method, body, paging)); }
    state(connection: Connection, account: ConversationAccount, id: string, method: string, body: unknown) { const scope = this.scope(connection); return legacyAsync(() => this.service(scope).state(scope, account, id, method, body)); }
    listSaves(connection: Connection, account: ConversationAccount, id: string) { const scope = this.scope(connection); return legacyAsync(() => this.service(scope).listSaves(scope, account, id)); }
    save(connection: Connection, account: ConversationAccount, id: string, body: unknown) { const scope = this.scope(connection); return legacyAsync(() => this.service(scope).save(scope, account, id, body)); }
    deleteSave(connection: Connection, account: ConversationAccount, id: string, saveId: string, body: unknown) { const scope = this.scope(connection); return legacyAsync(() => this.service(scope).deleteSave(scope, account, id, saveId, body)); }
    restore(connection: Connection, account: ConversationAccount, id: string, saveId: string, body: unknown) { const scope = this.scope(connection); return legacyAsync(() => this.service(scope).restore(scope, account, id, saveId, body)); }
    candidates(connection: Connection, account: ConversationAccount, id: string, paging: BoundedPaging) { const scope = this.scope(connection); return legacyAsync(() => this.service(scope).candidates(scope, account, id, paging)); }
    selectCandidate(connection: Connection, account: ConversationAccount, id: string, candidateId: string, body: unknown) { const scope = this.scope(connection); return legacyAsync(() => this.service(scope).selectCandidate(scope, account, id, candidateId, body)); }
    rollback(connection: Connection, account: ConversationAccount, id: string, body: unknown) { const scope = this.scope(connection); return legacyAsync(() => this.service(scope).rollback(scope, account, id, body)); }
}
export function idleConversation(connection: Connection, account: ConversationAccount, id: string, options = {}) { return legacyAsync(() => idle({ conversations: new PgConversationsRepository(connection) }, account, id, options)); }
export function touch(connection: Connection, id: string, invalidates = false) { return legacyAsync(() => touchConversation({ conversations: new PgConversationsRepository(connection) }, id, invalidates)); }

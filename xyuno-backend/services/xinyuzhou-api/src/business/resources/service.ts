import { directoryPreferences, selectedDrafts } from '../accounts/workspace-directory.js';
import { fields, requireValue, BusinessError } from '../rules.js';
import { page, boundedPaging } from '../pagination.js';
import { prepareCardImport } from '../works/card-import.js';
import { candidateBounds, memoryBounds } from '../conversations/page-bounds.js';
import { factBounds } from '../accounts/page-bounds.js';
import type { ResourceUnit, ResourceAccount, ResourceQuery, ResourceCommand } from '../ports/resources.js';
function pagination(query: ResourceQuery) { const limit = Number(query.limit || 30); requireValue(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100, 'invalid_pagination', '每页条数应为 1 至 100。'); const cursor = query.cursor || ''; requireValue(cursor.length <= 160, 'invalid_pagination', '分页游标无效。'); return { limit, cursor }; }
const owned = <T>(row: T | undefined): T => { requireValue(row, 'not_found', '内容不存在或无权访问。', 'missing'); return row; };
const missing = () => new BusinessError('missing', 'not_found', '业务接口不存在。');
export class ResourceService {
    constructor(private readonly unit: ResourceUnit) { }
    me(account: ResourceAccount, directory = false) {
        return this.unit.read(async scope => {
            const details = await scope.accountDetails(account.id);
            return { ...details, ...(directory ? { preferences: directoryPreferences(details.preferences) } : {}), grants: account.grants };
        }, true);
    }
    read(account: ResourceAccount, query: ResourceQuery) {
        return this.unit.read(async (scope) => {
            const id = query.id;
            if (query.directory && ['work-list', 'publication-list', 'conversation-list'].includes(query.operation)) {
                const { limit, cursor } = pagination(query);
                if (query.operation === 'work-list' && query.kind) requireValue(['character', 'story'].includes(query.kind), 'invalid_kind', 'Unknown work type');
                const kind = query.operation === 'work-list' ? 'works' : query.operation === 'publication-list' ? 'publications' : 'conversations';
                return page(await scope.directoryList(kind, account.id, cursor, limit + 1, query.kind), limit);
            }
            switch (query.operation) {
                case 'drafts': {
                    const details = await scope.accountDetails(account.id);
                    return selectedDrafts(details.preferences, details.revision, query.keys || []);
                }
                case 'work-list': return scope.workList(account, pagination(query), query.kind);
                case 'work': return owned(await scope.findWork(account, id));
                case 'publication-list': {
                    const { limit, cursor } = pagination(query);
                    return page(await scope.publications(account.id, cursor, limit + 1), limit);
                }
                case 'publication': return owned(await scope.findPublication(account, id));
                case 'discovery': return scope.discovery(account, pagination(query), query.q);
                case 'public-work': return scope.publicWork(account, id);
                case 'persona-list': {
                    const { limit, cursor } = pagination(query);
                    return scope.personasList(account.id, limit, cursor);
                }
                case 'persona': return scope.persona(account.id, id);
                case 'profile': return scope.profile(account, boundedPaging(query.facts.limit, query.facts.cursor, factBounds));
                case 'conversation-list': return scope.conversationList(account, pagination(query));
                case 'conversation-view':
                    requireValue(['all', 'latest'].includes(query.candidates), 'invalid_field', '无效候选读取方式。');
                    return scope.conversationView(account, id, query.candidates === 'latest');
                case 'conversation': return scope.conversationDetail(account, id);
                case 'conversation-work-preview': return scope.conversationWorkPreview(account, id);
                case 'conversation-messages': return scope.conversationMessages(account, id, query.messages);
                case 'conversation-memories': return scope.conversationMemories(account, id, null, 'GET', {}, boundedPaging(query.limit, query.cursor, memoryBounds));
                case 'conversation-state': return scope.conversationState(account, id, 'GET', {});
                case 'conversation-candidates': return scope.conversationCandidates(account, id, boundedPaging(query.limit, query.cursor, candidateBounds));
                case 'conversation-summaries':
                    owned(await scope.findConversation(account, id));
                    return (await scope.summary(id)) || { text: '', covered_through_seq: 0, revision: 0 };
                case 'conversation-memory':
                    owned(await scope.findConversation(account, id));
                    return { items: await scope.memoryBlocks(id) };
                case 'conversation-saves':
                    owned(await scope.findConversation(account, id));
                    return scope.conversationSaves(account, id);
                case 'conversation-context':
                    owned(await scope.findConversation(account, id));
                    return scope.diagnostics(account, owned(await scope.findConversation(account, id)));
                case 'conversation-unknown-child':
                    owned(await scope.findConversation(account, id));
                    throw missing();
                default: throw missing();
            }
        }, query.operation === 'conversation-view');
    }
    write(account: ResourceAccount, key: unknown, command: ResourceCommand) {
        return this.unit.mutate(account, key, { method: command.method, path: command.path, body: command.body }, async (scope) => {
            await scope.enforce(account);
            const { id, childId, method, body } = command;
            switch (command.operation) {
                case 'asset-delete': return scope.removeAsset(account, id, body);
                case 'workspace-import': {
                    fields(body, []);
                    if (account.identityKind === 'local')
                        return { status: 'not_applicable', unresolved: [] };
                    if (!this.unit.readLegacy) {
                        const imported = await scope.migrationReport(account, 'sqlite-workspace:' + account.tokenHash);
                        if (imported)
                            return imported.report;
                        if (this.unit.legacyAbsent)
                            return scope.importWorkspace(account, null);
                    }
                    requireValue(this.unit.readLegacy, 'migration_unavailable', '暂时无法读取原有内容，请稍后重试。', 'unavailable');
                    return scope.importWorkspace(account, await this.unit.readLegacy(account.tokenHash));
                }
                case 'preferences-update': return scope.updatePreferences(account, body);
                case 'work-create':
                    await scope.requireCapability(account, 'work.create', (body as Record<string, unknown>).configuration_id || '', account.applicationId || '');
                    return scope.createWork(account, body);
                case 'card-import': {
                    // The dry run never reaches here (it has no idempotency record); a saved import is an ordinary work creation.
                    const { dryRun, card } = prepareCardImport(body);
                    requireValue(!dryRun, 'invalid_field', '试运行不保存，请使用预览请求。');
                    await scope.requireCapability(account, 'work.create', '', account.applicationId || '');
                    const work = await scope.createWork(account, { kind: card.work.kind, name: card.work.name, content: card.work.content }) as { id: string };
                    return { work_id: work.id, report: card.report };
                }
                case 'work-update': return scope.updateWork(account, id, body);
                case 'work-delete': return scope.removeWork(account, id, body);
                case 'publication-create': return scope.publish(account, body);
                case 'publication-update': return scope.updatePublication(account, id, body);
                case 'publication-delete': {
                    fields(body, ['revision']);
                    const p = await scope.updatePublication(account, id, { ...body, visibility: 'private' });
                    return { id: p.id, withdrawn: true, revision: p.revision };
                }
                case 'publication-copy': return scope.copyPublication(account, id, body);
                case 'persona-create': return scope.createPersona(account, body);
                case 'persona-change': {
                    const result = await scope.changePersona(account, id, method, body);
                    if (result !== undefined)
                        return result;
                    break;
                }
                case 'profile-settings': return scope.updateProfileSettings(account, body);
                case 'profile-fact': {
                    const result = await scope.changeProfileFact(account, id, method, body);
                    if (result !== undefined)
                        return result;
                    break;
                }
                case 'conversation-create': {
                    const work = owned(await scope.findWork(account, (body as Record<string, unknown>).work_id));
                    await scope.enforce(account, { kind: work.kind === 'story' ? 'story' : 'chat', work });
                    return scope.createConversation(account, body);
                }
                case 'conversation-update': return scope.updateConversation(account, id, body);
                case 'conversation-delete': return scope.removeConversation(account, id, body);
                case 'conversation-memory': return scope.conversationMemories(account, id, childId || null, method, body);
                case 'conversation-state': return scope.conversationState(account, id, method, body);
                case 'conversation-appearance': return scope.conversationAppearance(account, id, body);
                case 'conversation-save': return scope.saveConversation(account, id, body);
                case 'conversation-delete-save': return scope.deleteSave(account, id, childId, body);
                case 'conversation-restore': return scope.restoreSave(account, id, childId, body);
                case 'conversation-select': return scope.selectCandidate(account, id, childId, body);
                case 'conversation-rollback': return scope.rollbackConversation(account, id, body);
            }
            throw missing();
        });
    }
}

import type { ResourceService } from '../../business/resources/service.js';
import type { ResourceAccount } from '../../business/ports/resources.js';
import { conversationMessageQuery } from '../conversations/message-query.js';
import { legacyAsync } from '../failures.js';
import { select, unmatched, when, type Route } from '../route-table.js';
interface ReadRequest { path: string; parts: string[] }
interface WriteRequest extends ReadRequest { method: string }
const readLists: Record<string, string> = { '/me/drafts': 'drafts', '/works': 'work-list', '/publications': 'publication-list', '/discovery/works': 'discovery', '/personas': 'persona-list', '/profile': 'profile', '/conversations': 'conversation-list' };
const readChildren = ['view', 'work-preview', 'messages', 'memories', 'state', 'candidates', 'summaries', 'memory', 'saves', 'context'];
const readTable: Route<ReadRequest>[] = [
    when(({ path }) => Boolean(readLists[path]), ({ path }) => readLists[path]),
    when(({ parts }) => parts[0] === 'discovery' && parts[1] === 'works' && parts.length === 3, () => 'public-work'),
    when(({ parts }) => parts.length === 2, ({ parts }) =>
        ({ works: 'work', publications: 'publication', personas: 'persona', conversations: 'conversation' } as Record<string, string>)[parts[0]] || 'unknown'),
    when(({ parts }) => parts[0] === 'conversations' && parts.length === 3, ({ parts }) =>
        readChildren.includes(parts[2]) ? 'conversation-' + parts[2] : 'conversation-unknown-child'),
];
const writeTable: Route<WriteRequest>[] = [
    when(({ parts, method }) => parts[0] === 'assets' && parts.length === 2 && method === 'DELETE', () => 'asset-delete'),
    when(({ path, method }) => path === '/migration/workspace' && method === 'POST', () => 'workspace-import'),
    when(({ path, method }) => path === '/me/preferences' && method === 'PATCH', () => 'preferences-update'),
    when(({ path, method }) => path === '/works' && method === 'POST', () => 'work-create'),
    when(({ path, method }) => path === '/card/import' && method === 'POST', () => 'card-import'),
    when(({ parts, method }) => parts[0] === 'works' && parts.length === 2 && method === 'PATCH', () => 'work-update'),
    when(({ parts, method }) => parts[0] === 'works' && parts.length === 2 && method === 'DELETE', () => 'work-delete'),
    when(({ path, method }) => path === '/publications' && method === 'POST', () => 'publication-create'),
    when(({ parts, method }) => parts[0] === 'publications' && parts.length === 2 && method === 'PATCH', () => 'publication-update'),
    when(({ parts, method }) => parts[0] === 'publications' && parts.length === 2 && method === 'DELETE', () => 'publication-delete'),
    when(({ parts, method }) => parts[0] === 'discovery' && parts[1] === 'works' && parts[3] === 'copies' && parts.length === 4 && method === 'POST', () => 'publication-copy'),
    when(({ path, method }) => path === '/personas' && method === 'POST', () => 'persona-create'),
    when(({ parts }) => parts[0] === 'personas' && parts.length === 2, () => 'persona-change'),
    when(({ path, method }) => path === '/profile/settings' && method === 'PATCH', () => 'profile-settings'),
    when(({ parts }) => parts[0] === 'profile' && parts[1] === 'facts' && parts.length === 3, () => 'profile-fact'),
    when(({ path, method }) => path === '/conversations' && method === 'POST', () => 'conversation-create'),
    when(({ parts, method }) => parts[0] === 'conversations' && parts.length === 2 && method === 'PATCH', () => 'conversation-update'),
    when(({ parts, method }) => parts[0] === 'conversations' && parts.length === 2 && method === 'DELETE', () => 'conversation-delete'),
    when(({ parts, method }) => parts[0] === 'conversations' && parts[2] === 'memories' &&
        ((parts.length === 3 && method === 'POST') || (parts.length === 4 && ['PATCH', 'DELETE'].includes(method))), () => 'conversation-memory'),
    when(({ parts, method }) => parts[0] === 'conversations' && parts.length === 3 && method === 'PATCH' && ['state', 'appearance'].includes(parts[2]), ({ parts }) => 'conversation-' + parts[2]),
    when(({ parts, method }) => parts[0] === 'conversations' && parts.length === 3 && method === 'POST' && parts[2] === 'saves', () => 'conversation-save'),
    when(({ parts, method }) => parts[0] === 'conversations' && parts.length === 4 && method === 'DELETE' && parts[2] === 'saves', () => 'conversation-delete-save'),
    when(({ parts, method }) => parts[0] === 'conversations' && parts.length === 5 && method === 'POST' && parts[2] === 'saves' && parts[4] === 'restore', () => 'conversation-restore'),
    when(({ parts, method }) => parts[0] === 'conversations' && parts.length === 5 && method === 'POST' && parts[2] === 'candidates' && parts[4] === 'select', () => 'conversation-select'),
    when(({ parts, method }) => parts[0] === 'conversations' && parts.length === 3 && method === 'POST' && parts[2] === 'rollback', () => 'conversation-rollback'),
];
const operationName = <C>(table: Route<C>[], request: C) => {
    const name = select(table, request);
    return name === unmatched ? 'unknown' : name as string;
};
export class ResourceController {
    constructor(private readonly service: ResourceService) { }
    me(account: ResourceAccount, directory = false) { return legacyAsync(() => this.service.me(account, directory)); }
    route(account: ResourceAccount, method: string, path: string, query: URLSearchParams, body: unknown, key: unknown) { return legacyAsync(() => { const parts = path.split('/').filter(Boolean); if (method === 'GET')
        return this.service.read(account, { operation: operationName(readTable, { path, parts }), directory: query.get('view') === 'directory', keys: query.getAll('key'), id: parts[0] === 'discovery' ? parts[2] : parts[1] || '', childId: '', limit: query.get('limit'), cursor: query.get('cursor'), kind: query.get('kind'), q: query.get('q') || '', candidates: query.get('candidates') || 'all', facts: { limit: query.get('facts_limit'), cursor: query.get('facts_cursor') }, messages: conversationMessageQuery(query) }); return this.service.write(account, key, { operation: operationName(writeTable, { method, path, parts }), id: parts[0] === 'discovery' ? parts[2] : parts[0] === 'profile' ? parts[2] : parts[1] || '', childId: parts[3] || '', method, path, body }); }); }
}

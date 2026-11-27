import type { ResourceService } from '../../business/resources/service.js';
import type { ResourceAccount } from '../../business/ports/resources.js';
import { conversationMessageQuery } from '../conversations/message-query.js';
import { legacyAsync } from '../failures.js';
function readOperation(path: string, parts: string[]) {
    const lists: Record<string, string> = { '/me/drafts': 'drafts', '/works': 'work-list', '/publications': 'publication-list', '/discovery/works': 'discovery', '/personas': 'persona-list', '/profile': 'profile', '/conversations': 'conversation-list' };
    if (lists[path])
        return lists[path];
    if (parts[0] === 'discovery' && parts[1] === 'works' && parts.length === 3)
        return 'public-work';
    if (parts.length === 2) {
        return ({ works: 'work', publications: 'publication', personas: 'persona', conversations: 'conversation' } as Record<string, string>)[parts[0]] || 'unknown';
    }
    if (parts[0] === 'conversations' && parts.length === 3) {
        return ['view', 'work-preview', 'messages', 'memories', 'state', 'candidates', 'summaries', 'saves', 'context'].includes(parts[2]) ? 'conversation-' + parts[2] : 'conversation-unknown-child';
    }
    return 'unknown';
}
function writeOperation(method: string, path: string, p: string[]) {
    if (p[0] === 'assets' && p.length === 2 && method === 'DELETE')
        return 'asset-delete';
    if (path === '/migration/workspace' && method === 'POST')
        return 'workspace-import';
    if (path === '/me/preferences' && method === 'PATCH')
        return 'preferences-update';
    if (path === '/works' && method === 'POST')
        return 'work-create';
    if (p[0] === 'works' && p.length === 2) {
        if (method === 'PATCH')
            return 'work-update';
        if (method === 'DELETE')
            return 'work-delete';
    }
    if (path === '/publications' && method === 'POST')
        return 'publication-create';
    if (p[0] === 'publications' && p.length === 2) {
        if (method === 'PATCH')
            return 'publication-update';
        if (method === 'DELETE')
            return 'publication-delete';
    }
    if (p[0] === 'discovery' && p[1] === 'works' && p[3] === 'copies' && p.length === 4 && method === 'POST')
        return 'publication-copy';
    if (path === '/personas' && method === 'POST')
        return 'persona-create';
    if (p[0] === 'personas' && p.length === 2)
        return 'persona-change';
    if (path === '/profile/settings' && method === 'PATCH')
        return 'profile-settings';
    if (p[0] === 'profile' && p[1] === 'facts' && p.length === 3)
        return 'profile-fact';
    if (path === '/conversations' && method === 'POST')
        return 'conversation-create';
    if (p[0] === 'conversations') {
        if (p.length === 2) {
            if (method === 'PATCH')
                return 'conversation-update';
            if (method === 'DELETE')
                return 'conversation-delete';
        }
        if (p[2] === 'memories' && ((p.length === 3 && method === 'POST') || (p.length === 4 && ['PATCH', 'DELETE'].includes(method))))
            return 'conversation-memory';
        if (p.length === 3 && method === 'PATCH' && ['state', 'appearance'].includes(p[2]))
            return 'conversation-' + p[2];
        if (p.length === 3 && method === 'POST' && p[2] === 'saves')
            return 'conversation-save';
        if (p.length === 4 && method === 'DELETE' && p[2] === 'saves')
            return 'conversation-delete-save';
        if (p.length === 5 && method === 'POST' && p[2] === 'saves' && p[4] === 'restore')
            return 'conversation-restore';
        if (p.length === 5 && method === 'POST' && p[2] === 'candidates' && p[4] === 'select')
            return 'conversation-select';
        if (p.length === 3 && method === 'POST' && p[2] === 'rollback')
            return 'conversation-rollback';
    }
    return 'unknown';
}
export class ResourceController {
    constructor(private readonly service: ResourceService) { }
    me(account: ResourceAccount, directory = false) { return legacyAsync(() => this.service.me(account, directory)); }
    route(account: ResourceAccount, method: string, path: string, query: URLSearchParams, body: unknown, key: unknown) { return legacyAsync(() => { const parts = path.split('/').filter(Boolean); if (method === 'GET')
        return this.service.read(account, { operation: readOperation(path, parts), directory: query.get('view') === 'directory', keys: query.getAll('key'), id: parts[0] === 'discovery' ? parts[2] : parts[1] || '', childId: '', limit: query.get('limit'), cursor: query.get('cursor'), kind: query.get('kind'), q: query.get('q') || '', candidates: query.get('candidates') || 'all', messages: conversationMessageQuery(query) }); return this.service.write(account, key, { operation: writeOperation(method, path, parts), id: parts[0] === 'discovery' ? parts[2] : parts[0] === 'profile' ? parts[2] : parts[1] || '', childId: parts[3] || '', method, path, body }); }); }
}

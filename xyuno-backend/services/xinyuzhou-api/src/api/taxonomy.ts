import type express from 'express';
import type { TaxonomyService } from '../business/taxonomy/service.js';
import type { AdminRequest } from './router.js';
import { BusinessError, requireValue } from './errors.js';
import { legacyAsync } from './failures.js';
import { sendEnvelope } from './internal-envelope.js';

export const taxonomyPath = /^\/admin\/v1\/product\/taxonomy(?:\/([^/]+))?\/?$/;
export function taxonomyQuery(query: URLSearchParams, client = false) {
    const allowed = client ? ['kind', 'scope', 'surface'] : ['kind', 'scope', 'surface', 'include_disabled'];
    requireValue([...query.keys()].every(key => allowed.includes(key) && query.getAll(key).length === 1), 'invalid_query', '词库查询参数无效。');
    const kind = query.get('kind'), scope = query.get('scope'), surface = query.get('surface');
    requireValue(kind === null || kind === 'category' || kind === 'tag', 'invalid_kind', '词条类型无效。');
    requireValue(scope === null || scope === 'character' || scope === 'story' || (!client && scope === 'all'), 'invalid_scope', '适用范围无效。');
    requireValue(surface === null || surface === 'create' || surface === 'discover', 'invalid_surface', '展示位置无效。');
    if (client) requireValue(scope !== null && surface !== null, 'invalid_query', '请选择适用范围和展示位置。');
    const disabled = query.get('include_disabled');
    requireValue(disabled === null || disabled === 'true' || disabled === 'false', 'invalid_query', '停用状态筛选无效。');
    return { ...(kind ? { kind } : {}), ...(scope ? { scope } : {}), ...(surface ? { surface } : {}),
        ...(!client ? { include_disabled: disabled !== 'false' } : {}) } as {
            kind?: 'category' | 'tag'; scope?: 'character' | 'story' | 'all'; surface?: 'create' | 'discover'; include_disabled?: boolean;
        };
}
export function taxonomyAdmin(service: TaxonomyService, input: AdminRequest) {
    return legacyAsync(async () => {
        const id = taxonomyPath.exec(input.path)![1];
        if (input.method === 'GET') {
            taxonomyQuery(input.url.searchParams);
            return service.read(input.actor, id, new Map(input.url.searchParams));
        }
        if ((input.method === 'POST' && !id) || (input.method === 'PATCH' && id)) {
            requireValue(!input.url.search, 'invalid_query', '词库写操作不接受查询参数。');
            requireValue(input.body && typeof input.body === 'object' && !Array.isArray(input.body), 'invalid_request', '词条内容无效。');
            return { item: await service.save(input.actor, input.body, input.requestId, id) };
        }
        throw new BusinessError(405, 'method_not_allowed', '不支持此词库操作。', { allow: id ? ['GET', 'PATCH'] : ['GET', 'POST'] });
    });
}
export function registerTaxonomy(app: express.Express, service: TaxonomyService, ready: () => Promise<void>) {
    app.get('/internal/v1/taxonomy/snapshot', async (_req, res) => {
        await ready();
        const result = await legacyAsync(() => service.list({ include_disabled: true }));
        sendEnvelope(res.set('Cache-Control', 'no-store'), result);
    });
    app.get('/internal/v1/taxonomy', async (req, res) => {
        await ready();
        const query = taxonomyQuery(new URL(req.originalUrl, 'http://localhost').searchParams, true);
        const result = await legacyAsync(() => service.forClient(query));
        sendEnvelope(res.set('Cache-Control', 'no-store'), { ...result, items: result.items.map(({ aliases: _aliases, ...item }) => item) });
    });
}

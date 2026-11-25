import express from 'express';
import { BusinessError, requireValue } from '../errors.js';
import { legacyAsync } from '../failures.js';
import type { AdminRequest } from '../router.js';
import type { UserSummaries } from '../../business/ingest/user-summaries.js';
const entitiesPath = '/internal/v1/ingest/entities';
export const userSummaryPath = /^\/admin\/v1\/product\/user-summaries(?:\/([^/]+))?\/?$/;
/** Client servers post account summaries here through the communication node (client-to-business). */
export function registerUserSummaryIngest(app: express.Express, service: UserSummaries, ready: () => Promise<void>) {
    app.post(entitiesPath, express.json({ limit: '1mb' }), async (req, res) => {
        requireValue(req.body && typeof req.body === 'object' && !Array.isArray(req.body) && Object.keys(req.body).every(key => key === 'items'),
            'invalid_request', '请求内容无效。');
        const dryRun = req.query.dry_run === '1';
        await ready();
        const results = await legacyAsync(() => service.receive(req.body.items, dryRun));
        res.json({ code: 'ok', data: { results }, message: '成功' });
    });
}
/** Operators search the summaries stored here; deep search is reserved for when the Client servers provide it. */
export function userSummaryAdmin(service: UserSummaries, input: AdminRequest) {
    return legacyAsync(async () => {
        if (input.method !== 'GET') throw new BusinessError(405, 'method_not_allowed', '该入口仅支持查询。');
        const params = input.url.searchParams, get = (key: string) => params.get(key) ?? undefined;
        const id = userSummaryPath.exec(input.path)?.[1];
        if (id) return service.detail(input.actor, decodeURIComponent(id));
        return service.search(input.actor, { q: get('q'), tenant_id: get('tenant_id'), status: get('status'), limit: get('limit'), cursor: get('cursor'), mode: get('mode') });
    });
}

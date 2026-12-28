import {redactAccountRiskSource} from '../../business/product/accounts.js';
import express from 'express';
import { BusinessError, requireValue } from '../errors.js';
import { legacyAsync } from '../failures.js';
import { decodePathSegment } from '../path-segment.js';
import { sendEnvelope } from '../internal-envelope.js';
import type { AdminRequest } from '../router.js';
import type { AccountQuery, UserSummaries } from '../../business/ingest/user-summaries.js';
import type { AccountDetail, AccountRow } from '../../business/ports/user-summaries.js';
const entitiesPath = '/internal/v1/ingest/entities';
export const userSummaryPath = /^\/admin\/v1\/product\/user-summaries(?:\/(export|[^/]+))?\/?$/;
/** The account list, export and detail the operator pages already call; now served from the local copy. */
export const accountsPath = /^\/admin\/v1\/product\/accounts(?:\/(export|[^/]+))?\/?$/;
const commandSegments = ['create', 'batch-suspend'];
/** Client servers post account summaries and statistics here through the communication node (client-to-business). */
export function registerUserSummaryIngest(app: express.Express, service: UserSummaries, ready: () => Promise<void>) {
    app.post(entitiesPath, express.json({ limit: '1mb' }), async (req, res) => {
        requireValue(req.body && typeof req.body === 'object' && !Array.isArray(req.body) && Object.keys(req.body).every(key => key === 'items'),
            'invalid_request', '请求内容无效。');
        const dryRun = req.query.dry_run === '1';
        await ready();
        const results = await legacyAsync(() => service.receive(req.body.items, dryRun));
        sendEnvelope(res, { results });
    });
}
function query(input: AdminRequest): AccountQuery {
    const params = input.url.searchParams, get = (key: string) => params.get(key) ?? undefined;
    return { q: get('q'), tenant_id: get('tenant_id'), status: get('status'), beta: get('beta'), sources: get('sources'), missing: get('missing'),
        sort: get('sort'), limit: get('limit'), cursor: get('cursor'), page: get('page'), mode: get('mode') };
}
const decodeAccount = (segment: string) => decodePathSegment(segment, 'invalid_account', '账号标识无效。');
const readOnly = (input: AdminRequest) => {
    if (input.method !== 'GET') throw new BusinessError(405, 'method_not_allowed', '该入口仅支持查询。', { allow: ['GET'] });
};
/** Operators search the local copy; deep search is reserved for when the Client servers provide it. */
export function userSummaryAdmin(service: UserSummaries, input: AdminRequest) {
    return legacyAsync(async () => {
        readOnly(input);
        const segment = userSummaryPath.exec(input.path)?.[1];
        if (segment === 'export') return service.export(input.actor, query(input));
        if (segment) return redactAccountRiskSource(await service.detail(input.actor, decodeAccount(segment), input.url.searchParams.get('before') || ''),input.actor.role);
        return service.list(input.actor, query(input));
    });
}
/** True for the reads of the original account API that the local copy now answers. */
export function localAccountRead(input: { method: string; path: string }) {
    const match = input.method === 'GET' && accountsPath.exec(input.path);
    if (!match) return false;
    const segment = match[1];
    return !segment || segment === 'export' || !commandSegments.includes(segment);
}
/** A list row in the shape the original account list returned. */
function legacyRow(row: AccountRow) {
    return {
        id: row.account_id, tenant_id: row.tenant_id, display: { name: row.display_name ?? '', ...(row.local_seed?{local_seed:row.local_seed}:{}) }, revision: row.account_revision,
        is_beta: row.is_beta ?? false, product_status: row.status, suspension_reason: row.suspension_reason ?? '', xiaohongshu_id: row.xiaohongshu_id,
        registration_source: row.registration_source ?? '', created_at: row.created_at, online_ms: row.online_ms === null ? null : Number(row.online_ms),
        last_active_at: row.last_active_at, used_data_bytes: row.used_data_bytes,
        synced_at: row.synced_at, sync_state: row.sync_state,
    };
}
/** The full copy when it has arrived, otherwise what the pushed summary says. */
function legacyDetail(row: AccountDetail) {
    const sync = { synced_at: row.synced_at, sync_state: row.sync_state, sync_error: row.sync_error };
    if (row.detail) return { ...row.detail, id: row.account_id, ...sync };
    return { ...legacyRow(row), email: row.email, phone: row.phone, upstream_user_id: row.upstream_user_id, days: [], next_day: null, actions: [],
        timezone: 'Asia/Shanghai', ...sync };
}
/** Serves the original `GET /accounts`, `/accounts/export` and `/accounts/:id` from the local copy. */
export function accountsLocalAdmin(service: UserSummaries, input: AdminRequest) {
    return legacyAsync(async () => {
        const segment = accountsPath.exec(input.path)?.[1];
        if (segment === 'export') return service.export(input.actor, query(input));
        if (segment) return redactAccountRiskSource(legacyDetail(await service.detail(input.actor, decodeAccount(segment), input.url.searchParams.get('before') || '')),input.actor.role);
        const { items, ...rest } = await service.list(input.actor, query(input));
        return { items: items.map(legacyRow), ...rest };
    });
}

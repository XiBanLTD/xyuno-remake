import { createHash, randomBytes } from 'node:crypto';
import { fields, requireValue, text } from '../rules.js';
import type { AdminReadOperation, AdminReadRequest, AdminScope, AdminWriteOperation, AdminWriteRequest, CdkCursor, CdkStatus } from '../ports/product-operations-admin.js';
import { enumValue, id, pagination, positive } from './values.js';

const statuses: CdkStatus[] = ['active', 'expired', 'exhausted', 'revoked'];
const isoTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

function filterDate(value: string | null | undefined, field: string) {
    if (value == null || value === '') return null;
    const date = new Date(value);
    // Parsing alone accepts dates such as February 30 and normalizes them.
    const datePart = new Date(value.slice(0, 10) + 'T00:00:00Z');
    requireValue(isoTimestamp.test(value) && Number.isFinite(date.getTime())
        && Number.isFinite(datePart.getTime()) && datePart.toISOString().slice(0, 10) === value.slice(0, 10),
    'invalid_field', `${field} 必须为有效的时间。`);
    return date;
}

function dateRange(from: Date | null, to: Date | null) {
    requireValue(from === null || to === null || from < to, 'invalid_field', '时间范围的起点必须早于终点。');
}

function readCursor(value: string): CdkCursor | null {
    if (!value) return null;
    let pair: unknown;
    try {
        pair = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    } catch { /* Invalid cursors are rejected below. */ }
    requireValue(Array.isArray(pair) && pair.length === 2
        && typeof pair[0] === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(pair[0])
        && Number.isFinite(Date.parse(pair[0])) && new Date(pair[0]).toISOString().slice(0, 19) === pair[0].slice(0, 19)
        && typeof pair[1] === 'string' && pair[1].length > 0 && pair[1].length <= 120 && !pair[1].includes('\0'),
    'invalid_pagination', '兑换码分页游标无效，请刷新列表。');
    return [pair[0], pair[1]];
}

function datedPage<T extends {created_at: string}>(rows: T[], limit: number, rowId: (row: T) => string) {
    const items = rows.slice(0, limit), last = items.at(-1);
    return { items, next_cursor: rows.length > limit && last
        ? Buffer.from(JSON.stringify([last.created_at, rowId(last)])).toString('base64url') : null };
}

export async function readCdk(c: AdminScope, { query, tenant, operation }: AdminReadRequest & { operation: Extract<AdminReadOperation, { name: 'cdk' }> }) {
    const { limit } = pagination({get: key => key === 'limit' ? query.limit ?? null : null});
    const rawCursor = query.cursor ?? '';
    requireValue(rawCursor.length <= 240, 'invalid_pagination', '兑换码分页游标无效，请刷新列表。');
    const cursor = readCursor(rawCursor);
    const claimCode = operation.claims;
    if (claimCode) {
        requireValue(await c.repository.cdkOwned(claimCode, tenant), 'not_found', '兑换码不存在或无权访问。', 'missing');
        return datedPage(await c.repository.listCdkClaims(claimCode, tenant, cursor, limit + 1), limit, row => row.account_id);
    }
    const filterTenant = query.tenant_id ? text(query.tenant_id, 'tenant_id', 120, true) : null;
    requireValue(tenant === null || filterTenant === null || filterTenant === tenant,
        'permission_denied', '无法查询其他租户的兑换码。', 'forbidden');
    const status = query.status ? enumValue(query.status, statuses, 'status') : null;
    const createdFrom = filterDate(query.created_from, 'created_from'), createdTo = filterDate(query.created_to, 'created_to');
    const expiresFrom = filterDate(query.expires_from, 'expires_from'), expiresTo = filterDate(query.expires_to, 'expires_to');
    dateRange(createdFrom, createdTo);
    dateRange(expiresFrom, expiresTo);
    const batch = query.batch_id ? text(query.batch_id, 'batch_id', 120, true) : null;
    return datedPage(await c.repository.listCdk({tenant: tenant ?? filterTenant, batch, status,
        createdFrom, createdTo, expiresFrom, expiresTo, cursor, limit: limit + 1}), limit, row => row.id);
}

export async function writeCdk(c: AdminScope, { actor, body, tenant, operation }: AdminWriteRequest & { operation: Extract<AdminWriteOperation, { name: 'cdk' }> }) {
    const revoke = operation.revoke;
    if (revoke) {
        fields(body, []);
        const row = await c.repository.revokeCdk(revoke, tenant, actor.id);
        requireValue(row, 'not_found', '兑换码不存在或无权访问。', 'missing');
        return row;
    }

    fields(body, ['amount', 'max_uses', 'expires_at', 'tenant_id', 'quantity']);
    const amount = positive(body.amount);
    const maxUses = positive(body.max_uses || 1, 'max_uses', 10000);
    const target = tenant || text(body.tenant_id || '*', 'tenant_id', 120, true);
    const expires = body.expires_at ? new Date(body.expires_at as string) : null;
    requireValue(!expires || (Number.isFinite(expires.getTime()) && expires > new Date()),
        'invalid_expiry', '到期时间必须在未来。');
    const quantity = body.quantity === undefined ? 1 : positive(body.quantity, 'quantity', 100);
    const batch = body.quantity === undefined ? null : id('cdk_batch');
    const codes = Array.from({length: quantity}, () => ({
        id: id('cdk'),
        code: randomBytes(18).toString('hex'),
    }));
    const rows = await c.repository.createCdk(codes.map(row => ({
        id: row.id, tenant: target, hash: createHash('sha256').update(row.code).digest('hex'),
        amount, maxUses, expires, actor: actor.id, batch,
    })));
    if (batch !== null) {
        const plaintext = new Map(codes.map(row => [row.id, row.code]));
        return { id: batch, batch_id: batch, tenant_id: target, items: rows.map(row => ({...row, code: plaintext.get(row.id)})), mode: 'sandbox' };
    }
    const row = rows[0];
    return { id: row.id, tenant_id: row.tenant_id, amount: row.amount, max_uses: row.max_uses, expires_at: row.expires_at,
        code: codes[0].code, mode: 'sandbox' };
}

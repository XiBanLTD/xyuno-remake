import { fields, requireValue, text } from '../rules.js';
import { enumValue, id as newId, nonnegative } from '../product/values.js';
import { badgeColors, badgeIcons, managedBadge, type BadgeRepository } from '../ports/badges.js';
import type { AdminActor, AdminScope } from '../ports/product-operations-admin.js';
export const badgePermission = 'product.badge.manage';
/** A superadmin always may; another operator needs the permission granted to their identity (K10). */
export function mayManageBadges(actor: { role: string; permissions?: unknown; capabilities?: unknown }): boolean {
    return actor.role === 'superadmin' || [actor.permissions, actor.capabilities].some(grants => Array.isArray(grants) && grants.includes(badgePermission));
}
/** What a player may do with the badges they hold: see them and wear up to three. */
export class PlayerBadges {
    constructor(private readonly badges: BadgeRepository) { }
    async list(account: string) { return { items: await this.badges.held(account) }; }
    async wear(account: string, body: unknown) {
        fields(body, ['ids']);
        const ids = body.ids;
        requireValue(Array.isArray(ids) && ids.length <= 3 && new Set(ids).size === ids.length && ids.every(value => typeof value === 'string' && value.length > 0 && value.length <= 100),
            'invalid_badges', '最多可装配 3 枚不同的标签。');
        requireValue(await this.badges.wear(account, ids as string[]) === ids.length, 'badge_missing', '标签已变更，请刷新后重试。', 'conflict');
        return this.list(account);
    }
}
const badgeName = (value: unknown) => {
    requireValue(typeof value === 'string' && value.trim() === value && [...value].length >= 1 && [...value].length <= 12 && !/[\p{Cc}\p{Cf}]/u.test(value), 'invalid_name', '标签名称应为 1 至 12 字。');
    return value;
};
function requireManager(actor: AdminActor) { requireValue(mayManageBadges(actor), 'permission_denied', '没有管理徽章的权限。', 'forbidden'); }
function repository(c: AdminScope) { requireValue(c.badges, 'badges_unavailable', '徽章服务未配置。', 'unavailable'); return c.badges; }
/** The operator view: every badge the operator may see, with its holder count, and the target account when one is named. */
export async function readBadges(c: AdminScope, { actor, tenant, query }: { actor: AdminActor; tenant: string | null; query: Record<string, string | null | undefined> }) {
    requireManager(actor);
    const badges = repository(c), uid = query.account_id ? text(query.account_id, 'account_id', 160, true) : null;
    const target = uid ? await badges.target(uid, tenant, false) : undefined;
    requireValue(!uid || target, 'not_found', '未找到该账号。', 'missing');
    return { items: await badges.list(tenant, uid, target?.tenant_id ?? null), target: target ?? null };
}
/** Create, edit, delete, give and take back. Every call is one admin request: idempotent by its key, audited with its detail. */
export async function writeBadge(c: AdminScope, { actor, tenant, body }: { actor: AdminActor; tenant: string | null; body: unknown }) {
    requireManager(actor);
    const badges = repository(c);
    requireValue(body && typeof body === 'object' && !Array.isArray(body), 'invalid_request', '请求内容必须是 JSON 对象。');
    const action = enumValue((body as Record<string, unknown>).action, ['create', 'edit', 'delete', 'grant', 'revoke'] as const, 'action');
    const edit = action === 'create' || action === 'edit', person = action === 'grant' || action === 'revoke';
    fields(body, ['action', ...(action === 'create' ? [] : ['id', 'revision']), ...(edit ? ['name', 'icon', 'color'] : []), ...(person ? ['account_id'] : [])]);
    const target = person ? await badges.target(text(body.account_id, 'account_id', 160, true), tenant, true) : undefined;
    requireValue(!person || target, 'not_found', '未找到该账号。', 'missing');
    const audit = (resource: string, details: Record<string, unknown>, at: string | null) =>
        c.repository.auditDetailed([newId('op'), actor.id, at ?? '*', 'badge.' + action, resource, JSON.stringify({ action, actor_id: actor.id, ...details })]);
    if (action === 'create') {
        const name = badgeName(body.name), icon = enumValue(body.icon, badgeIcons, 'icon'), color = enumValue(body.color, badgeColors, 'color'), key = newId('badge');
        await badges.lockName(tenant, name);
        requireValue(!await badges.nameTaken(tenant, name, null), 'duplicate_badge', '该名称已存在。', 'conflict');
        await badges.insert({ id: key, tenant, name, icon, color, actor: actor.id });
        await audit(key, { badge_id: key, name, icon, color }, tenant);
        return { id: key, action, revision: 1 };
    }
    const key = text(body.id, 'id', 100, true);
    requireValue(key !== managedBadge, 'managed_badge', '请在创作者审核中管理此标记。');
    const row = await badges.lockBadge(key, tenant);
    requireValue(row && (!target || !row.tenant_id || row.tenant_id === target.tenant_id), 'not_found', '未找到该标签。', 'missing');
    requireValue(row.revision === nonnegative(body.revision, 'revision'), 'revision_conflict', '标签已更新，请重新读取。', 'conflict');
    if (action === 'edit') {
        const name = badgeName(body.name), icon = enumValue(body.icon, badgeIcons, 'icon'), color = enumValue(body.color, badgeColors, 'color');
        await badges.lockName(row.tenant_id, name);
        requireValue(!await badges.nameTaken(row.tenant_id, name, row.id), 'duplicate_badge', '该名称已存在。', 'conflict');
        await badges.update(row.id, name, icon, color);
        await audit(row.id, { badge_id: row.id, name, icon, color, was: { name: row.name, icon: row.icon, color: row.color } }, tenant);
        return { id: row.id, action, revision: row.revision + 1 };
    }
    if (action === 'delete') {
        await badges.remove(row.id);
        await audit(row.id, { badge_id: row.id, name: row.name }, tenant);
        return { id: row.id, action };
    }
    const changed = action === 'grant' ? await badges.grant(target!.id, row.id, actor.id) : await badges.revoke(target!.id, row.id);
    // A repeated give or take-back leaves the data as it is and adds no audit row: the first one already says who did it.
    if (changed) await audit(row.id, { badge_id: row.id, name: row.name, account_id: target!.id }, target!.tenant_id);
    return { id: row.id, action, account_id: target!.id, changed };
}

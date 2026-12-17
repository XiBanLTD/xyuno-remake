import { emailLockKey, loginEmail } from '../auth/email-address.js';
import { randomUUID } from 'node:crypto';
import type { ProductAccountsRepository, AccountRead, AccountWrite, AccountStatus, AccountFilters, AccountOrder, AccountPosition, AccountRiskSource } from '../ports/product-accounts.js';
const id = (prefix: string) => `${prefix}_${randomUUID()}`;
import { BusinessError, fields, requireValue, revision, text } from '../rules.js';
import { xiaohongshuError, normalizeXiaohongshu, } from '@xinyuzhou/contracts/beta-account';
const statusNames: Record<string, string> = {
    active: '正常',
    suspended: '已停用',
    deactivated: '已注销',
};
const sourceNames: Record<string, string> = { xiaohongshu: '小红书', invitation: '邀请码', admin: '后台创建' };
function filters(query: AccountRead['query'], tenant: unknown): {
    args: AccountFilters;
} {
    const status = query.status || '', search = text((query.q || '').trim(), '搜索内容', 200);
    requireValue(!status || status.split(',').every(value => Object.hasOwn(statusNames, value)), 'invalid_status', '账号状态不支持该值。');
    requireValue(!query.beta || query.beta.split(',').every(value => ['true','false'].includes(value)), 'invalid_beta', '内测标记无效。');
    const beta = new Set(query.beta ? query.beta.split(',') : []);
    const sources = query.sources || '';
    requireValue(!sources || sources.split(',').every(value => value === 'unknown' || Object.hasOwn(sourceNames,value)), 'invalid_filter','注册来源无效。');
    const missing = query.missing === 'true';
    return {
        args: [tenant, status, missing, search, beta.size === 1 ? beta.has('true') : null, sources],
    };
}
// CSV cells are quoted and formula-leading strings are neutralized for Excel.
const cell = (value: unknown) => '"' +
    String(value ?? '')
        .replace(/^[\s]*[=+@-]/, (match) => "'" + match)
        .replaceAll('"', '""') +
    '"';
const csvRow = (values: unknown[]) => values.map(cell).join(',');
function accountOrder(sort: string | null | undefined): AccountOrder {
    if (!sort) return { field: 'created_at', direction: 'desc' };
    const [field, direction, ...rest] = sort.split(':');
    requireValue(!rest.length && (field === 'name' || field === 'online_ms' || field === 'last_active_at' ||
        field === 'used_data_bytes' || field === 'is_beta' || field === 'product_status' || field === 'registration_source') &&
        (direction === 'asc' || direction === 'desc'), 'invalid_sort', '账号排序字段或方向无效。');
    return { field, direction };
}

function accountPosition(cursor: string, order: AccountOrder): AccountPosition | null {
    if (!cursor) return null;
    requireValue(cursor.length <= 16384, 'invalid_pagination', '分页标识过长。');
    let parts: unknown;
    try { parts = JSON.parse(Buffer.from(cursor, 'base64url').toString()); }
    catch { throw new BusinessError('invalid', 'invalid_pagination', '分页标识无效。'); }
    const legacy = order.field === 'created_at';
    requireValue(Array.isArray(parts) && (legacy ? parts.length === 2 :
        parts.length === 3 && parts[2] === order.field + ':' + order.direction), 'invalid_pagination', '分页标识与排序方式不匹配。');
    const [value, id] = parts;
    requireValue(typeof id === 'string' && id.length > 0 && id.length <= 120 && !id.includes('\0'), 'invalid_pagination', '分页标识无效。');
    const validValue = order.field === 'is_beta' ? value === 'true' || value === 'false'
        : ['name', 'product_status', 'registration_source'].includes(order.field) ? typeof value === 'string' && !value.includes('\0')
        : order.field === 'used_data_bytes' ? value === null || (typeof value === 'string' && /^\d+$/.test(value))
        : order.field === 'online_ms' ? typeof value === 'string' && /^\d{1,19}$/.test(value)
        : (value === null && order.field === 'last_active_at') || (typeof value === 'string' && Number.isFinite(Date.parse(value)));
    requireValue(validValue, 'invalid_pagination', '分页标识无效。');
    return { value, id };
}

export function redactAccountRiskSource<T>(value:T, role?:string):T {
    if(role==='superadmin'||!value||typeof value!=='object')return value;
    const redactAction=(action:unknown)=>{
        if(!action||typeof action!=='object')return action;
        const row=action as Record<string,unknown>,details=row.details;
        if(!details||typeof details!=='object'||Array.isArray(details))return action;
        const {risk_source,...ordinary}=details as Record<string,unknown>;
        return {...row,details:ordinary};
    };
    if(Array.isArray(value))return value.map(redactAction) as T;
    const row=value as Record<string,unknown>;
    return {...row,...(Array.isArray(row.actions)?{actions:row.actions.map(redactAction)}:{}),
        ...(row.detail&&typeof row.detail==='object'?{detail:redactAccountRiskSource(row.detail,role)}:{})} as T;
}
export async function betaAccountsRead(repository: ProductAccountsRepository, { operation, accountId, query, tenant, actor }: AccountRead) {
    const f = filters(query, tenant);
    if (operation === 'summary') {
        // Same tenant-scoped lookup as detail, without contact details, activity days or operation history.
        const { rows: [account], } = await repository.findAccount([accountId!, tenant]);
        requireValue(account, 'not_found', '账号不存在或无权访问。', 'missing');
        const display = account.display && typeof account.display === 'object' ? account.display as Record<string, unknown> : {};
        return { id: account.id, tenant_id: account.tenant_id, name: typeof display.name === 'string' ? display.name : null,
            product_status: account.product_status, is_beta: account.is_beta, registration_source: account.registration_source,
            created_at: account.created_at, last_active_at: account.last_active_at };
    }
    if (operation === 'detail') {
        const { rows: [account], } = await repository.findAccount([accountId!, tenant]);
        requireValue(account, 'not_found', '账号不存在或无权访问。', 'missing');
        const before = query.before || '';
        requireValue(!before ||
            (/^\d{4}-\d{2}-\d{2}$/.test(before) &&
                Number.isFinite(Date.parse(before))), 'invalid_date', '日期无效。');
        const { rows: days } = await repository.activityDays([account.id, before]);
        const { rows: actions } = await repository.recentOperations([account.id]);
        return {
            ...account,
            ...await repository.contactDetails(account.id),
            days: days.slice(0, 90),
            next_day: days.length > 90 ? days[89].day : null,
            actions: redactAccountRiskSource(actions,actor?.role),
            timezone: 'Asia/Shanghai',
        };
    }
    if (operation === 'export') {
        const { rows } = await repository.exportAccounts(f.args);
        requireValue(rows.length <= 100000, 'export_too_large', '结果超过十万条，请缩小筛选范围后导出。');
        return {
            filename: '芯宇宙账号.csv',
            csv: '\uFEFF' +
                [
                    csvRow([
                        '小红书号',
                        '账号昵称',
                        '账号ID',
                        '内测标记',
                        '状态',
                        '累计在线分钟',
                        '最近活跃',
                        '注册来源',
                        '注册时间',
                    ]),
                    ...rows.map((a) => csvRow([
                        a.xiaohongshu_id || '未填写',
                        a.display?.name || '未命名账号',
                        a.id,
                        a.is_beta ? '是' : '否',
                        statusNames[a.product_status],
                        Math.floor(a.online_ms / 60000),
                        a.last_active_at?.toISOString() || '',
                        sourceNames[a.registration_source] || '未填写',
                        a.created_at.toISOString(),
                    ])),
                ].join('\r\n') +
                '\r\n',
        };
    }
    const limit = Number(query.limit || 30);
    requireValue(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100, 'invalid_pagination', 'limit must be 1–100');
    const order = accountOrder(query.sort);
    const after = accountPosition(query.cursor || '', order);
    const requestedPage = query.page == null ? undefined : Number(query.page);
    requireValue(requestedPage === undefined || (!query.cursor && /^[1-9]\d*$/.test(query.page!) && Number.isSafeInteger(requestedPage)),
        'invalid_pagination', '页码须为正整数，且不能与游标同时使用。');
    const { rows: [counts] } = await repository.countAccounts(f.args);
    const currentPage = requestedPage === undefined ? undefined : Math.min(requestedPage,Math.max(1,Math.ceil(counts.total/limit)));
    const offset = currentPage === undefined ? 0 : (currentPage - 1) * limit;
    const { rows } = await repository.listAccounts(f.args, order, after, limit + 1, offset);
    const { rows: [online], } = await repository.countOnline([tenant]);
    const items = rows.slice(0, limit), last = items[items.length - 1];
    return {
        items: items.map(({ order_value, ...item }) => item),
        ...counts,
        ...(currentPage !== undefined && {page:currentPage}),
        ...online,
        next_cursor: rows.length > limit
            ? Buffer.from(JSON.stringify(query.sort ? [last.order_value, last.id, query.sort] : [last.sort_time, last.id])).toString('base64url')
            : null,
    };
}
async function record(repository: ProductAccountsRepository, actor: {
    id: string;
}, account: AccountStatus, action: string, details: unknown) {
    await repository.recordOperation([
        id('op'),
        actor.id,
        account.tenant_id,
        action,
        account.id,
        JSON.stringify(details),
    ]);
}
export async function changeAccountStatus(repository: ProductAccountsRepository, actor: {
    id: string;
}, account: AccountStatus, status: string, reason: string, riskSource?: AccountRiskSource) {
    await repository.setStatus([account.id, status, status === 'suspended' ? reason : '']);
    // Re-enabling also revokes restricted appeal cookies; no old browser
    // session can be promoted to a normal login by a status change.
    await repository.revokeSessions([
        account.id,
    ]);
    await repository.removeVisits([
        account.id,
    ]);
    await record(repository, actor, account, status === 'suspended' ? 'account_suspend' : 'account_enable', { from: account.product_status, to: status, reason, ...(riskSource?{risk_source:{...riskSource,account_id:account.id}}:{}) });
    return { id: account.id, product_status: status };
}
const profileFields = ['display_name', 'display_bio', 'display_avatar', 'email', 'phone', 'xiaohongshu_id', 'is_beta'];
async function editProfile(repository: ProductAccountsRepository, actor: AccountWrite['actor'], id: string, tenant: unknown, body: unknown) {
    if (body && typeof body === 'object' && 'xiaohongshu_id' in body && 'status' in body)
        throw new BusinessError('invalid', 'invalid_update', '资料和状态修改请分开操作。');
    fields(body, [...profileFields, 'revision', 'expected_beta']);
    const has = (key: string) => Object.hasOwn(body, key);
    const beta = has('is_beta'), editXhs = has('xiaohongshu_id'), versioned = has('revision');
    requireValue(beta === has('expected_beta') && (!beta || (typeof body.is_beta === 'boolean' && typeof body.expected_beta === 'boolean')),
        'invalid_beta', '请确认账号当前内测标记。');
    const display: Record<string, string> = {};
    if (has('display_name')) display.name = text(body.display_name, '显示名', 200, true).trim();
    if (has('display_bio')) display.bio = text(body.display_bio, '个人简介', 2000);
    if (has('display_avatar')) display.avatar = text(body.display_avatar, '头像', 300000);
    const email = has('email') ? loginEmail(body.email) : undefined;
    const phone = body.phone;
    if (has('phone')) requireValue(phone === null || (typeof phone === 'string' && /^[+]?[0-9]{7,15}$/.test(phone)),
        'invalid_phone', '请输入 7 至 15 位数字的联系电话，可带 + 国家区号。');
    const profile = Object.keys(display).length > 0 || email !== undefined || has('phone');
    requireValue((!profile || versioned) && (!versioned || profile || editXhs), 'revision_required', '修改资料需要当前版本。');
    let currentEmail: string | null = null;
    if (email !== undefined || (versioned && editXhs)) {
        const { rows: [scoped] } = await repository.findAccount([id, tenant]);
        requireValue(scoped, 'not_found', '账号不存在或无权访问。', 'missing');
    }
    if (email !== undefined) {
        currentEmail = (await repository.contactDetails(id)).email;
        requireValue(currentEmail, 'email_unbound', '该账号尚未设置邮箱登录。', 'conflict');
        // Registration, login and rename all acquire the address lock before the account lock.
        for (const key of [...new Set([emailLockKey(currentEmail), emailLockKey(email)])].sort())
            await repository.lockEmailAddress(key);
    }
    let xhs: string | null | undefined;
    if (editXhs) {
        if (body.xiaohongshu_id === null && versioned) xhs = null;
        else {
            requireValue(typeof body.xiaohongshu_id === 'string' && !xiaohongshuError(body.xiaohongshu_id),
                'invalid_xiaohongshu', xiaohongshuError(String(body.xiaohongshu_id)));
            xhs = normalizeXiaohongshu(body.xiaohongshu_id);
            await claimXiaohongshu(repository, xhs, versioned ? id : undefined);
        }
    }
    const { rows: [account] } = await repository.lockAccountForBackfill([id, tenant]);
    requireValue(account, 'not_found', '账号不存在或无权访问。', 'missing');
    if (beta) requireValue(account.product_status !== 'deactivated' && account.is_beta === body.expected_beta,
        'account_conflict', '账号状态已变化，请刷新。', 'conflict');
    requireValue(account.product_status !== 'deactivated', 'account_deactivated', '已注销账号不可修改。', 'conflict');
    if (versioned) revision(body, account.revision);
    else if (editXhs) requireValue(!account.xiaohongshu_id, 'already_recorded', '小红书号已填写，请刷新账号资料后修改。', 'conflict');
    const result: Record<string, unknown> = { id };
    if (email !== undefined && currentEmail && email !== currentEmail) {
        requireValue(!await repository.emailInUse(email), 'email_registered', '该邮箱已被使用。', 'conflict');
        await repository.renameEmail(id, currentEmail, email);
        result.email = email;
    }
    if (has('phone')) {
        await repository.setContactPhone(id, phone as string | null);
        result.phone = phone;
    }
    if (profile || editXhs) result.revision = await repository.updateProfile(id, display, xhs);
    if (display.name !== undefined) {
        result.display_name = display.name;
        await record(repository, actor, account, 'account_name_update', { name: display.name });
    }
    const changed = ['email', 'phone', 'display_bio', 'display_avatar'].filter(has);
    if (changed.length) await record(repository, actor, account, 'account_profile_update', { fields: changed });
    if (beta) {
        await repository.setBeta(id, body.is_beta as boolean);
        result.is_beta = body.is_beta;
        await record(repository, actor, account, 'account_beta_update', { from: account.is_beta, to: body.is_beta });
    }
    if (editXhs) {
        result.xiaohongshu_id = xhs;
        await record(repository, actor, account, account.xiaohongshu_id ? 'account_xiaohongshu_update' : 'account_xiaohongshu_backfill', { xiaohongshu_id: xhs });
    }
    return result;
}
export async function betaAccountsWrite(repository: ProductAccountsRepository, { actor, accountId, body, tenant, operation }: AccountWrite) {
    let riskSource: AccountRiskSource | undefined;
    if(body && typeof body==='object' && Object.hasOwn(body,'risk_source')) {
        const value=(body as Record<string,unknown>).risk_source;
        requireValue(operation==='patch'&&actor.role==='superadmin'&&actor.riskSourceVerified===true,'permission_denied','风险来源未通过服务端验证。','forbidden');
        fields(body,['status','expected_status','reason','risk_source']);
        requireValue(body.status==='suspended'&&body.expected_status==='active','invalid_risk_source','风险来源仅可用于停用正常账号。');
        fields(value,['risk_review_id','audit_record_id','tenant_id']);
        requireValue(['risk_review_id','audit_record_id','tenant_id'].every(key=>typeof value[key]==='string'&&value[key].length>0&&value[key].length<=160&&!value[key].includes('\0')),'invalid_risk_source','风险来源无效。');
        riskSource=value as AccountRiskSource;
    }
    if (operation === 'delete') {
        fields(body, ['expected_status']);
        requireValue(typeof body.expected_status === 'string' && Object.hasOwn(statusNames, body.expected_status),
            'invalid_status', '请确认待删除账号的当前状态。');
        const { rows: [account] } = await repository.lockAccount([accountId!, tenant]);
        requireValue(account, 'not_found', '账号不存在或无权访问。', 'missing');
        requireValue(account.product_status === body.expected_status, 'status_conflict', '账号状态已变化，请刷新后重试。', 'conflict');
        await repository.markDeleted(account.id);
        await repository.revokeSessions([account.id]);
        await repository.removeVisits([account.id]);
        await record(repository, actor, account, 'account_soft_delete', { from: account.product_status, to: 'deleted' });
        return { id: account.id, product_status: 'deleted' };
    }
    if (operation === 'batch-suspend') {
        fields(body, ['ids', 'reason']);
        requireValue(Array.isArray(body.ids) &&
            body.ids.length > 0 &&
            body.ids.length <= 200 &&
            body.ids.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 120), 'invalid_batch', '一次请选择 1–200 个账号，超过 200 个不会执行。');
        const reason = text(body.reason, '停用原因', 2000, true).trim();
        requireValue(reason, 'reason_required', '请填写停用原因。');
        const results = [];
        for (const accountId of [...new Set(body.ids)].sort()) {
            await repository.startAccountSavepoint([]);
            try {
                const { rows: [account], } = await repository.lockAccount([accountId, tenant]);
                if (!account || account.product_status !== 'active')
                    results.push({
                        id: accountId,
                        status: 'skipped',
                        reason: !account
                            ? '不存在或无权访问'
                            : account.product_status === 'deactivated'
                                ? '已注销'
                                : '已停用',
                    });
                else {
                    await changeAccountStatus(repository, actor, account, 'suspended', reason);
                    results.push({ id: accountId, status: 'succeeded' });
                }
                await repository.releaseAccountSavepoint([]);
            }
            catch {
                await repository.rollbackAccountSavepoint([]);
                await repository.releaseAccountSavepoint([]);
                results.push({
                    id: accountId,
                    status: 'skipped',
                    reason: '处理失败，请刷新后重试该账号',
                });
            }
        }
        return {
            succeeded: results.filter((x) => x.status === 'succeeded').length,
            skipped: results.filter((x) => x.status === 'skipped').length,
            results,
        };
    }
    if (body && typeof body === 'object' && profileFields.some(key => Object.hasOwn(body, key)))
        return editProfile(repository, actor, accountId!, tenant, body);
    fields(body, ['status', 'reason', 'expected_status', ...(riskSource?['risk_source']:[])]);
    const { rows: [account] } = await repository.lockAccount([accountId!, tenant]);
    requireValue(account, 'not_found', '账号不存在或无权访问。', 'missing');
    requireValue(!riskSource||riskSource.tenant_id===account.tenant_id,'invalid_risk_source','风险来源租户与账号不一致。','forbidden');
    requireValue(account.product_status !== 'deactivated', 'account_deactivated', '已注销账号不可修改或重新启用。', 'conflict');
    requireValue(typeof body.status === 'string' && ['active', 'suspended'].includes(body.status), 'invalid_status', '只允许停用或启用账号。');
    requireValue(!body.expected_status || account.product_status === body.expected_status, 'status_conflict', '账号状态已变化，请刷新后重试。', 'conflict');
    const reason = body.status === 'suspended'
        ? text(body.reason, '停用原因', 2000, true).trim()
        : '';
    requireValue(body.status !== 'suspended' || reason, 'reason_required', '请填写停用原因。');
    if (account.product_status === body.status)
        return {
            id: account.id,
            product_status: account.product_status,
            unchanged: true,
        };
    return changeAccountStatus(repository, actor, account, body.status, reason, riskSource);
}
export async function recordActivity(repository: ProductAccountsRepository, account: {
    id: string;
}, body: unknown, now = Date.now()) {
    const { rows: [owner], } = await repository.shareAccountStatus([account.id]);
    requireValue(owner?.product_status === 'active', 'account_unavailable', '账号已停用，不能记录活动。', 'forbidden');
    fields(body, ['visit_id', 'sequence', 'active_ms', 'active']);
    requireValue(typeof body.visit_id === 'string' &&
        /^[a-zA-Z0-9-]{8,80}$/.test(body.visit_id) &&
        typeof body.sequence === 'number' && Number.isSafeInteger(body.sequence) &&
        body.sequence >= 0 &&
        typeof body.active_ms === 'number' && Number.isSafeInteger(body.active_ms) &&
        body.active_ms >= 0 &&
        body.active_ms <= 120000 &&
        typeof body.active === 'boolean', 'invalid_activity', '活动记录无效。');
    await repository.ensureActivity([account.id]);
    const { rows: [usage], } = await repository.lockActivity([account.id]);
    // Bound abandoned tabs and refresh spam; a gap over two minutes always
    // establishes a new baseline, so expired visit rows are safe to discard.
    await repository.removeExpiredVisits([account.id, new Date(now - 120000)]);
    const { rows: [visit], } = await repository.findVisit([account.id, body.visit_id]);
    if (!visit) {
        const { rows: [count], } = await repository.countVisits([account.id]);
        requireValue(count.n < 32, 'activity_rate_limited', '活动上报过于频繁。', 'rate_limited');
    }
    if (visit && body.sequence <= Number(visit.sequence))
        return { recorded_ms: 0 };
    const gap = visit ? now - Number(visit.last_seen_at) : 0;
    // A new/restarted page establishes a baseline; gaps >2 minutes add no time.
    const credit = visit && gap > 0 && gap <= 120000
        ? Math.max(0, Math.min(body.active_ms, gap, usage.accounted_until ? now - Number(usage.accounted_until) : gap))
        : 0;
    let start = now - credit, added = 0;
    // Split at China midnight, with a durable account/day cap shared by all tabs.
    while (start < now) {
        const shifted = new Date(start + 8 * 3600000), day = shifted.toISOString().slice(0, 10);
        const end = Math.min(now, Date.parse(day + 'T00:00:00Z') + 86400000 - 8 * 3600000), amount = Math.floor(end - start);
        const { rows: [previous], } = await repository.dayActivity([account.id, day]);
        const accepted = Math.min(amount, 57600000 - Number(previous?.active_ms || 0));
        await repository.addDayActivity([account.id, day, accepted]);
        added += accepted;
        start = end;
    }
    await repository.updateActivity([account.id, added, credit > 0, new Date(now), body.active || credit > 0]);
    await repository.upsertVisit([account.id, body.visit_id, body.sequence, new Date(now)]);
    return { recorded_ms: added };
}
async function claimXiaohongshu(repository: ProductAccountsRepository, value: string, ownId?: string) {
    await repository.lockXiaohongshu(value);
    const owner = await repository.findXiaohongshu(value);
    if (!owner || owner.id === ownId)
        return;
    const status = owner.product_status;
    throw new BusinessError('conflict', status === 'suspended' ? 'xiaohongshu_suspended' : status === 'deactivated' ? 'xiaohongshu_deactivated' : 'xiaohongshu_registered', status === 'suspended' ? '该小红书号已被停用，不能再次注册，请联系客服申诉。' : status === 'deactivated' ? '该小红书号关联账号已注销，不可再次注册。' : '该小红书号已注册，请直接登录；如有疑问请联系客服。');
}
export class ProductAccountsService {
    constructor(private readonly repository: ProductAccountsRepository) { }
    read(input: AccountRead) { return betaAccountsRead(this.repository, input); }
    write(input: AccountWrite) { return betaAccountsWrite(this.repository, input); }
    change(actor: {
        id: string;
    }, account: AccountStatus, status: string, reason: string) { return changeAccountStatus(this.repository, actor, account, status, reason); }
    activity(account: {
        id: string;
    }, body: unknown, now?: number) { return recordActivity(this.repository, account, body, now); }
}

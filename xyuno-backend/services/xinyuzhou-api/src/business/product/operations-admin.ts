import {handleCreditOrder,legacyCreditReceipt,mayGrantAccountCredit} from './account-credit-grant.js';
import {billingSelection} from '../billing/list-order.js';
import {operationFilters,selected} from './operation-filters.js';
import { executionFields, usageFields, orderedPage } from '../billing/list-order.js';
import {operationSortFields} from '@xinyuzhou/contracts/operation-sort';
import {readListSort,sortedPage,sortCursor} from '../list-sort.js';
import type { ListSort } from '../ports/list-sort.js';
import { billingDay, readStatistics } from './data-statistics.js';
import { measureContent, PageContentSizes, MeasuredSizePage, needsAssetMeasurement, type SizeSource } from './content-size.js';
import type { WorkContent } from '../ports/works.js';
import { validateCaseDecision } from './case-decision-input.js';
import { readBadges, writeBadge } from '../badges/service.js';
import { readBindings, writeBinding } from '../prompts/bindings.js';
import { readLabelPrompts, writeLabelPrompts } from '../guardrail/label-prompts.js';
import { preparePromptTest, readPromptTest, startPromptTest } from '../prompts/tests.js';
import { createHash } from 'node:crypto';
import { ticketMessagePaging, ticketMessages } from './ticket-messages.js';
import { fields, text, requireValue, BusinessError, methodNotAllowed } from '../rules.js';
import { id, bool, enumValue, positive, nonnegative, pagination, page, json } from './values.js';
import { readCdk, writeCdk } from './cdk-admin.js';
import { validateCardBudget } from '../works/service.js';
import { imageIds } from '../assets/images.js';
import { adminResourceKinds, type AdminBillingAccount, type AdminActor, type AdminResource, type AdminOwned, type AdminScope, type AdminAsset, type AdminPreview, type AdminResult, type AdminHandleRequest, type AdminReadRequest, type AdminWriteRequest, type AdminUnitOfWork } from '../ports/product-operations-admin.js';
function required<T>(value: T | undefined): T { requireValue(value, 'not_found', '内容不存在或无权访问。', 'missing'); return value; }
/** The detail record of a creator revenue request or decision, written with the request's own audit. */
const creatorAudit = (c: AdminScope, actor: AdminActor) => (action: string, resource: string, details: Record<string, unknown>, at: string | null) =>
    c.repository.auditDetailed([id('op'), actor.id, at ?? '*', action, resource, JSON.stringify({ actor_id: actor.id, ...details })]);
export function operator(actor: AdminActor) {
    requireValue(actor &&
        ['superadmin', 'admin', 'dealer'].includes(actor.role) &&
        typeof actor.id === 'string', 'permission_denied', '需要运营权限。', 'forbidden');
    if (actor.role !== 'superadmin')
        requireValue(typeof actor.tenant_id === 'string' && actor.tenant_id, 'tenant_required', '运营账号缺少租户范围。', 'forbidden');
    return actor.role === 'superadmin' ? null : actor.tenant_id!;
}
/**
 * Default ticket list cursor: `[unread group read as of the first page, created_at, id, as-of microseconds]`. Cursors issued before
 * Q12 have three elements and no as-of time; they continue by the current read state, as they always did.
 */
function ticketCursor(value: string): [
    boolean,
    string,
    string,
    string | null
] | null {
    if (!value)
        return null;
    let tuple: unknown;
    try {
        tuple = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    }
    catch { /* Reject malformed cursors below. */ }
    requireValue(Array.isArray(tuple) && (tuple.length === 3 || tuple.length === 4) && typeof tuple[0] === 'boolean'
        && typeof tuple[1] === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(tuple[1])
        && Number.isFinite(Date.parse(tuple[1])) && new Date(tuple[1]).toISOString().slice(0, 19) === tuple[1].slice(0, 19)
        && typeof tuple[2] === 'string' && tuple[2].length > 0 && tuple[2].length <= 120
        && (tuple.length === 3 || (typeof tuple[3] === 'string' && /^\d{1,18}$/.test(tuple[3]))), 'invalid_pagination', '工单分页游标无效，请刷新列表。');
    return [tuple[0], tuple[1], tuple[2], tuple[3] ?? null];
}
export class ProductAdminOperations {
    constructor(private readonly unit: AdminUnitOfWork) { }
    async adminHandle({ actor, method, path, query: suppliedQuery, body = {}, requestId, expectedCaseAttempt, replayOnly, route }: AdminHandleRequest) {
        const tenant = operator(actor), query = suppliedQuery, action = route.action;
        if (route.prices) requireValue(actor.role === 'superadmin', 'permission_denied', '仅超级管理员可以管理模型价格。', 'forbidden');
        if (action.kind === 'audit-links') {
            requireValue(actor.role === 'superadmin', 'permission_denied', '仅超级管理员可以查询安全审计关联。', 'forbidden');
            fields(body, ['bailian_request_ids']);
            requireValue(Array.isArray(body.bailian_request_ids) && body.bailian_request_ids.length > 0 && body.bailian_request_ids.length <= 100
                && body.bailian_request_ids.every(value => typeof value === 'string' && value.length > 0 && value.length <= 512 && !value.includes('\0')),
                'invalid_request_ids', '每次需要 1 到 100 个有效的百炼请求 ID。');
        }
        const request = { actor, method, path, body, query, tenant, expectedCaseAttempt, requestId };
        return this.unit.transaction(async (c) => {
            if (action.kind === 'audit-links') return { items: await c.repository.securityAuditLinks((body as {bailian_request_ids:string[]}).bailian_request_ids) };
            if (action.kind === 'credit-receipt')
                return legacyCreditReceipt(c,actor,tenant,action.account,action.operation,query.check_reuse==='1');
            if (action.kind === 'credit-order')
                return handleCreditOrder(c,actor,tenant,body,action.receipt);
            if (action.kind === 'read') {
                const result = await this.adminRead(c, { ...request, operation: action.operation });
                if (action.dashboard && actor.role === 'superadmin' && query.tenant_id)
                    await c.repository.auditDetailed([id('op'), actor.id, query.tenant_id, method + ' ' + path, query.tenant_id, JSON.stringify({ cross_tenant: true })]);
                return result;
            }
            requireValue(typeof requestId === 'string' &&
                /^[a-zA-Z0-9_.:-]{8,160}$/.test(requestId), 'idempotency_key_required', '写操作需要Idempotency-Key。');
            await c.repository.lockOperator([
                'product-admin:' + actor.id,
            ]);
            const hash = this.unit.fingerprint({
                method,
                path,
                body,
                tenant,
                role: actor.role,
            });
            const replay = (await c.repository.replay([actor.id, requestId])).rows[0];
            if (replay) {
                requireValue(replay.fingerprint === hash, 'idempotency_conflict', '相同请求ID用于不同操作。', 'conflict');
                return replayOnly ? {found:true, result:replay.result} : replay.result;
            }
            if (replayOnly) return {found:false};
            const result:AdminResult = await this.adminWrite(c, { ...request, operation: action.operation });
            // Withdrawal records its publication and reason in the shared helper,
            // including withdrawals triggered by report resolution.
            if (action.audited)
                await c.repository.audit([
                    id('op'),
                    actor.id,
                    tenant || (action.operation.name === 'cdk' && typeof result.tenant_id === 'string' ? result.tenant_id : '*'),
                    method + ' ' + path,
                    result.id || '',
                ]);
            await c.repository.saveReplay([actor.id, requestId, hash, json(result)]);
            return result;
        }, {readOnlySnapshot:action.kind === 'audit-links' || action.kind === 'read' && (action.snapshot === 'always'
            || (action.snapshot === 'paged-accounts' && query.page != null)
            || (action.snapshot === 'sized-works' && needsAssetMeasurement(query.sort?.split(':')[0])))});
    }
    async adminOwned<R extends AdminResource>(c: AdminScope, actor: AdminActor, resourceKind: R, resource: string, lock = true): Promise<AdminOwned<R>> {
        requireValue(adminResourceKinds.includes(resourceKind), 'invalid_resource', '不支持的运营资源。');
        const tenant = operator(actor);
        return required((await c.repository.owned([resource, tenant], resourceKind, lock)).rows[0]);
    }
    // Review previews use the existing review list/detail response.  Sign only
    // assets that are present in the immutable review snapshot and have an
    // exact publication reference for that review; never expose a bare asset
    // lookup to an operator.
    async reviewAssets(c: AdminScope, review: AdminPreview, authorizedAssets?:AdminAsset[]) {
        const storage = c.assets?.storage;
        if (!storage || !review?.id || !review.account_id)
            return {};
        const ids = new Set(imageIds(review.snapshot?.content || {}).filter((assetId) => /^asset_[a-f0-9-]{36}$/i.test(assetId)));
        if (!ids.size)
            return {};
        const rows = authorizedAssets ? authorizedAssets.filter(asset => ids.has(asset.id)) :
            (await c.repository.reviewAssets([[...ids], review.account_id, review.id])).rows;
        const result: Record<string, unknown> = {};
        await Promise.all(rows.map(async (asset) => {
            try {
                result[asset.id] = {
                    id: asset.id,
                    width: asset.width,
                    height: asset.height,
                    url: await storage.sign(asset.object_key),
                    expires_at: Math.floor(Date.now() / 1000) + 300,
                };
            }
            catch {
                // A missing/temporarily unavailable object remains a normal preview
                // placeholder; it must not make the review queue unavailable.
            }
        }));
        return result;
    }
    private async measureWorks(c:AdminScope, rows: {id:string;account_id?:string;[key:string]:unknown}[], source:SizeSource, preview=true) {
        const byResource=new Map<string, (AdminAsset & {bytes:number})[]>();
        if(rows.length) {
            const assets=await c.repository.contentAssets(rows.map(r=>({id:r.id,account_id:r.account_id!})));
            for(const asset of assets) {
                const list=byResource.get(asset.resource_id) ?? [];
                list.push(asset);
                byResource.set(asset.resource_id,list);
            }
        }
        const now=new Date().toISOString();
        const totals=new PageContentSizes();
        await Promise.all(rows.map(async row => {
            const content=(source==='publication' ? row.content : (row.snapshot as {content?:WorkContent})?.content) as WorkContent | undefined;
            const assets=byResource.get(row.id) ?? [];
            row.size_summary=measureContent(content ?? {}, String(row.structured_bytes), assets,
                source==='publication'?row.revision:row.source_revision,source,now,totals);
            if(!preview) return;
            delete row.structured_bytes;
            row.review_assets=await this.reviewAssets(c,{id:row.id,account_id:row.account_id,snapshot:{content}},assets);
        }));
        return totals.summary();
    }
    private async workPage<T extends {id:string;account_id?:string;sort_value?:string|null;[key:string]:unknown}>(c:AdminScope,
        source:SizeSource, cursor:string, limit:number, order:ListSort|undefined,
        load:(after:string,take:number,sort?:ListSort)=>Promise<{rows:T[]}>) {
        if(!order || !needsAssetMeasurement(order.field)) return sortedPage((await load(cursor,limit+1,order)).rows,limit,order);
        const ranked=new MeasuredSizePage<T>(order,limit);
        let after='';
        for(;;) {
            const {rows}=await load(after,100);
            await this.measureWorks(c,rows,source,false);
            for(const row of rows) ranked.add(row.id,row.size_summary as Record<string,unknown>,row);
            ranked.finishBatch();
            if(rows.length<100) break;
            after=rows[rows.length-1].id;
        }
        return ranked.page();
    }
    async adminRead(c: AdminScope, request: AdminReadRequest): Promise<AdminResult> {
        const { actor, path, query, tenant, operation } = request;
        if (operation.name === 'cdk') return readCdk(c, { ...request, operation });
        if (operation.name === 'ticket-events') {
            const after=query.after_seq===undefined || query.after_seq===null ? null : Number(query.after_seq);
            requireValue(after===null || (Number.isSafeInteger(after) && after>=0),'invalid_pagination','无效消息游标。');
            return {...await c.repository.supportEvents(tenant,after),scope:{tenant_id:tenant,access:'tickets'}};
        }
        if (operation.name === 'ticket-receipt') {
            const ticketId = operation.ticket;
            const requestId = query.request_id;
            requireValue(typeof requestId === 'string' && /^[a-zA-Z0-9_.:-]{8,160}$/.test(requestId),
                'idempotency_key_required', '查询回执需要原请求ID。');
            requireValue(typeof query.text_sha256 === 'string' && /^[a-f0-9]{64}$/.test(query.text_sha256),
                'invalid_field', '查询回执需要原回复内容的SHA256指纹。');
            await this.adminOwned(c, actor, 'tickets', ticketId);
            const replay = (await c.repository.replay([actor.id, requestId])).rows[0];
            if (!replay) return {found:false};
            requireValue(typeof replay.result.text === 'string' && createHash('sha256').update(replay.result.text).digest('hex') === query.text_sha256,
                'idempotency_conflict', '相同请求ID用于不同操作。', 'conflict');
            const hash = this.unit.fingerprint({method:'POST',path:`/tickets/${ticketId}/messages`,
                body:{text:replay.result.text},tenant,role:actor.role});
            requireValue(replay.fingerprint === hash, 'idempotency_conflict', '相同请求ID用于不同操作。', 'conflict');
            return {found:true,result:replay.result};
        }
        if (operation.name === 'statistics') return readStatistics(c,{actor,path,query,tenant,operation});
        const filters = operationFilters(operation.resource,query);
        const cursor = filters.cursor;
        const {limit} = pagination({get:key => key === 'cursor' ? (query.sort || query.ledger_sort ? null : cursor) : query[key] ?? null});
        const order = Object.hasOwn(operationSortFields,operation.sortScope)
            ? readListSort(operation.sortScope,query.sort,cursor,operationSortFields[operation.sortScope]) : undefined;
        if (operation.name === 'dashboard-settings') return c.related.dashboardSettings(actor);
        if (operation.name === 'dashboard')
            return c.related.dashboardRead({ actor, query, tenant });
        if (operation.name === 'publication-stats')
            return this.publicationStats(c, actor, operation.publication);
        if (operation.name === 'publications') {
            const status = query.statuses != null ? filters.status || 'published,withdrawn'
                : enumValue(query.status || 'published', ['published', 'withdrawn'], 'status');
            const search = text((query.q || '').trim(), 'q', 200);
            const result=await this.workPage(c,'publication',cursor,limit,order,(after,take,sort)=>
                c.repository.publications([tenant,operation.publication || '',sort ? '' : after,status,search,take],sort,filters.facets.age_rating));
            const size_summary=await this.measureWorks(c,result.items,'publication');
            const items = result.items.map(p => ({
                ...p, publication_id: p.id, publication_revision: p.revision,
                snapshot: { kind: p.kind, name: p.name, content: p.content }, source_revision: p.revision,
                status: p.moderation_status === 'taken_down' ? 'withdrawn' : p.visibility !== 'private' ? 'published' : 'private',
                requested_visibility: p.visibility,
            }));
            if (operation.publication) {
                requireValue(items.length, 'not_found', '作品不存在或无权访问。', 'missing');
                return items[0];
            }
            return {...result,items,size_summary,next_cursor:filters.next(result.next_cursor)};
        }
        if (operation.name === 'model-usage') {
            requireValue(!query.model_version,'unsupported_filter','历史执行未记录模型版本，不能按模型版本筛选。');
            const requestedTenant = text(query.tenant_id || '', 'tenant_id', 120);
            requireValue(!tenant || !requestedTenant || requestedTenant === tenant, 'permission_denied', '只能查看本租户用量。', 'forbidden');
            const detail = operation.detail;
            const entry = detail ? text(query.usage_id, 'usage_id', 19, true) : '';
            const order = !detail ? readListSort('model-usage',query.sort,cursor,usageFields) : undefined;
            for (const value of [entry, order ? '' : cursor].filter(Boolean))
                requireValue(/^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n, 'invalid_pagination', '流水标识无效。');
            await c.requireBilling();
            const dateFrom = billingDay(query.date_from), dateTo = billingDay(query.date_to);
            requireValue(!dateFrom || !dateTo || dateFrom <= dateTo, 'invalid_date', '开始日期不能晚于结束日期。');
            const result = await c.repository.modelUsage({
                pricingRef:text(query.pricing_ref||'','pricing_ref',240),priceRevision:text(query.price_revision||'','price_revision',40),
                userName: text((query.user_name || '').trim(), 'user_name', 200),
                order, dateFrom, dateTo, request: text(query.request_id || '', 'request_id', 180),
                channel: billingSelection(query.channel,'channel'),
                status: billingSelection(query.status,'status'),
                tenant: tenant || requestedTenant || null, user: text(query.user_id || '', 'user_id', 180),
                model: text(query.model || '', 'model', 200), cursor, entry, limit: detail ? 1 : limit + 1,
            });
            return detail ? required(result.rows[0]) : order ? orderedPage(result.rows,limit,order) : page(result.rows, limit);
        }
        if (operation.name === 'billing') {
            const account = await required((await c.repository.billingAccount([text(query.account_id, 'account_id', 120, true), tenant])).rows[0]);
            const billing = await c.requireBilling();
            const executionCursor = query.execution_cursor || '';
            const order = readListSort('wallet-executions',query.execution_sort,executionCursor,executionFields);
            if (!order) text(executionCursor,'execution_cursor',180);
            requireValue(account.upstream_user_id, 'billing_unavailable', '该账号尚未绑定计费资源。', 'conflict');
            const wallet = await billing.wallet(account, {});
            const ledger = await billing.entries(account, {
                limit,
                entryId: query.ledger_entry_id ?? undefined,
                kinds: query.ledger_entry_id != null ? query.ledger_kinds ?? undefined : query.ledger_kinds || undefined,
                sort: query.ledger_entry_id != null ? query.ledger_sort ?? undefined : query.ledger_sort || undefined,
                cursor: query.ledger_entry_id != null ? query.cursor ?? undefined : cursor || undefined,
            });
            const rows = (await c.repository.executions([
                account.tenant_id,
                account.upstream_user_id,
                executionCursor,
                limit + 1,
            ],order,billingSelection(query.execution_status,'status'),billingSelection(query.execution_channel,'channel'))).rows;
            return {
                account: {
                    id: account.id,
                    tenant_id: account.tenant_id,
                    upstream_user_id: account.upstream_user_id,
                    display: account.display,
                },
                can_grant:mayGrantAccountCredit(actor) && account.product_status==='active',
                wallet,
                ledger,
                executions: order ? orderedPage(rows,limit,order) : page(rows, limit),
            };
        }
        if (operation.name === 'invite-policy-records') {
            const filter = text(query.tenant_id || '', 'tenant_id', 120);
            requireValue(!tenant || !filter || filter === tenant, 'permission_denied', '只能查看本租户邀请规则。', 'forbidden');
            const enabled=selected(query.enabled || 'all',['true','false'],'enabled');
            const { rows, total, hasOwnRule } = await c.repository.invitePolicyRecords(tenant, tenant ? '' : filter, cursor, limit + 1,order,enabled);
            const items = rows.slice(0, limit);
            const last=items.at(-1);
            const next=rows.length>limit && last ? order ? sortCursor(order,last.sort_value!,last.tenant_id) : last.tenant_id : null;
            return { items:items.map(({sort_value,...row})=>row), total, next_cursor:next, managed_tenant:tenant, has_own_rule:hasOwnRule };
        }
        if (operation.name === 'invite-policy') {
            const targetTenant = tenant || text(query.tenant_id || '*', 'tenant_id', 120, true);
            requireValue(!tenant || !query.tenant_id || query.tenant_id === tenant, 'permission_denied', '只能查看本租户邀请规则。', 'forbidden');
            return c.related.invitePolicy(targetTenant);
        }
        if (operation.name === 'prices') {
            requireValue(actor.role === 'superadmin', 'permission_denied', '仅超级管理员可以查看模型价格设置。', 'forbidden');
            const prices = await (await c.requireBilling()).prices({});
            const {rows: routes} = await c.repository.billingRoutes(tenant);
            const distribution = c.modelDistribution ? await c.modelDistribution() : undefined;
            const result = {...prices, routes, ...(distribution ? {distribution} : {})};
            return c.modelSignals ? priceModelSignals(result, await c.modelSignals()) : result;
        }
        if (operation.name === 'purpose-prices' || operation.name === 'benefits') {
            requireValue(actor.role === 'superadmin', 'permission_denied', '仅超级管理员可以查看用途价格与权益设置。', 'forbidden');
            const wallets = (await c.requireBilling()).wallets;
            return operation.name === 'benefits' ? wallets.readBenefits() : wallets.readPurposePrices();
        }
        if (operation.name === 'payment-offers') {
            requireValue(actor.role === 'superadmin', 'permission_denied', '仅超级管理员可以查看支付商品。', 'forbidden');
            requireValue(c.payments, 'payment_unavailable', '支付服务未配置。', 'unavailable');
            return c.payments.offers(null);
        }
        if (operation.name === 'badges') return readBadges(c, { actor, tenant, query });
        if (operation.name === 'prompt-bindings') return readBindings(c, { actor, tenant });
        if (operation.name === 'guardrail-label-prompts') return readLabelPrompts(c, { actor });
        if (operation.name === 'prompt-tests') return readPromptTest(c, { actor, query });
        if (operation.name === 'notices') {
            requireValue(c.notices, 'notices_unavailable', '系统通知服务未配置。', 'unavailable');
            return c.notices.options(actor, tenant, query) as Promise<AdminResult>;
        }
        if (operation.name === 'creator-revenue') {
            requireValue(c.creators, 'creators_unavailable', '创作者分成服务未配置。', 'unavailable');
            return c.creators.read(actor, tenant, query) as Promise<AdminResult>;
        }
        if (operation.name === 'tickets') {
            const after = order ? null : ticketCursor(cursor);
            const status = query.statuses != null ? filters.status : text(query.status || '', 'status', 30);
            const requestedTenant = text(query.tenant_id || '', 'tenant_id', 160);
            requireValue(!tenant || !requestedTenant || tenant === requestedTenant, 'permission_denied', '只能查看本租户工单。', 'forbidden');
            const listed = (await c.repository.tickets([tenant || requestedTenant || null, limit + 1, after?.[0] ?? null, after?.[1] ?? null, after?.[2] ?? null, status, after?.[3] ?? null],order,filters.facets.is_read)).rows;
            if (order) {
                const result=sortedPage(listed,limit,order);
                return {...result,next_cursor:filters.next(result.next_cursor),items:result.items.map(({cursor_created_at,cursor_read,cursor_as_of,...row})=>row)};
            }
            const items = listed.slice(0, limit), last = items.at(-1);
            // Store the original ordering tuple, not a lookup of a ticket whose read state may change before the next
            // page. The read group is the one as of the first page (Q12), not the ticket's current state. Keep PG microseconds.
            const next = listed.length > limit
                ? Buffer.from(JSON.stringify([last!.cursor_read, last!.cursor_created_at, last!.id, last!.cursor_as_of])).toString('base64url') : null;
            return { items: items.map(({ cursor_created_at, cursor_read, cursor_as_of, ...item }) => item), next_cursor: filters.next(next) };
        }
        if (operation.name === 'ticket-asset') {
            const ticket = await this.adminOwned(c, actor, 'tickets', operation.ticket);
            const asset = await required((await c.repository.ticketAsset([operation.asset, ticket.id])).rows[0]);
            requireValue(c.assets?.storage, 'assets_unavailable', '图片存储未配置。', 'unavailable');
            return {
                id: asset.id,
                url: await c.assets.storage.sign(asset.object_key),
                expires_at: Math.floor(Date.now() / 1000) + 300,
            };
        }
        if (operation.name === 'overview') {
            const result: Record<string, unknown> = {};
            for (const resourceKind of adminResourceKinds)
                result[resourceKind] = (await c.repository.countResources([tenant], resourceKind)).rows[0].n;
            result.pending = await c.repository.pendingOperations(tenant);
            result.capabilities = c.related.capabilities();
            return result;
        }
        if (operation.name === 'resource') {
            const resourceKind = operation.kind;
            if (operation.id) {
                const messagePaging = resourceKind === 'tickets' ? ticketMessagePaging(query.message_limit, query.message_cursor) : undefined;
                // Q10: a ticket detail read takes no row lock; marking it read is one conditional UPDATE that only touches an unread row.
                const item = await this.adminOwned(c, actor, resourceKind, operation.id, resourceKind !== 'tickets');
                if (resourceKind === 'tickets') {
                    await c.repository.markTicketRead([item.id]);
                    item.operator_read_at ||= new Date().toISOString();
                    item.is_read = true;
                }
                if (resourceKind === 'reviews') {
                    await this.measureWorks(c,[item],'review_snapshot');
                }
                if (messagePaging)
                    Object.assign(item, await ticketMessages(c.repository, item.id, messagePaging));
                return item;
            }
            const status = query.statuses != null ? filters.status : text(query.status || '', 'status', 30);
            const search = resourceKind === 'reviews' ? text((query.q || '').trim(), 'q', 200) : '';
            const load=(after:string,take:number,sort?:ListSort)=>c.repository.listResources([tenant,after,status,take,
                ...(resourceKind==='reviews' ? [search,filters.visibility] : resourceKind==='reports' ? [filters.facets.target_type || ''] : [])],resourceKind,sort);
            const result=resourceKind==='reviews' ? await this.workPage(c,'review_snapshot',cursor,limit,order,load)
                : sortedPage((await load(cursor,limit+1,order)).rows,limit,order);
            return {...result,next_cursor:filters.next(result.next_cursor),
                ...(resourceKind==='reviews' && {size_summary:await this.measureWorks(c,result.items,'review_snapshot')})};
        }
        if (operation.name === 'accounts')
            return c.related.accountsRead({ actor, parts: operation.parts, query, tenant });
        // Q13/D3 (T16-1, T16-4): a read path no operation owns is 404, after the list validation above, like an unmatched write.
        if (operation.name === 'unmatched') throw new BusinessError('missing', 'not_found', '运营接口不存在。');
        const resourceKind = operation.name;
        const result=sortedPage((await c.repository.activitiesOrCatalog([tenant,cursor,limit+1],resourceKind,order,filters.facets)).rows,limit,order);
        return {...result,next_cursor:filters.next(result.next_cursor)};
    }
    async publicationStats(c: AdminScope, actor: AdminActor, publicationId: string) {
        const scope = operator(actor);
        const publication = (await c.repository.publicationStats([publicationId, scope])).rows[0];
        requireValue(publication, 'not_found', '作品不存在或不在当前运营范围内。', 'missing');
        return {
            publication_id: publication.id,
            conversation_turns: Number(publication.conversation_turns || 0),
            likes: Number(publication.likes || 0),
            collections: Number(publication.collections || 0),
            heat: Number(publication.heat),
            refreshed_at: new Date().toISOString(),
        };
    }
    async adminWrite(c: AdminScope, request: AdminWriteRequest): Promise<AdminResult> {
        const { actor, path, body, tenant, method, expectedCaseAttempt, operation } = request;
        if (operation.name === 'cdk') return writeCdk(c, { ...request, operation });
        if (operation.name === 'dashboard-settings') {
            if (method !== 'PATCH') methodNotAllowed(['PATCH'], '修改数据更新间隔需要 PATCH。');
            fields(body, ['interval_minutes', 'revision']);
            return c.related.changeDashboardSettings(actor, body);
        }
        if (operation.name === 'dashboard-push-weights')
            return c.related.dashboardWrite({ actor, tenant, path, body });
        if (operation.name === 'publication-takedown') {
            if (method !== 'POST') methodNotAllowed(['POST'], '下架操作需要 POST。');
            fields(body, ['revision', 'reason']);
            nonnegative(body.revision, 'revision');
            // Q13/D3 (T16-3): a blank reason is answered first with reason_required; the length and type check follows.
            if (typeof body.reason === 'string') requireValue(body.reason.trim(), 'reason_required', '请填写下架原因。');
            const reason = text(body.reason, 'reason', 2000, true).trim();
            return this.takedownPublication(c, actor, operation.publication, reason, body.revision);
        }
        if (operation.name === 'invite-policy') {
            fields(body, [
                'tenant_id',
                'bind_reward',
                'conversation_reward',
                'enabled',
            ]);
            requireValue(!tenant || !body.tenant_id || body.tenant_id === tenant, 'permission_denied', '只能配置本租户邀请规则。', 'forbidden');
            const targetTenant = tenant || text(body.tenant_id || '*', 'tenant_id', 120, true);
            const bindReward = nonnegative(body.bind_reward ?? 0, 'bind_reward');
            const conversationReward = nonnegative(body.conversation_reward ?? 0, 'conversation_reward');
            const enabled = bool(body.enabled ?? false, 'enabled');
            const create = operation.create;
            if (create) requireValue(tenant || (typeof body.tenant_id === 'string' && body.tenant_id.trim()),
                'invalid_field', '请指定新规则的租户 ID 或全局范围。');
            const { rows } = await c.repository.saveInvitePolicy([targetTenant, bindReward, conversationReward, enabled, actor.id], create);
            requireValue(rows[0], 'invite_policy_exists', '此范围已有邀请规则，请编辑已有记录。', 'conflict');
            return rows[0];
        }
        if (operation.name === 'prices') {
            requireValue(actor.role === 'superadmin', 'permission_denied', '仅超级管理员可以配置模型价格。', 'forbidden');
            const { model, ...price } = body as Record<string, unknown>;
            return (await c.requireBilling()).setPrice(model, price, actor, {});
        }
        if (operation.name === 'purpose-prices' || operation.name === 'benefits') {
            requireValue(actor.role === 'superadmin', 'permission_denied', '仅超级管理员可以发布用途价格与权益。', 'forbidden');
            const wallets = (await c.requireBilling()).wallets;
            return operation.name === 'benefits' ? wallets.publishBenefits(actor, body) : wallets.publishPurposePrices(actor, body);
        }
        if (operation.name === 'payment-offers') {
            requireValue(actor.role === 'superadmin', 'permission_denied', '仅超级管理员可以发布支付商品。', 'forbidden');
            requireValue(c.payments, 'payment_unavailable', '支付服务未配置。', 'unavailable');
            return c.payments.publishOffers(actor, null, body);
        }
        if (operation.name === 'badges') return writeBadge(c, { actor, tenant, body });
        if (operation.name === 'prompt-bindings') return writeBinding(c, { actor, tenant, body });
        if (operation.name === 'guardrail-label-prompts') return writeLabelPrompts(c, { actor, body });
        if (operation.name === 'prompt-tests') {
            requireValue(body && typeof body === 'object' && !Array.isArray(body), 'invalid_request', '请求内容必须是 JSON 对象。');
            const action = (body as Record<string, unknown>).action;
            requireValue(action === 'prepare' || action === 'send', 'invalid_field', 'action 只能是 prepare 或 send。');
            return (action === 'prepare' ? preparePromptTest(actor, body as Record<string, unknown>) : startPromptTest(c, { actor, tenant, body: body as Record<string, unknown>, requestId: request.requestId })) as Promise<AdminResult>;
        }
        if (operation.name === 'notices') {
            requireValue(c.notices, 'notices_unavailable', '系统通知服务未配置。', 'unavailable');
            return c.notices.send(actor, tenant, body) as Promise<AdminResult>;
        }
        if (operation.name === 'creator-revenue') {
            requireValue(c.creators, 'creators_unavailable', '创作者分成服务未配置。', 'unavailable');
            return c.creators.write(actor, tenant, body, creatorAudit(c, actor)) as Promise<AdminResult>;
        }
        if (operation.name === 'creator-adjustment') {
            // The decision belongs to a work order: it is the order's command, executed once, against the exact request.
            requireValue(c.creators, 'creators_unavailable', '创作者分成服务未配置。', 'unavailable');
            requireValue(expectedCaseAttempt, 'workflow_decision_required', '请在审核工单中提交结论。', 'conflict');
            requireValue(expectedCaseAttempt === operation.adjustment, 'case_superseded', '补结与冲正申请轮次已变更。', 'conflict');
            return c.creators.decide(actor, tenant, operation.adjustment, body, creatorAudit(c, actor)) as Promise<AdminResult>;
        }
        if (operation.name === 'notice-batch') {
            // The decision belongs to a work order: it is the order's command, executed once, against the exact batch.
            requireValue(c.notices, 'notices_unavailable', '系统通知服务未配置。', 'unavailable');
            requireValue(expectedCaseAttempt, 'workflow_decision_required', '请在审核工单中提交结论。', 'conflict');
            requireValue(expectedCaseAttempt === operation.batch, 'case_superseded', '通知批次轮次已变更。', 'conflict');
            return c.notices.decide(actor, tenant, operation.batch, body) as Promise<AdminResult>;
        }
        if (operation.name === 'payment-review') {
            // The conclusion belongs to a work order: it is the order's decision, executed once, against the exact held fact.
            requireValue(c.payments, 'payment_unavailable', '支付服务未配置。', 'unavailable');
            requireValue(expectedCaseAttempt, 'workflow_decision_required', '请在审核工单中提交结论。', 'conflict');
            requireValue(expectedCaseAttempt === operation.review, 'case_superseded', '待核记录轮次已变更。', 'conflict');
            return c.payments.conclude(actor, tenant, operation.review, body);
        }
        if (operation.name === 'review-decision')
            return this.decideReview(c, actor, operation.review, body);
        if (operation.name === 'participation-decision') {
            validateCaseDecision('participation',body);
            const item = await this.adminOwned(c, actor, 'participations', operation.participation);
            requireValue(item.review_status === 'pending', 'already_decided', '参与申请已审核。', 'conflict');
            const result = (await c.repository.decideParticipation([item.id, body.status, body.reason || '', actor.id])).rows[0];
            await c.event(item.account_id, 'activity_reviewed', item.id, {
                status: body.status,
            });
            return result;
        }
        if (operation.name === 'earning-settle') {
            fields(body, []);
            const located = await required((await c.repository.earningOrder([operation.earning, tenant])).rows[0]);
            // Refunds also lock the order before its revenue record.
            const order = await required((await c.repository.lockOrder([located.order_id])).rows[0]);
            const item = await this.adminOwned(c, actor, 'earnings', operation.earning);
            if (item.status === 'settled')
                return { ...item, replay: true };
            requireValue(item.status === 'pending' && new Date(item.available_at as string) <= new Date(), 'settlement_not_ready', '收益仍在7天退款观察期或已撤销。', 'conflict');
            requireValue(order.status === 'paid', 'invalid_order_state', '订单已退款，不能结算。', 'conflict');
            await (await c.requireBilling()).credit({
                id: item.account_id,
                tenant_id: item.tenant_id,
                upstream_user_id: item.upstream_user_id,
            }, {
                operationId: 'earning:' + item.id,
                amount: Number(item.amount),
                reason: 'creator_revenue',
            });
            return (await c.repository.settleEarning([item.id])).rows[0];
        }
        if (operation.name === 'creator-decision') {
            validateCaseDecision('creator',body);
            const item = await this.adminOwned(c, actor, 'creators', operation.creator);
            if (expectedCaseAttempt !== undefined)
                requireValue(expectedCaseAttempt === await c.repository.creatorAttempt(item.id),
                    'already_decided', '该申请轮次已经失效。', 'conflict');
            requireValue(item.status === 'pending', 'already_decided', '该申请已经审核。', 'conflict');
            const result = (await c.repository.decideCreator([item.id, body.status, body.reason || '', actor.id])).rows[0];
            await c.event(item.account_id, 'creator_reviewed', item.id, {
                status: body.status,
                reason: body.reason || '',
            });
            return result;
        }
        if (operation.name === 'report-resolve') {
            validateCaseDecision('report',body);
            const item = await this.adminOwned(c, actor, 'reports', operation.report);
            requireValue(item.status === 'open', 'already_decided', '举报已处理。', 'conflict');
            const action=body.action ?? 'none';
            if(body.conclusion!==undefined && (action==='suspend' || action==='hide_suspend'))
                requireValue(['dealer','superadmin'].includes(actor.role) || [actor.permissions,actor.capabilities].some(
                    v=>Array.isArray(v) && v.includes('product.account.suspend')),'permission_denied','无权停用帐号。','forbidden');
            const effects: {action:string;target_id:string;status:'applied'}[]=[];
            if (action==='hide' || action==='hide_suspend') {
                requireValue(['publication','post','comment'].includes(item.target_type),'invalid_action','此对象不支持隐藏。');
                if (item.target_type==='publication') {
                    if(body.conclusion!==undefined) requireValue(item.target_revision!=null,'revision_required','举报缺少目标作品的原始版本。','conflict');
                    await this.takedownPublication(c,actor,item.target_id,body.resolution,body.conclusion!==undefined?item.target_revision:undefined,
                        body.conclusion!==undefined?item.target_review_id:undefined);
                } else if(body.conclusion!==undefined) {
                    requireValue(item.target_type==='post'||item.target_type==='comment','invalid_action','举报目标不支持隐藏。');
                    requireValue(await c.repository.hideReportedVersion(item.id,item.target_id,item.target_type),
                        'revision_conflict','举报目标已变更或缺少原始证据。','conflict');
                } else {
                    await c.repository.hideReported([item.target_id],item.target_type);
                }
                effects.push({action:'hide',target_id:item.target_id,status:'applied'});
            }
            if (action==='reject_review') {
                requireValue(item.target_type==='publication' && item.target_review_id,'invalid_action','举报时该作品没有待审核版本。');
                await this.decideReview(c,actor,item.target_review_id,{status:'rejected',reason:body.resolution});
                effects.push({action:'reject_review',target_id:item.target_review_id,status:'applied'});
            }
            if (action==='suspend' || action==='hide_suspend') {
                const target=required((await c.repository.lockAccount([item.target_account_id])).rows[0]);
                requireValue(target.tenant_id===item.tenant_id,'permission_denied','被举报账号租户已变更。','forbidden');
                if (body.conclusion!==undefined)
                    requireValue(target.product_status!=='deactivated','account_unavailable','被举报账号已注销。','conflict');
                if (target.product_status==='active')
                    await c.related.changeAccountStatus(actor,target,'suspended',body.resolution);
                effects.push({action:'suspend',target_id:item.target_account_id,status:'applied'});
            }
            const result=(await c.repository.resolveReport([item.id,body.resolution,actor.id,body.conclusion,action])).rows[0];
            await c.event(item.account_id,'report_resolved',item.id,{resolution:body.resolution,
                ...(body.conclusion ? {conclusion:body.conclusion} : {})});
            if(body.conclusion!==undefined) return {...result,action_results:effects};
            return result;
        }
        if (operation.name === 'ticket') {
            if(operation.action==='ensure-review') {
                fields(body,[]);
                const ticket=await this.adminOwned(c,actor,'tickets',operation.ticket);
                requireValue(ticket.status!=='closed','ticket_closed','工单已关闭。','conflict');
                const attempt=await c.repository.archiveTicket(ticket.id);
                requireValue(attempt,'case_archive_required','客服审核需要启用案卷归档。','unavailable');
                return {id:ticket.id,attempt_id:attempt};
            }
            if(operation.action==='decision') {
                validateCaseDecision('support',body);
                const ticket=await this.adminOwned(c,actor,'tickets',operation.ticket);
                requireValue(expectedCaseAttempt,'workflow_decision_required','请在审核工单中提交结论。','conflict');
                requireValue(ticket.review_attempt_id===expectedCaseAttempt,'case_superseded','客服审核轮次已变更。','conflict');
                requireValue(ticket.status!=='closed','ticket_closed','工单已关闭。','conflict');
                const conclusion=body.status as string,reason=(body.reason as string).trim();
                const message=(await c.repository.replyTicket([id('support_msg'),ticket.id,actor.id,
                    (conclusion==='approved'?'审核通过：':'审核未通过：')+reason])).rows[0];
                await c.repository.closeReviewedTicket(ticket.id);
                await c.repository.archiveTicket(ticket.id,conclusion);
                await c.event(ticket.account_id,'support_reply',ticket.id,{message_id:message.id,conclusion,reason});
                return {id:ticket.id,status:'closed',conclusion,reason,message_id:message.id};
            }
            fields(body, ['text']);
            text(body.text, 'text', 4000, true);
            const item = await this.adminOwned(c, actor, 'tickets', operation.ticket);
            requireValue(item.status !== 'closed', 'ticket_closed', '工单已关闭。', 'conflict');
            const result = (await c.repository.replyTicket([id('support_msg'), item.id, actor.id, body.text])).rows[0];
            await c.repository.answerTicket([item.id]);
            await c.repository.archiveTicket(item.id);
            await c.event(item.account_id, 'support_reply', item.id, {
                message_id: result.id,
            });
            return result;
        }
        if (operation.name === 'withdrawal-decision') {
            validateCaseDecision('withdrawal',body);
            const item = await this.adminOwned(c, actor, 'withdrawals', operation.withdrawal);
            requireValue(item.status === 'pending', 'already_decided', '提现已处理。', 'conflict');
            if (body.status === 'rejected')
                await (await c.requireBilling()).credit({
                    id: item.account_id,
                    tenant_id: item.tenant_id,
                    upstream_user_id: item.upstream_user_id,
                }, {
                    operationId: 'withdrawal-refund:' + item.id,
                    amount: Number(item.amount),
                    reason: 'sandbox_withdrawal_rejected',
                });
            const result = (await c.repository.decideWithdrawal([
                item.id,
                body.status === 'approved' ? 'completed' : 'rejected',
                body.reason || '',
                actor.id,
            ])).rows[0];
            await c.event(item.account_id, 'withdrawal_reviewed', item.id, {
                status: result.status,
                mode: 'sandbox',
                transferred_real_money: false,
            });
            return result;
        }
        if (operation.name === 'accounts')
            return c.related.accountsWrite({ actor, parts: operation.parts, body, tenant, method });
        if (operation.name === 'catalog')
            return c.related.adminCatalog({
                actor,
                tenant,
                method,
                body,
                resource: operation.resource,
            });
        if (operation.name === 'activities')
            return c.related.adminActivity({
                actor,
                tenant,
                method,
                body,
                resource: operation.resource,
            });
        throw new BusinessError('missing', 'not_found', '运营接口不存在。');
    }
    async takedownPublication(c: AdminScope, actor: AdminActor, publicationId: string, reason: unknown, revision?: unknown, pendingReview?:string|null) {
        // Share the publication -> review lock order with submission and approval.
        // A concurrent approval either finishes before this withdrawal or observes
        // its cancelled review afterwards; it cannot publish the withdrawn version.
        const publication = await required((await c.repository.lockPublication([publicationId, operator(actor)])).rows[0]);
        requireValue(revision === undefined || publication.revision === revision, 'revision_conflict', '作品已变化，请刷新后确认要下架的版本。', 'conflict');
        if(pendingReview!==undefined)
            requireValue(await c.repository.pendingPublicationReview(publicationId)===pendingReview,
                'revision_conflict','举报后该作品的待审版本已经变化。','conflict');
        const cancelled = (await c.repository.cancelReviews([publication.id, '作品已下架：' + reason, actor.id])).rows;
        await c.repository.deleteReviewReferences([publication.account_id, cancelled.map(r => r.id)]);
        const result = (await c.repository.withdrawPublication([publication.id])).rows[0];
        await c.repository.auditDetailed([id('op'), actor.id, operator(actor) || '*', 'POST /publications/' + publication.id + '/takedown', publication.id,
            json({ reason, previous_revision: publication.revision, revision: result.revision })]);
        await c.event(publication.account_id, 'work_taken_down', publication.id, { publication_id: publication.id, name: publication.name, reason });
        return { ...result, reason, cancelled_review_ids: cancelled.map(r => r.id) };
    }
    async decideReview(c: AdminScope, actor: AdminActor, reviewId: string, body: unknown) {
        validateCaseDecision('review',body);
        if(reviewId.startsWith('gen_')) {
            const item=required(await c.repository.lockGeneration(reviewId,operator(actor)));
            requireValue(item.status==='pending','already_decided','本轮内容已处理或被更新版本替代。','conflict');
            if(body.status==='approved') {
                requireValue(body.action==='release' && item.has_output,'invalid_action','只有包含生成结果的工单可以发放。');
                requireValue(item.product_status==='active','account_unavailable','接收账号不可用。','conflict');
            } else {
                text(body.reason,'reason',2000,true);
            }
            const result=await c.repository.decideGeneration(item.id,String(body.status),String(body.reason??''),actor.id);
            await c.event(item.account_id,'generation_reviewed',item.id,{status:body.status,reason:body.reason??''});
            return result;
        }
        requireValue(body.action===undefined,'invalid_action','作品审核不支持生成结果发放。');
        const ageRating = (body.age_rating || 'unrated') as string;
        const scope = operator(actor);
        const located = await required((await c.repository.locateReview([reviewId, scope])).rows[0]);
        // Writers take publication -> review locks in this order too.
        await required((await c.repository.lockReviewPublication([located.publication_id, located.account_id])).rows[0]);
        const item = await this.adminOwned(c, actor, 'reviews', reviewId);
        requireValue(item.status === 'pending', 'already_decided', '该版本已审核或被新版本替代。', 'conflict');
        const account = {
            id: item.account_id,
            tenant_id: item.tenant_id,
            upstream_user_id: item.upstream_user_id,
        };
        await required((await c.repository.lockReviewPublication([item.publication_id, item.account_id])).rows[0]);
        if (body.status === 'approved') {
            const snapshot = validateCardBudget(item.snapshot);
            if (c.assets)
                await c.assets.references(account, 'publication', item.publication_id, snapshot.content, { publication: true });
            await c.repository.approvePublication([
                item.publication_id,
                snapshot.kind,
                snapshot.name,
                json(snapshot.content),
                item.requested_visibility,
                ageRating,
            ]);
        }
        else
            await c.repository.rejectPublication([item.publication_id]);
        await c.repository.deleteReviewReference([item.account_id, item.id]);
        const result = (await c.repository.decideReview([item.id, body.status, body.reason || '', actor.id])).rows[0];
        await c.event(item.account_id, 'work_reviewed', item.id, {
            status: body.status,
            publication_id: item.publication_id,
            reason: body.reason || '',
        });
        return result;
    }
}


/** Project diagnostics only onto models already returned by the authorized price read. */
export function priceModelSignals(result: AdminResult, signals: Map<string, import('../inference/model-signals.js').ModelSignalDetails> | null): AdminResult {
    const routes = result.routes as {model:string}[];
    const distribution = result.distribution as import('../ports/product-operations-admin.js').ModelDistributionView | undefined;
    const ids = new Set([
        ...routes.map(route => route.model),
        ...(distribution?.state === 'active' ? distribution.models.map(model => model.id) : []),
    ]);
    const model_signals = Object.fromEntries([...ids].map(id => [id, signals === null ? {
        signal:'暂无数据', total:null, failures:null, timeout_count:null, rate_limited_count:null, fault_count:null,
    } : signals.get(id) ?? {
        model:id, signal:'普通', total:0, failures:0, timeout_count:0, rate_limited_count:0, fault_count:0,
    }]));
    return {...result, model_signals};
}

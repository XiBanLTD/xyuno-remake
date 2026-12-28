import type { AdminRequest } from '../router.js';
import type { CaseService } from '../../business/cases/service.js';
import type { WorkflowService } from '../../business/cases/workflows.js';
import type { V0Creators } from '../../business/cases/v0-creators.js';
import type { V0Reports } from '../../business/cases/v0-reports.js';
import type { V0Publications } from '../../business/cases/v0-publications.js';
import type { TaxonomyService } from '../../business/taxonomy/service.js';
import type { LegacyCreatorPeer } from '../../infrastructure/v0/creator-peer.js';
import { taxonomyPath, taxonomyAdmin } from '../taxonomy.js';
import { workflowAdmin, isWorkflowPath } from './workflows.js';
import { BusinessError } from '../errors.js';
import { when, type Segment } from '../route-table.js';
/** One request of the old deployment's operator workflow, with the collaborators built for its operator. */
export interface V0CreatorContext {
    input: Omit<AdminRequest, 'actor'>;
    /** `input.path` with one trailing slash removed. */
    path: string;
    actor: Awaited<ReturnType<LegacyCreatorPeer['actor']>>;
    authority: Pick<LegacyCreatorPeer, 'reviewers'>;
    service: V0Creators;
    reports: V0Reports;
    publications: V0Publications;
    workflows: WorkflowService;
    cases: CaseService;
    taxonomy: TaxonomyService;
    ensureTaxonomyReady(): Promise<void>;
    /** Pulls the old deployment's records into the archive. */
    sync(): Promise<void>;
}
const restrictedDenied = () => new BusinessError(403, 'legacy_permission_denied', '此运营身份仅可处理作品审核工单。');
const workOrderPath = /^\/admin\/v1\/product\/work-orders\/([\da-f-]{36})(?:\/(claim|check|decide|reconcile|receipt))?$/;
const receiptPath = /^\/admin\/v1\/product\/work-orders\/([\da-f-]{36})\/receipt$/;
const syncPaths = ['/admin/v1/product/creators/sync', '/admin/v1/product/reports/sync', '/admin/v1/product/reviews/sync'];
/** Order matters: the first matching route handles the request; the last one is the workflow service. */
export const v0CreatorSegments: Segment<V0CreatorContext>[] = [{
    name: 'v0 creators',
    gate: async ({ input, path, actor, workflows }) => {
        if (actor.access !== 'review_tickets') return;
        if (path === '/admin/v1/product/work-orders' && input.method === 'GET') input.url.searchParams.set('source', 'publication');
        else if (!['/admin/v1/product/reviews/sync', '/admin/v1/product/review-links'].includes(path)) {
            const order = workOrderPath.exec(path);
            if (!order) throw restrictedDenied();
            const detail = await workflows.detail(order[1], actor);
            if (detail.domain !== 'review' || detail.source !== 'publication') throw restrictedDenied();
        }
    },
    routes: [
        when(({ path }) => taxonomyPath.test(path), async ({ input, actor, taxonomy, ensureTaxonomyReady }) => {
            await ensureTaxonomyReady();
            return taxonomyAdmin(taxonomy, { ...input, actor });
        }),
        when(({ path, input }) => path === '/admin/v1/product/reviewers/directory' && input.method === 'GET', async ({ authority }) =>
            ({ items: await authority.reviewers() })),
        when(({ path, input }) => path === '/admin/v1/product/reviewers' && input.method === 'GET', async ({ authority }) =>
            ({ items: (await authority.reviewers()).filter(p => !p.disabled) })),
        when(({ path, input }) => path.startsWith('/admin/v1/product/work-orders/workload') && Boolean(input.url.searchParams.get('source')) &&
            !['creator', 'report', 'publication'].includes(input.url.searchParams.get('source')!), () => {
            throw new BusinessError(403, 'legacy_source_unavailable', '旧目标当前仅接入作品审核、创作者与举报处理流程。');
        }),
        when(({ path, input }) => syncPaths.includes(path) && input.method === 'POST', ({ input, path, service, reports, publications, actor }) => {
            const body = input.body as { id?: unknown };
            if (body?.id !== undefined && typeof body.id !== 'string') throw new BusinessError(400, 'invalid_id', '申请编号无效。');
            return (path.includes('/reports/') ? reports : path.includes('/reviews/') ? publications : service).sync(actor, body?.id as string | undefined);
        }),
        when(({ path, input }) => path === '/admin/v1/product/review-links' && input.method === 'GET', async ({ input, publications, actor }) => {
            await publications.sync(actor);
            const ids = (input.url.searchParams.get('ids') ?? '').split(',').filter(Boolean);
            if (ids.length > 100) throw new BusinessError(400, 'invalid_ids', '单次最多查询100个审核链接。');
            return { items: await publications.links(actor, ids) };
        }),
        when(({ path, input }) => receiptPath.test(path) && input.method === 'POST', ({ input, path, actor, workflows, service, reports, publications, cases }) => {
            const receipt = receiptPath.exec(path)!;
            return workflows.lookupOrderReceipt({ actor, query: {}, body: input.body, key: input.requestId, path }, receipt[1], {
                ...service.dispatch(actor, { actor, method: input.method, path, body: input.body, requestId: input.requestId }),
                lookup: async o => {
                    const found = await (o.domain === 'report' ? reports : o.domain === 'review' ? publications : service)
                        .dispatch(actor, { actor, method: input.method, path, body: input.body, requestId: input.requestId }).lookup(o);
                    if (found.found) await cases.confirmWorkflowReceipt(o.command!.actor, o.command!.path, o.command!.key, o.command!.body, found.result);
                    return found;
                },
            });
        }),
        // Q13/D3 (T13-11): judged on the raw path, so a second trailing slash or an empty segment is not a workflow path (the stripped `path` would hide it).
        when(({ input }) => !isWorkflowPath(input.path), () => {
            throw new BusinessError(404, 'not_found', '旧工单入口不存在。');
        }),
        when(() => true, async ({ input, path, actor, workflows, cases, service, reports, publications, sync }) => {
            const workflowInput = input.body as { domain?: string; source?: unknown; tenant_id?: unknown; config?: { actions?: unknown } } | null | undefined;
            const domain = workflowInput?.domain;
            const source = workflowInput?.source;
            if (path === '/admin/v1/product/workflows' && input.method === 'POST' &&
                (!domain || !['creator', 'report', 'review'].includes(domain) || (domain === 'review' ? source !== 'publication' : domain !== source)))
                throw new BusinessError(400, 'invalid_domain', '旧目标当前仅接入作品审核、创作者与举报处理流程。');
            // A failed authority sync fails the queue read; stale pending data cannot appear current.
            await sync();
            let body = input.body;
            if (input.method === 'POST' && path.startsWith('/admin/v1/product/workflows')) {
                const actions = workflowInput?.config?.actions;
                if (Array.isArray(actions) && actions.some((a: unknown) => !['approve', 'publish', 'none', 'hide', 'suspend'].includes(String(a))))
                    throw new BusinessError(400, 'invalid_action', '旧举报仅支持不处罚、下架或停用账号。');
            }
            // Superadmin's explicit old tenant is its own root authority, never a v1 mapping.
            if (path === '/admin/v1/product/workflows' && input.method === 'POST' && !workflowInput?.tenant_id)
                body = { ...(body as object), tenant_id: actor.tenant_id ?? actor.id };
            const request = { ...input, body, actor };
            let result: unknown = await workflowAdmin(workflows, cases, undefined, request, (tenant, ids, source) => (source === 'publication' ? publications : service).directory(tenant, ids), undefined,
                {
                    ...service.dispatch(actor, { actor, method: input.method, path: input.path, body, requestId: input.requestId }),
                    execute: o => (o.domain === 'report' ? reports : o.domain === 'review' ? publications : service).dispatch(actor, { actor, method: input.method, path: input.path, body, requestId: input.requestId }).execute(o),
                    lookup: o => (o.domain === 'report' ? reports : o.domain === 'review' ? publications : service).dispatch(actor, { actor, method: input.method, path: input.path, body, requestId: input.requestId }).lookup(o),
                });
            if (path === '/admin/v1/product/workflows' && input.method === 'GET') result = { ...(result as object), create_tenant_id: actor.tenant_id ?? actor.id };
            if (input.method !== 'GET') { await sync(); }
            return result;
        }),
    ],
}];

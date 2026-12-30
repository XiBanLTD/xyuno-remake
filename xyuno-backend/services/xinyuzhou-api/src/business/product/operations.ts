import { fields, requireValue, text } from '../rules.js';
import { id, enumValue, pagination, page, json } from './values.js';
import { ticketMessagePaging, ticketMessages } from './ticket-messages.js';
import { validateCardBudget } from '../works/service.js';
import type { WorkContent, Snapshot } from '../ports/works.js';
import type { OperationsScope, OperationRequest, PublicationInput, PrivateResource } from '../ports/product-operations.js';
function required<T>(result: {
    rows: T[];
}): T { requireValue(result.rows.length, 'not_found', '内容不存在或无权访问。', 'missing'); return result.rows[0]; }
function publicSnapshot<T extends Snapshot>(snapshot: T): T {
    const copy = structuredClone(snapshot);
    function clean(content: WorkContent) {
        delete content.configurationId;
        delete content.castIds;
        if (content.imageId && !content.imageId.startsWith('asset_'))
            delete content.imageId;
        if (content.cover?.includes('?'))
            delete content.cover;
        for (const role of content.cast || [])
            clean(role.content || {});
    }
    clean(copy.content || {});
    return copy;
}
const SCALAR = (value: unknown) => value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && value.length <= 200 && !value.includes('\0'));
/**
 * Where a ticket message was written and a short diagnostic summary the player's page attached. Only short scalars and short lists of
 * them are kept, so nothing large or nested can ride along; the whole is stored as one small object.
 */
export function ticketContext(body: Record<string, unknown>): string | undefined {
    const context: Record<string, unknown> = {};
    if (body.page !== undefined) context.page = text(body.page, 'page', 300);
    if (body.viewport !== undefined) context.viewport = text(body.viewport, 'viewport', 40);
    if (body.diagnostics !== undefined) {
        const entries = body.diagnostics && typeof body.diagnostics === 'object' && !Array.isArray(body.diagnostics) ? Object.entries(body.diagnostics) : undefined;
        requireValue(entries && entries.length <= 30 && entries.every(([key, value]) => /^[A-Za-z0-9_.-]{1,40}$/.test(key)
            && (SCALAR(value) || (Array.isArray(value) && value.length <= 20 && value.every(SCALAR)))), 'invalid_diagnostics', '诊断信息格式不正确。');
        context.diagnostics = body.diagnostics;
    }
    if (!Object.keys(context).length) return undefined;
    const encoded = JSON.stringify(context);
    requireValue(encoded.length <= 3000, 'invalid_diagnostics', '诊断信息过长。');
    return encoded;
}
export class ProductOperations {
    async creatorApplications(scope: OperationsScope, { account, method, body }: OperationRequest) {
        if (method === 'GET')
            return {
                items: (await scope.repository.creatorApplications([
                    account.id,
                ])).rows,
                next_cursor: null,
            };
        fields(body, ['statement']);
        text(body.statement, 'statement', 2000, true);
        await scope.repository.lockCreator(['creator:' + account.id]);
        const old = (await scope.repository.creatorForUpdate([account.id])).rows[0];
        requireValue(!old || old.status === 'rejected', 'application_exists', '已有待审申请或已获得创作者资格。', 'conflict');
        return (await scope.repository.applyCreator([id('creator'), account.id, body.statement])).rows[0];
    }
    async submitPublication(scope: OperationsScope, account: OperationRequest['account'], input: PublicationInput) {
        await scope.core.enforce(account, { kind: 'publish' });
        const { publication_id: pubId, work_id: workId } = input;
        const publication = required(await scope.repository.lockOwnedPublication([pubId, account.id]));
        const sourceRevision = input.source_revision ?? input.sourceRevision ?? 0;
        const requestedVisibility = input.requested_visibility ?? input.requestedVisibility ?? 'public';
        requireValue(requestedVisibility !== 'private', 'invalid_visibility', '仅本地的作品不需要审核，不能提交送审。');
        const visibility = enumValue(requestedVisibility, ['public', 'unlisted'], 'visibility');
        const snapshot = publicSnapshot(validateCardBudget(structuredClone(input.snapshot)));
        requireValue(typeof snapshot.kind === 'string' && ['character', 'story'].includes(snapshot.kind) &&
            typeof snapshot.name === 'string', 'invalid_snapshot', '待审快照无效。');
        const previous = (await scope.repository.pendingReviews([pubId])).rows;
        for (const prior of previous) {
            await scope.repository.cancelPreviousReview([prior.id]);
            await scope.repository.removeReviewReferences([account.id, prior.id]);
        }
        const reviewId = id('review');
        if (scope.works?.assets)
            await scope.works.assets.references(account, 'publication', reviewId, snapshot.content, { publication: true });
        const review = (await scope.repository.insertReview([
            reviewId,
            account.id,
            workId || publication.source_work_id,
            pubId,
            sourceRevision,
            json(snapshot),
            visibility,
        ])).rows[0];
        if (publication.visibility === 'private')
            await scope.repository.markPendingPublication([pubId]);
        return {
            ...publication,
            review_id: review.id,
            review_status: review.status,
            pending_revision: sourceRevision,
            requested_visibility: visibility,
        };
    }
    async creatorReviews(scope: OperationsScope, { account, method, body, query }: OperationRequest) {
        if (method === 'GET') {
            const { limit, cursor } = pagination(query);
            if (query.get('view') === 'directory') return { ...page((await scope.repository.creatorReviewDirectory([account.id, cursor, limit + 1])).rows, limit), creator_approved: (await scope.repository.creatorApproved([account.id])).rows[0].approved };
            return page((await scope.repository.creatorReviews([account.id, cursor, limit + 1])).rows, limit);
        }
        fields(body, ['work_id', 'visibility']);
        requireValue(scope.works, 'publishing_unavailable', '作品发布服务未配置。', 'unavailable');
        return scope.works.publish(account, {
            work_id: text(body.work_id, 'work_id', 120, true),
            visibility: enumValue(body.visibility || 'public', ['public', 'unlisted'], 'visibility'),
        });
    }
    async reports(scope: OperationsScope, { account, method, body, query }: OperationRequest) {
        if (method === 'GET') {
            const { limit, cursor } = pagination(query);
            return page((await scope.repository.reports([account.id, cursor, limit + 1])).rows, limit);
        }
        fields(body, ['target_type', 'target_id', 'reason']);
        const type = enumValue(body.target_type, ['account', 'post', 'publication', 'comment', 'message'], 'target_type');
        text(body.target_id, 'target_id', 120, true);
        text(body.reason, 'reason', 2000, true);
        let target;
        if (type === 'account')
            target = { account_id: (await scope.core.account(body.target_id)).id };
        else if (type === 'post' || type === 'publication')
            target = await scope.core.target(account, type, body.target_id);
        else if (type === 'comment') {
            target = required(await scope.repository.findComment([body.target_id]));
            await scope.core.target(account, target.target_type, target.target_id);
        }
        else {
            target = required(await scope.repository.findMessage([body.target_id]));
            await scope.thread(account, target.thread_id);
        }
        return (await scope.repository.createReport([
            id('report'),
            account.id,
            type,
            body.target_id,
            target.account_id,
            body.reason,
        ])).rows[0];
    }
    async tickets(scope: OperationsScope, { account, method, body, query }: OperationRequest) {
        if (method === 'GET') {
            const { limit, cursor } = pagination(query);
            return page((await scope.repository.tickets([account.id, cursor, limit + 1])).rows, limit);
        }
        fields(body, ['subject', 'text', 'attachments', 'page', 'viewport', 'diagnostics']);
        text(body.subject, 'subject', 120, true);
        text(body.text, 'text', 4000, true);
        const context = ticketContext(body);
        const ticket = (await scope.repository.createTicket([id('ticket'), account.id, body.subject])).rows[0];
        const messageId = id('support_msg'), attachments = await this.ticketAttachments(scope, account, messageId, body.attachments);
        await scope.repository.createTicketMessage([messageId, ticket.id, account.id, body.text, json(attachments), context]);
        await scope.repository.archiveTicket(ticket.id);
        await scope.core.event(account.id, 'support_ticket_changed', ticket.id, {});
        return ticket;
    }
    async ticketDetail(scope: OperationsScope, { account, params, method, body, query }: OperationRequest) {
        const paging = ticketMessagePaging(query.get('message_limit'), query.get('message_cursor'));
        // Q10: only a status change locks the ticket row; a plain read does not.
        let ticket = required(method === 'PATCH' ? await scope.repository.lockOwnedTicket([params[0], account.id]) : await scope.repository.ownedTicket([params[0], account.id]));
        if (method === 'PATCH') {
            fields(body, ['status']);
            enumValue(body.status, ['open', 'closed'], 'status');
            const previousStatus=ticket.status;
            ticket = (await scope.repository.setTicketStatus([ticket.id, body.status])).rows[0];
            if(ticket.status !== previousStatus) {
                await scope.repository.archiveTicket(ticket.id,previousStatus==='closed');
                await scope.core.event(account.id, 'support_ticket_changed', ticket.id, {});
            }
        }
        return {
            ...ticket,
            ...await ticketMessages(scope.repository, ticket.id, paging),
        };
    }
    async ticketReply(scope: OperationsScope, { account, params, body }: OperationRequest) {
        fields(body, ['text', 'attachments', 'page', 'viewport', 'diagnostics']);
        text(body.text, 'text', 4000, true);
        const context = ticketContext(body);
        const ticket = required(await scope.repository.lockOwnedTicket([params[0], account.id]));
        requireValue(ticket.status !== 'closed', 'ticket_closed', '请先重新打开工单。', 'conflict');
        const messageId = id('support_msg'), attachments = await this.ticketAttachments(scope, account, messageId, body.attachments);
        const message = (await scope.repository.createTicketReply([messageId, ticket.id, account.id, body.text, json(attachments), context])).rows[0];
        await scope.repository.reopenTicket([ticket.id]);
        await scope.repository.archiveTicket(ticket.id);
        await scope.core.event(account.id, 'support_ticket_changed', ticket.id, {});
        return message;
    }
    /**
     * One attachment of one message of the player's own ticket. The ticket, the message, the message's attachment list and the support
     * reference must all agree; any miss is the same answer, so nothing tells a stranger which part was wrong.
     */
    async supportAttachment(scope: OperationsScope, { account, params, query }: OperationRequest) {
        const ticket = query.get('ticket_id'), message = query.get('message_id');
        requireValue(ticket && message && /^asset_/.test(params[0]), 'not_found', '附件不存在或无权访问。', 'missing');
        const asset = (await scope.repository.messageAttachment([account.id, ticket, message, params[0]])).rows[0];
        requireValue(asset, 'not_found', '附件不存在或无权访问。', 'missing');
        requireValue(scope.works?.assets?.sign, 'assets_unavailable', '图片服务未配置。', 'unavailable');
        return { id: asset.id, width: asset.width, height: asset.height, url: await scope.works.assets.sign(asset.object_key), expires_at: Math.floor(Date.now() / 1000) + 300 };
    }
    async ticketAttachments(scope: OperationsScope, account: OperationRequest['account'], messageId: string, supplied: unknown = []) {
        requireValue(Array.isArray(supplied) &&
            supplied.length <= 6 &&
            supplied.every((x) => typeof x === 'string' && /^asset_/.test(x)), 'invalid_attachments', '最多附加6张已上传图片。');
        if (supplied.length) {
            requireValue(scope.works?.assets, 'assets_unavailable', '图片服务未配置。', 'unavailable');
            await scope.works.assets.references(account, 'support', messageId, {}, { additionalIds: supplied });
        }
        return [...new Set(supplied)];
    }
    async deactivate(scope: OperationsScope, { account, body }: OperationRequest) {
        fields(body, ['confirmation', 'pin']);
        requireValue(body.confirmation === 'DELETE', 'confirmation_required', '请明确确认注销账号。');
        const pinError = await scope.core.verifyPin(account, body.pin);
        if (pinError)
            return pinError;
        // Revenue-producing purchases and invitation binding hold this row in SHARE
        // mode, so no new pending settlement can appear after the checks below.
        required(await scope.repository.lockDeactivatingAccount([
            account.id,
        ]));
        // Delayed automatic summaries are idle housekeeping, not user generation.
        // The account row lock also excludes the worker claim; the private-data
        // cleanup below removes these pending schedules in this same transaction.
        const busy = await scope.repository.busyGenerations([account.id]);
        requireValue(!busy.rows.length, 'account_busy', '请先结束正在执行的生成任务。', 'conflict');
        const moneyPending = await scope.repository.pendingMoney([account.id]);
        requireValue(!moneyPending.rows.length, 'settlement_pending', '请先处理待结算收益或提现。', 'conflict');
        // A payment that may have been taken, or waits on a person, is settled before the account goes.
        const paymentsPending = await scope.repository.pendingPayments([account.id]);
        requireValue(!paymentsPending.rows.length, 'payment_pending', '请先等待支付结果确认后再注销。', 'conflict');
        const providerBusy = await scope.repository.providerLeases([account.id]);
        const wallet = scope.billing
            ? await scope.billing.wallet(account)
            : null;
        requireValue(!providerBusy.rows.length && !Number(wallet?.held || 0), 'account_busy', '请先等待正在执行的模型调用及扣费结算结束。', 'conflict');
        await scope.repository.deactivateAccount([account.id]);
        await scope.repository.withdrawAccountPublications([account.id]);
        await scope.repository.erasePosts([account.id]);
        await scope.repository.eraseComments([account.id]);
        await scope.repository.removeRelations([account.id]);
        await scope.repository.leaveThreads([account.id]);
        const groups = (await scope.repository.ownedGroups([account.id])).rows;
        for (const group of groups) {
            const next = (await scope.repository.nextGroupOwner([group.id])).rows[0];
            if (next)
                await scope.repository.transferGroup([
                    group.id,
                    next.account_id,
                ]);
            else
                await scope.repository.deactivateGroup([group.id]);
        }
        await scope.repository.removeCollections([
            account.id,
        ]);
        await scope.repository.removeAlbums([
            account.id,
        ]);
        await scope.repository.removeHistory([
            account.id,
        ]);
        await scope.repository.removeReadReceipts([account.id]);
        await scope.repository.removeLikeNotifications([account.id]);
        await scope.repository.removeCommentLikes([account.id]);
        await scope.repository.removeBadgeGrants([account.id]);
        await scope.repository.cancelOrders([account.id]);
        await scope.repository.closeUnissuedPayments([account.id]);
        await scope.repository.disableCatalog([account.id]);
        const pending = (await scope.repository.cancelReviews([account.id])).rows;
        for (const review of pending)
            await scope.repository.removeReviewReferences([account.id, review.id]);
        // Private content also appears in jobs, replay caches and migration backups.
        // Keep account identities and accounting keys so an existing SK cannot create
        // a fresh account and bypass the deactivation. Shared copies keep their own
        // references and are intentionally outside this owner's deletion scope.
        for (const table of [
            'jobs',
            'conversations',
            'works',
            'personas',
            'profileFacts',
            'migrationSnapshots',
            'migrationImports',
            'legacyAssets',
            'likes',
            'safety',
            'events',
            'eventReceipts',
            'requestReplays',
        ] satisfies PrivateResource[])
            await scope.repository.erasePrivateResource([account.id], table);
        await scope.repository.removePrivateAssets([account.id]);
        await scope.repository.clearProviderResponses([account.id]);
        await scope.repository.recordDeactivation([
            id('op'),
            account.id,
            account.tenant_id,
            'account.private-data-deleted',
            json({ accounting_retained: true, audit_retained: true }),
        ]);
        return {
            account_id: account.id,
            status: 'deactivated',
            public_content_hidden: true,
            private_data_deleted: true,
            unreferenced_assets_pending_cleanup: true,
            accounting_retained: true,
        };
    }
}

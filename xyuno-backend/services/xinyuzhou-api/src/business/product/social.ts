import type { ProductQuery } from '../ports/product-query.js';
import { pagination } from './query.js';
import { fields, text, requireValue } from '../rules.js';
import { id, positive, nonnegative, bool, enumValue, page, json } from './values.js';
import type { SocialScope, SocialUnitOfWork, SocialContext, SocialAccount } from '../ports/product-social.js';
import { WorkComments } from './work-comments.js';
function required<T>(row: T | undefined, message: string): T { requireValue(row, 'not_found', message, 'missing'); return row; }
function sequencePage(query: ProductQuery, maximum = Number.MAX_SAFE_INTEGER) {
    requireValue(!((query.after !== undefined) && (query.before !== undefined)), 'invalid_pagination', 'after与before不能同时使用。');
    const params = { ...query, limit: query.limit === undefined ? '50' : query.limit };
    return {
        limit: pagination(params).limit,
        forward: (query.after !== undefined),
        after: (query.after !== undefined)
            ? nonnegative(Number(query.after), 'after', maximum)
            : null,
        before: (query.before !== undefined)
            ? nonnegative(Number(query.before), 'before', maximum)
            : null,
    };
}
const eventCategories = ['all', 'likes', 'like', 'collection', 'collection_follow', 'follows', 'comments', 'system'] as const;
// A receipt is a watermark over a whole category; the combined `collection_follow` view only exists for reading.
const receiptCategories = ['all', 'likes', 'like', 'collection', 'follows', 'comments', 'system'] as const;
const itemCategories = ['like', 'collection', 'collection_follow', 'comments', 'follows', 'system'] as const;
export class SocialService {
    private readonly workComments = new WorkComments();
    constructor(private readonly unit: SocialUnitOfWork) { }
    async socialUsers(c: SocialScope, { account, query }: SocialContext) {
        const { limit, cursor } = pagination(query!), q = text(query!.q || '', 'q', 100);
        const { rows } = await c.social.users([account.id, cursor, q, limit + 1]);
        return page(rows, limit);
    }
    async relations(c: SocialScope, { account, operation, body, query }: SocialContext) {
        if (operation === 'read') {
            const { limit, cursor } = pagination(query!);
            const { rows } = await c.social.relations([account.id, cursor, limit + 1]);
            return page(rows, limit);
        }
        fields(body, ['target_id', 'kind']);
        enumValue(body.kind, ['follow', 'block', 'friend_request'], 'kind');
        await c.core.account(body.target_id);
        requireValue(body.target_id !== account.id, 'invalid_target', '不能选择自己。');
        await c.social.lockPair([
            'social-pair:' + [account.id, body.target_id].sort().join(':'),
        ]);
        if (body.kind !== 'block')
            await c.core.allowContact(account.id, body.target_id);
        if (body.kind === 'block')
            await c.social.removeNonBlockRelations([account.id, body.target_id]);
        const old = (await c.social.findRelation([account.id, body.target_id, body.kind])).rows[0];
        if (old)
            return old;
        const row = (await c.social.insertRelation([
            id('relation'),
            account.id,
            body.target_id,
            body.kind,
            body.kind === 'friend_request' ? 'pending' : 'active',
        ])).rows[0];
        if (body.kind !== 'block')
            await c.core.event(body.target_id, body.kind, row.id, {
                account_id: account.id,
            });
        return row;
    }
    async relationDelete(c: SocialScope, { account, params }: SocialContext) {
        const row = await required(await c.social.lockRelation([params[0], account.id]), '内容不存在或无权访问。');
        await c.social.deleteRelation([row.id]);
        return { id: row.id, deleted: true };
    }
    async friendAccept(c: SocialScope, { account, params, body }: SocialContext) {
        fields(body, []);
        const row = await required(await c.social.lockFriendRequest([params[0], account.id]), '内容不存在或无权访问。');
        await c.core.allowContact(account.id, row.account_id);
        if (row.status !== 'accepted') {
            await c.social.acceptFriendRequest([row.id]);
            await c.core.event(row.account_id, 'friend_accepted', row.id, {
                account_id: account.id,
            });
        }
        return { ...row, status: 'accepted' };
    }
    async posts(c: SocialScope, { account, operation, body, query }: SocialContext) {
        if (operation === 'read') {
            const { limit, cursor } = pagination(query!), author = text(query!.author_id || '', 'author_id', 120);
            const { rows } = await c.social.posts([
                account.id,
                cursor,
                author,
                query!.following === 'true',
                limit + 1,
            ]);
            return page(rows, limit);
        }
        fields(body, ['text', 'publication_id', 'visibility']);
        text(body.text, 'text', 4000, true);
        enumValue(body.visibility || 'friends', ['friends', 'public'], 'visibility');
        if (body.publication_id)
            await c.core.publication(account, body.publication_id);
        const row = (await c.social.insertPost([
            id('post'),
            account.id,
            body.text,
            body.publication_id || null,
            body.visibility || 'friends',
        ])).rows[0];
        return row;
    }
    async postDelete(c: SocialScope, { account, params }: SocialContext) {
        const row = await required(await c.social.lockPost([params[0], account.id]), '内容不存在或无权访问。');
        await c.social.deletePost([
            row.id,
        ]);
        return { id: row.id, deleted: true };
    }
    async comments(c: SocialScope, context: SocialContext, targetType: string, targetId: string) {
        if (targetType === 'publication')
            return context.operation === 'read' ? this.workComments.list(c, context, targetId) : this.workComments.create(c, context, targetId);
        const { account, operation, body, query } = context;
        const target = await c.core.target(account, targetType, targetId);
        if (operation === 'read') {
            const { limit, cursor } = pagination(query!);
            const { rows } = await c.social.comments([targetType, targetId, cursor, account.id, limit + 1]);
            return page(rows, limit);
        }
        await c.core.enforce(account, { kind: 'social' });
        fields(body, ['text', 'mentions']);
        text(body.text, 'text', 2000, true);
        const mentions = body.mentions || [];
        requireValue(Array.isArray(mentions) &&
            mentions.length <= 10 &&
            mentions.every((v) => typeof v === 'string'), 'invalid_mentions', '最多提及10名用户。');
        for (const person of mentions)
            await c.core.allowContact(account.id, person);
        const row = (await c.social.insertComment([
            id('comment'),
            account.id,
            targetType,
            targetId,
            body.text,
            json([...new Set(mentions)]),
        ])).rows[0];
        for (const person of new Set([target.account_id, ...mentions]))
            if (person !== account.id)
                await c.core.event(person, mentions.includes(person) ? 'mention' : 'comment', row.id, {
                    target_type: targetType,
                    target_id: targetId,
                    account_id: account.id,
                });
        return row;
    }
    workCommentDelete(c: SocialScope, context: SocialContext) {
        return this.workComments.remove(c, context, context.params[0], context.params[1]);
    }
    workCommentLike(c: SocialScope, context: SocialContext) {
        return this.workComments.like(c, context, context.params[0], context.params[1]);
    }
    postComments(c: SocialScope, context: SocialContext) {
        return this.comments(c, context, 'post', context.params[0]);
    }
    async like(c: SocialScope, { account, body }: SocialContext, targetType: string, targetId: string) {
        await c.core.enforce(account, { kind: 'social' });
        fields(body, ['liked']);
        bool(body.liked, 'liked');
        if (targetType === 'publication')
            await c.social.lockPublication([targetId]);
        const target = await c.core.target(account, targetType, targetId);
        let changed;
        if (body.liked)
            changed = await c.social.addLike([account.id, targetType, targetId], targetType);
        else
            changed = await c.social.removeLike([account.id, targetType, targetId]);
        if (targetType === 'publication') {
            if (!body.liked)
                await c.social.removePendingLike([account.id, targetId]);
            else if (target.account_id !== account.id) {
                await this.flushLikeNotifications(c, target.account_id, account.id);
                await c.social.appendLikeBatch([account.id, targetId, target.account_id, json({ target_type: targetType, account_id: account.id, actor_name: account.display?.name || '一位用户', target_name: target.name, target_kind: target.kind })]);
            }
        }
        else if (body.liked && changed.rows.length && target.account_id !== account.id)
            await c.core.event(target.account_id, 'like', targetId, {
                target_type: targetType,
                account_id: account.id,
                actor_name: account.display?.name || '一位用户',
                target_name: target.name,
                target_kind: target.kind,
            });
        const publicationStats = targetType === 'publication'
            ? (await c.social.publicationStats([targetId])).rows[0]
            : null;
        return {
            id: targetId,
            liked: body.liked,
            own_count: body.liked ? changed.rows[0]?.like_count || 1 : 0,
            count: (await c.social.likeCount([targetType, targetId])).rows[0].n,
            ...(publicationStats ? {
                heat: (publicationStats.likes + publicationStats.read_count) * 100 + publicationStats.heat_seed,
                heat_seed: publicationStats.heat_seed,
                read_count: publicationStats.read_count,
            } : {}),
        };
    }
    postLike(c: SocialScope, context: SocialContext) {
        return this.like(c, context, 'post', context.params[0]);
    }
    async flushLikeNotifications(client: SocialScope | null, recipient: string | null = null, actor: string | null = null): Promise<void> {
        if (!client)
            return this.unit.transaction(c => this.flushLikeNotifications(c, recipient, actor));
        const due = (await client.social.dueLikeBatches([recipient, actor])).rows;
        for (const batch of due) {
            await client.core.event(batch.recipient_id, 'like', batch.target_id, { ...batch.payload, count: batch.like_count });
            await client.social.deleteLikeBatch([batch.account_id, batch.target_id]);
        }
    }
    async commentDelete(c: SocialScope, { account, params }: SocialContext) {
        const row = await required(await c.social.lockComment([params[0], account.id]), '内容不存在或无权访问。');
        await c.social.deleteComment([
            row.id,
        ]);
        return { id: row.id, deleted: true };
    }
    async friendContact(c: SocialScope, accountId: string, targetId: unknown) {
        await c.core.allowContact(accountId, targetId);
        const friends = await c.social.friends([accountId, targetId]);
        requireValue(friends.rows.length, 'friend_required', '请先成为好友。', 'forbidden');
    }
    async thread(c: SocialScope, account: SocialAccount, threadId: string, lock = false) {
        return required(await c.social.memberThread([threadId, account.id], lock), '内容不存在或无权访问。');
    }
    async threads(c: SocialScope, { account, operation, body, query }: SocialContext) {
        if (operation === 'read') {
            const { limit, cursor } = pagination(query!);
            const { rows } = await c.social.threads([account.id, cursor, limit + 1]);
            return page(rows, limit);
        }
        fields(body, ['kind', 'title', 'member_ids']);
        enumValue(body.kind, ['direct', 'group'], 'kind');
        const members = body.member_ids;
        requireValue(Array.isArray(members) &&
            members.length >= 1 &&
            members.length <= 49 &&
            new Set(members).size === members.length &&
            !members.includes(account.id), 'invalid_members', '需要1至49名不同的其他成员。');
        requireValue(body.kind !== 'direct' || members.length === 1, 'invalid_members', '私信只能选择一名好友。');
        for (const target of [...members].sort())
            await this.friendContact(c, account.id, target);
        const directKey = body.kind === 'direct' ? [account.id, ...members].sort().join(':') : null;
        if (directKey) {
            await c.social.lockDirectThread([
                'direct-thread:' + directKey,
            ]);
            const existing = (await c.social.directThread([
                directKey,
            ])).rows[0];
            if (existing)
                return existing;
        }
        const title = text(body.title || (body.kind === 'direct' ? '私信' : '群聊'), 'title', 100, true);
        const row = (await c.social.insertThread([id('thread'), account.id, body.kind, directKey, title])).rows[0];
        for (const member of [account.id, ...members]) {
            await c.social.insertMember([row.id, member]);
            if (member !== account.id)
                await c.core.event(member, 'thread_joined', row.id, {
                    account_id: account.id,
                });
        }
        return row;
    }
    async threadDetail(c: SocialScope, { account, operation, params, body }: SocialContext) {
        let thread = await this.thread(c, account, params[0], operation === 'update');
        if (operation === 'update') {
            fields(body, ['title']);
            requireValue(thread.kind === 'group' && thread.owner_id === account.id, 'permission_denied', '只有群主可以修改群名称。', 'forbidden');
            thread = (await c.social.renameThread([thread.id, text(body.title, 'title', 100, true)])).rows[0];
        }
        const members = (await c.social.members([thread.id])).rows;
        return { ...thread, members };
    }
    async threadMessages(c: SocialScope, { account, operation, params, body, query }: SocialContext) {
        const thread = await this.thread(c, account, params[0], operation === 'write');
        if (operation === 'read') {
            const { after, before, forward, limit } = sequencePage(query!, 2147483647);
            const rows = (await c.social.messages([thread.id, after, account.id, limit + 1, before], forward)).rows;
            const items = rows.slice(0, limit);
            if (!forward)
                items.reverse();
            return {
                items,
                next_cursor: items.at(-1)?.seq ?? after ?? 0,
                after_cursor: items.at(-1)?.seq ?? after ?? 0,
                before_cursor: !forward && rows.length > limit ? items[0]?.seq : null,
                has_more: rows.length > limit,
            };
        }
        fields(body, ['text']);
        text(body.text, 'text', 4000, true);
        const members = (await c.social.memberAccounts([thread.id])).rows;
        if (thread.kind === 'direct')
            await c.core.allowContact(account.id, members.find((m) => m.account_id !== account.id)!.account_id);
        const row = (await c.social.insertMessage([id('dm'), thread.id, account.id, thread.next_seq, body.text])).rows[0];
        await c.social.advanceThreadSequence([thread.id]);
        await c.social.markSenderRead([thread.id, account.id, row.seq]);
        for (const member of members)
            if (member.account_id !== account.id &&
                !(await c.core.blocked(account.id, member.account_id)))
                await c.core.event(member.account_id, 'message', thread.id, {
                    message_id: row.id,
                    message_seq: row.seq,
                    account_id: account.id,
                });
        return row;
    }
    async threadRead(c: SocialScope, { account, params, body }: SocialContext) {
        fields(body, ['through_seq']);
        const throughSequence = nonnegative(body.through_seq, 'through_seq');
        const thread = await this.thread(c, account, params[0]);
        requireValue(throughSequence < thread.next_seq, 'invalid_cursor', '已读位置超出消息范围。');
        return (await c.social.markThreadRead([thread.id, account.id, body.through_seq])).rows[0];
    }
    async threadMembers(c: SocialScope, { account, params, body }: SocialContext) {
        fields(body, ['add', 'remove']);
        const thread = await this.thread(c, account, params[0], true);
        requireValue(thread.kind === 'group' && thread.owner_id === account.id, 'permission_denied', '只有群主可以管理群成员。', 'forbidden');
        for (const action of ['add', 'remove'])
            requireValue(Array.isArray(body[action] || []) && ((body[action] || []) as unknown[]).length <= 49, 'invalid_members', '成员列表无效。');
        requireValue(!((body.remove || []) as unknown[]).includes(account.id), 'invalid_members', '不能移除群主。');
        for (const member of new Set((body.remove || []) as unknown[]))
            await c.social.deactivateMember([thread.id, member]);
        for (const member of new Set((body.add || []) as unknown[])) {
            await this.friendContact(c, account.id, member);
            await c.social.restoreMember([thread.id, member, thread.next_seq - 1]);
            await c.core.event(member, 'thread_joined', thread.id, {
                account_id: account.id,
            });
        }
        const count = (await c.social.memberCount([thread.id])).rows[0].n;
        requireValue(count <= 50, 'group_full', '群成员最多50名。');
        return { id: thread.id, member_count: count };
    }
    async inbox(c: SocialScope, context: SocialContext) {
        const { account } = context;
        await this.flushLikeNotifications(c, account.id);
        const summary = context.query?.view === 'summary';
        requireValue(context.query?.view === undefined || summary, 'invalid_field', '不支持的收件箱视图。');
        const threads = summary ? undefined : await this.threads(c, context);
        // Keep the same category/receipt semantics as the notification pages,
        // including the cross-category "all" read watermark and the one-by-one marks.
        const { rows } = await c.social.inboxUnread([account.id]);
        const unread = Object.fromEntries(rows.map(row => [row.category, row.unread_count]));
        return summary ? { unread, event_cursor: rows[0].event_cursor } : { threads, unread };
    }
    async socialEvents(c: SocialScope, { account, query }: SocialContext) {
        await this.flushLikeNotifications(c, account.id);
        const { after, before, forward, limit } = sequencePage(query!);
        const category = enumValue(query!.category || 'all', eventCategories, 'category');
        const rows = (await c.social.events([account.id, after, limit + 1, category, before], forward)).rows;
        const through = (await c.social.receipt([account.id, category])).rows[0]?.through_seq || '0';
        const items = rows.slice(0, limit);
        if (!forward)
            items.reverse();
        const unread = (await c.social.eventUnread([account.id, through, category])).rows[0].n;
        return {
            items,
            next_cursor: items.at(-1)?.seq || String(after ?? 0),
            before_cursor: !forward && rows.length > limit ? items[0]?.seq : null,
            has_more: rows.length > limit,
            read_through: through,
            category,
            unread_count: unread,
        };
    }
    async eventRead(c: SocialScope, { account, body }: SocialContext) {
        fields(body, ['through_seq', 'category']);
        nonnegative(Number(body.through_seq), 'through_seq');
        const category = enumValue(body.category || 'all', receiptCategories, 'category');
        const max = (await c.social.maxEvent([account.id, category])).rows[0].seq;
        requireValue(BigInt(body.through_seq as string | number | bigint | boolean) <= BigInt(max), 'invalid_cursor', '已读位置超出通知范围。');
        return (await c.social.markEventsRead([account.id, body.through_seq, category])).rows[0];
    }
    /** Marks 1 to 100 of the account's own notifications read; one that is already marked is not counted again. */
    async readItems(c: SocialScope, { account, body }: SocialContext) {
        fields(body, ['seqs', 'category']);
        const category = enumValue(body.category, itemCategories, 'category');
        requireValue(Array.isArray(body.seqs) && body.seqs.length > 0 && body.seqs.length <= 100, 'invalid_items', '请选择 1 至 100 条通知。');
        const seqs = [...new Set((body.seqs as unknown[]).map(value => positive(Number(value), 'seq', Number.MAX_SAFE_INTEGER)))];
        return { read_count: (await c.social.markItemsRead([account.id, seqs, category])).rows.length };
    }
}

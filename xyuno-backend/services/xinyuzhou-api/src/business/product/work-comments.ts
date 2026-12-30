import { fields, requireValue, text } from '../rules.js';
import { id, json } from './values.js';
import { pagination } from './query.js';
import type { SocialContext, SocialScope } from '../ports/product-social.js';
import type { WorkCommentRow } from '../ports/work-comments.js';
const COMMENT_BYTES = 160;
/** Page cursor of the newest-first list: the creation time at microsecond precision, and the id that breaks ties. */
function readCursor(value: string | undefined) {
    if (!value)
        return null;
    let parsed: unknown;
    try { parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')); }
    catch { /* Rejected below. */ }
    requireValue(Array.isArray(parsed) && parsed.length === 2 && typeof parsed[0] === 'string' && typeof parsed[1] === 'string'
        && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(parsed[0]) && parsed[1].length > 0 && parsed[1].length <= 120, 'invalid_pagination', '评论分页游标无效，请从第一页重新读取。');
    return { at: parsed[0], id: parsed[1] };
}
const writeCursor = (row: Pick<WorkCommentRow, 'cursor_at' | 'id'>) => Buffer.from(JSON.stringify([row.cursor_at, row.id])).toString('base64url');
const idText = (value: unknown, name: string) => text(value, name, 120, true);
/** Replies, likes and deletion of comments on a published work (batch 4, G1). The work itself is authorised by `core.target`. */
export class WorkComments {
    async list(c: SocialScope, { account, query }: SocialContext, workId: string) {
        const work = await c.core.target(account, 'publication', workId);
        const { limit, cursor } = pagination(query!);
        requireValue(cursor.length <= COMMENT_BYTES, 'invalid_pagination', '评论分页游标无效。');
        const parent = query!.parent ? idText(query!.parent, 'parent') : null, focus = query!.focus ? idText(query!.focus, 'focus') : null;
        const rows = await c.workComments.page({ work: workId, viewer: account.id, author: work.account_id, parent, focus, after: readCursor(cursor), limit: limit + 1 });
        requireValue(!focus || rows.length > 0, 'not_found', '这条评论暂时无法查看。', 'missing');
        const items = rows.slice(0, limit);
        return { total: await c.workComments.total(workId, account.id), items, next_cursor: rows.length > limit && !focus ? writeCursor(items.at(-1)!) : null };
    }
    async create(c: SocialScope, { account, body }: SocialContext, workId: string) {
        const work = await c.core.target(account, 'publication', workId);
        await c.core.enforce(account, { kind: 'social' });
        fields(body, ['text', 'mentions', 'parent_id', 'mentioned_account_id']);
        text(body.text, 'text', 2000, true);
        const parent = body.parent_id === undefined || body.parent_id === null ? null : idText(body.parent_id, 'parent_id');
        const mentioned = body.mentioned_account_id === undefined || body.mentioned_account_id === null ? null : idText(body.mentioned_account_id, 'mentioned_account_id');
        requireValue(!(mentioned && body.mentions !== undefined), 'invalid_mentions', '提及只能用一种方式提交。');
        const mentions = mentioned ? [mentioned] : body.mentions ?? [];
        requireValue(Array.isArray(mentions) && mentions.length <= 10 && mentions.every((v: unknown) => typeof v === 'string'), 'invalid_mentions', '最多提及10名用户。');
        if (parent) {
            const root = await c.workComments.lockVisible(workId, account.id, parent);
            requireValue(root, 'not_found', '要回复的评论不存在或不可见。', 'missing');
            requireValue(!root.parent_id, 'invalid_parent', '请回复主评论。');
        }
        // Someone mentioned by id must have taken part in this discussion; otherwise any account could be pulled into it.
        if (mentioned)
            requireValue(await c.workComments.commented(workId, account.id, mentioned), 'not_found', '提及的用户不在这次讨论中。', 'missing');
        for (const person of mentions as string[])
            await c.core.allowContact(account.id, person);
        const row = await c.workComments.insert({ id: id('comment'), account: account.id, work: workId, text: body.text as string, mentions: json([...new Set(mentions as string[])]), parent });
        for (const person of new Set([work.account_id, ...(mentions as string[])]))
            if (person !== account.id)
                await c.core.event(person, (mentions as string[]).includes(person) ? 'mention' : 'comment', row.id, {
                    target_type: 'publication', target_id: workId, account_id: account.id, actor_name: account.display?.name, parent_id: parent,
                });
        return row;
    }
    async remove(c: SocialScope, { account }: SocialContext, workId: string, commentId: string) {
        await c.core.target(account, 'publication', workId);
        const row = await c.workComments.lockVisible(workId, account.id, commentId);
        requireValue(row, 'not_found', '评论不存在或不可见。', 'missing');
        requireValue(row.account_id === account.id, 'forbidden', '仅能删除本人发表的评论。', 'forbidden');
        await c.workComments.erase(row.id);
        return { id: row.id, deleted: true };
    }
    async like(c: SocialScope, { account, method, body }: SocialContext, workId: string, commentId: string) {
        await c.core.target(account, 'publication', workId);
        await c.core.enforce(account, { kind: 'social' });
        fields(body, []);
        const row = await c.workComments.lockVisible(workId, account.id, commentId);
        requireValue(row, 'not_found', '评论不存在或不可见。', 'missing');
        const liked = method !== 'DELETE';
        const changed = liked ? await c.workComments.like(row.id, account.id) : await c.workComments.unlike(row.id, account.id);
        // Only a first like tells the author; repeating it or taking it back and forth in one request does not add a notice.
        if (liked && changed && row.account_id !== account.id)
            await c.core.event(row.account_id, 'comment_like', row.id, { target_type: 'publication', target_id: workId, account_id: account.id, actor_name: account.display?.name });
        return { liked, like_count: await c.workComments.likeCount(row.id) };
    }
}

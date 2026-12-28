import { randomUUID } from 'node:crypto';
import { fields, text, requireValue } from '../rules.js';
import { plainProse } from '@xinyuzhou/contracts/semantic-prose';
import { boundedPaging, forwardPage } from '../pagination.js';
import { shareBounds } from './page-bounds.js';
import type { ConversationsProductUnit, ConversationsProductInput, ConversationsProductScope } from '../ports/conversations-product.js';
export class ConversationProductService {
    constructor(private readonly unit: ConversationsProductUnit) { }
    execute(input: ConversationsProductInput) {
        const { account, method, path, body, requestId, target, listing } = input;
        const action = async (scope: ConversationsProductScope) => {
            const { repository, product } = scope;
            if (target.kind === 'share') {
                const row = await repository.findShare(target.id);
                requireValue(row, 'not_found', '分享不存在或已撤回。', 'missing');
                if (method === 'DELETE') {
                    fields(body, []);
                    requireValue(row.account_id === account.id, 'not_found', '分享不存在。', 'missing');
                    await repository.withdrawShare(row.id);
                    return { id: row.id, deleted: true };
                }
                requireValue(method === 'GET', 'method_not_allowed', '不支持此操作。', 'method_not_allowed');
                await product.account(row.account_id);
                const safety = await product.enforce(account);
                requireValue(!safety.youth_enabled && !(await product.blocked(account.id, row.account_id)), 'not_found', '分享暂不可见。', 'missing');
                return { id: row.id, title: row.title, messages: row.messages, created_at: row.created_at, owned: row.account_id === account.id };
            }
            const conversation = await repository.findConversation(account.id, target.id);
            requireValue(conversation, 'not_found', '内容不存在或无权访问。', 'missing');
            if (target.kind === 'read') {
                requireValue(method === 'POST', 'method_not_allowed', '不支持此操作。', 'method_not_allowed');
                fields(body, ['message_id']);
                const message = await repository.findMessage(body.message_id, conversation.id);
                requireValue(message, 'invalid_message', '已读消息不存在。', 'missing');
                return repository.markRead(account.id, conversation.id, message.seq);
            }
            if (method === 'GET') {
                const paging = boundedPaging(listing.limit, listing.cursor, shareBounds);
                if (paging.cursor !== null)
                    requireValue(await repository.shareExists(account.id, conversation.id, paging.cursor), 'invalid_pagination', 'Invalid cursor');
                return forwardPage(await repository.listShares(account.id, conversation.id, paging.cursor, paging.limit + 1), paging.limit);
            }
            requireValue(method === 'POST', 'method_not_allowed', '不支持此操作。', 'method_not_allowed');
            fields(body, ['message_ids', 'title']);
            await product.enforce(account, { kind: 'publish' });
            requireValue(Array.isArray(body.message_ids) && body.message_ids.length > 0 && body.message_ids.length <= 100 && new Set(body.message_ids).size === body.message_ids.length, 'invalid_messages', '请选择1至100条消息。');
            const rows = await repository.sharedMessages(conversation.id, body.message_ids);
            requireValue(rows.length === body.message_ids.length, 'invalid_messages', '包含不存在的消息。', 'missing');
            const messages = rows.map(row => ({ role: row.role, text: plainProse(row.content), at: row.created_at }));
            requireValue(JSON.stringify(messages).length <= 200000, 'share_too_large', '分享内容过长，请减少消息数量。');
            return repository.createShare(`share_${randomUUID()}`, account.id, conversation.id, text(body.title || conversation.title, 'title', 150, true), messages);
        };
        return method === 'GET' ? this.unit.transaction(action) : this.unit.mutation(account, requestId, { method, path, body }, action);
    }
}
